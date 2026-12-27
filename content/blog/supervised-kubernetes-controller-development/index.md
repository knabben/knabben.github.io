+++
title = "Supervised development of Kubernetes controllers: from incident to spec"
description = "Premium traffic in Istio, a shell loop that broke it, a kagent diagnosis, and a spec written from incidents."
date = 2026-09-03   # the talk, GopherCon LATAM 2026

[taxonomies]
tags = ["kubernetes", "istio", "controllers", "kagent", "mcp", "spec-driven-development", "ai"]
series = ["Kubernetes Under the Hood"]

[extra]
featured = true   # shown on the home page
+++

This post is the companion to my GopherCon LATAM 2026 talk, "Desenvolvimento Supervisionado de Controladores Kubernetes". It follows one feature from a rushed request to a production controller: premium traffic priority in an Istio mesh, the shell script that shipped first and broke it, the agents that diagnosed the breakage, and the spec-driven workflow that turned each root cause into a requirement. The company and the deadline are fictional. The code, alerts, agents and specs are real, and all of them run on a local kind cluster from [knabben/istio-qos](https://github.com/knabben/istio-qos).

## The request

Thursday, 2:57 PM. Black Friday is two months away, and the CTO wants a plan by 4 PM:

> "We need quote-api traffic for premium customers to have priority before Black Friday."

`quote-api` is the endpoint a marketplace calls to list products and prices, exactly the kind of read that gets hammered during a sale, and premium checkout can't wait behind it.

The war room splits the work across three teams with the same Friday deadline:

- **Development** owns `quote-api`. Its pods need a `tier` label, `high` or `standard`, applied automatically.
- **Platform engineering** owns the mesh. Istio routes east-west traffic by that label.
- **Observability** builds alerts from the metrics that already exist above the application layer.

Development delivers first. It's also the part that breaks.

## How Istio turns a label into priority

Priority here means isolation, not scheduling. Premium requests don't jump a queue: the one `quote-api` Service is split into two independent Envoy clusters, and a request lands in exactly one of them. There is no shared queue or connection pool between the two.

| Istio object | The question it answers |
|---|---|
| **VirtualService** (host `quote-api`) | Where does this request go? It reads the `user-type: premium` header and picks a subset. |
| **DestinationRule** (subsets high / standard) | Who can serve it? Each subset holds the Service's pods selected by label: `tier: high`, `tier: standard`. |
| **Endpoints** (per pod) | Which pods exist right now? istiod watches Ready pods and re-evaluates the label selector on every change. |
| **Envoy** (sidecars) | Executes. It gets route, cluster and endpoints, and picks a destination if one exists. |

The subset is a dynamic list of pods built from labels. These are the two objects you write:

```yaml
# config/samples/tier-routing.yaml (trimmed)
kind: DestinationRule
spec:
  host: quote-api.default.svc.cluster.local
  subsets:
    - name: high-priority-pods
      labels: { tier: high }
    - name: standard-pods
      labels: { tier: standard }
      trafficPolicy:
        connectionPool:
          tcp:
            maxConnections: 5
          http:
            http1MaxPendingRequests: 5
            maxRequestsPerConnection: 2
        outlierDetection:
          consecutive5xxErrors: 3
          interval: 10s
          baseEjectionTime: 30s
          maxEjectionPercent: 100
---
kind: VirtualService
spec:
  hosts:
    - quote-api.default.svc.cluster.local
  http:
    - name: premium-route
      match:
        - headers:
            user-type:
              exact: premium
      route:
        - destination:
            host: quote-api.default.svc.cluster.local
            subset: high-priority-pods
    - name: standard-route     # default — no match clause
      route:
        - destination:
            host: quote-api.default.svc.cluster.local
            subset: standard-pods
```

The standard tier gets a bulkhead: at most 5 connections plus 5 pending requests, and Envoy rejects the overflow with `503 UO` instead of queuing it forever. It also gets outlier detection, which takes a pod out for 30 seconds after three 5xx in a row. The high tier has no limits at all, and a burst against `standard-pods` can't reach the premium pods, because they aren't in that cluster's endpoint list.

In a 30-second window captured during a spike, `premium-client` held 4.29 requests per second with zero 503s. `regular-client` got 295.52 responses with a 200 and 80.51 with a 503, every second.

{{ <site.figure src="images/kiali-premium-traffic.gif" alt="Kiali traffic graph with premium requests going to the high-priority pods and standard requests to the standard pods" caption="Premium and standard traffic split into two subsets in Kiali." /> }}

Several labels show up in the demo, but only one of them decides the route:

| Label | Who reads it | What it does |
|---|---|---|
| `tier: high` or `standard` | DestinationRule subsets | The routing decision. Remove it and the pod leaves its subset immediately. |
| `app: quote-api` | The Service selector | Keeps both tiers under one Service. |
| `version: high` or `standard` | People, Kiali and later the diagnosis | Says which Deployment a pod came from. No effect on routing. |
| `istio-injection: enabled` | Istio's injection webhook, on the namespace | Without the sidecar, the VirtualService is never enforced and the tier is ignored. |

What this deliberately doesn't do: neither `quote-api` Deployment sets resource requests or limits, so both tiers share node CPU and memory equally. The isolation is at the mesh routing and connection layer. A spike big enough to exhaust the node can still degrade both.

## The missing label

The whole mechanism hangs on one pod label, and teams keep shipping pods without it:

```yaml
# hack/era0/scratch-workload.yaml (trimmed)
kind: Deployment
metadata:
  name: era0-scratch-workload
spec:
  template:
    metadata:
      labels: { app: era0-scratch-workload }   # deliberately: no tier label here
```

{{ <site.figure src="images/pods-missing-tier.png" alt="kubectl get pods output with three pods, two with tier high and one with no tier" caption="Three pods of the same workload: two carry the tier label, one doesn't." /> }}

Here is what happens to a pod without the label, step by step:

{% <devlab.diagram id="missing-tier-chain" label="Missing label failure chain" description="A pod without the tier label stays Ready but leaves the high subset, the Envoy cluster empties, and every premium request gets a 503"> %}
flowchart LR
  k8s["Kubernetes<br/>pod created without tier<br/>passes readiness, serves traffic"] --> eds["istiod EDS<br/>selector tier: high misses it<br/>pod leaves the high subset"]
  eds --> cds["Envoy CDS + EDS<br/>cluster high still exists<br/>membership 0"]
  cds --> resp["Envoy response<br/>503 no_healthy_upstream<br/>flag UH on 100% of premium"]
{% </devlab.diagram> %}

One missing label thins the subset. When the last one goes, the subset is empty. The pods stay Ready the whole time, and the premium route is correct, but it points at nothing. Envoy answers every premium request with `503 no_healthy_upstream`, and only paying customers are affected.

The symptom looks like the original problem, but the cause is the opposite. Before, premium traffic queued behind standard: a latency problem. Now the missing label empties the subset: an availability problem.

## The first fix: a shell loop

The development team ships this at 6:30 PM. It works in staging and on a laptop:

```bash
# hack/era0/label-loop.yaml
while true; do
  kubectl label pods --all -n default tier=high --overwrite
  sleep 60
done
```

It runs as a Deployment with a kubectl image and cluster-admin. Each part has a cost:

- **`--all -n default`** lists every pod in the namespace on every pass, whether anything changed or not. It also gives every pod the same tier, standard ones included.
- **`--overwrite`** is a blind PATCH. With no `resourceVersion` check, no conflict is ever detected.
- **`sleep 60`** caps every repair at a hardcoded polling window.

That gives it three ways to fail:

1. **It writes late.** On every rollout, a new pod sits without the label for up to 60 seconds. It exists for the Service and not for the high subset, so premium 503s spike on each deploy and then disappear on their own. Nobody opens a ticket.
2. **It writes blind.** Someone in a hurry runs `kubectl label` with the wrong selector and strips `tier` from the premium pods. The high subset empties at once, and the loop puts the label back up to a minute later without ever knowing something was wrong.
3. **It says nothing.** `kubectl label` never returns a 409, and the loop exposes no metric, no structured log and no event. The first signal is a premium customer calling.

On Black Friday, those 60 seconds on every deploy are sales that don't happen, on the one day the project exists for.

## The observability team's alerts

Before a better labeler, the team needs eyes. Observability builds on two pieces of data. kube-state-metrics runs with `--metric-labels-allowlist=pods=[tier]`, so the label becomes a dimension of `kube_pod_labels`: that's the intent. Envoy's `envoy_cluster_membership_healthy` says how many members a subset really has: that's the reality. Three alerts sit on top:

```yaml
# deploy/monitoring/tier-rules.yaml (trimmed)
- alert: TierDataPlaneMismatch
  expr: |
    count(kube_pod_labels{namespace="default", label_tier="high"}
          * on(namespace,pod) kube_pod_status_ready{condition="true"})
    !=
    max(envoy_cluster_membership_healthy{cluster_name=~".*high-priority-pods.*"})
  for: 1m

- alert: TierHighSubsetEmpty          # the mismatch's paging extreme
  expr: |
    max(envoy_cluster_membership_healthy{cluster_name=~".*high-priority-pods.*"}) == 0
  for: 30s

- alert: TierLabelFlapping
  expr: |
    changes(kube_pod_labels{namespace="default", label_tier=~".+"}[10m]) > 3
  for: 2m
```

- **TierDataPlaneMismatch**: labeled, Ready pods don't match the subset members in Envoy. It takes the max across sidecars and waits a minute to tolerate EDS delay.
- **TierHighSubsetEmpty**: zero endpoints in the high subset, so every premium request is getting a 503 right now.
- **TierLabelFlapping**: someone or something is rewriting the tier in short cycles.

Everything else (409 and 429 rates, workqueue depth, label changes) stays as recording rules: evidence, not pages. One detail that costs an afternoon: Istio sidecars don't expose the membership metrics by default, so the client pods need a `proxyStatsMatcher` annotation or the alerts have nothing to read.

{{ <site.figure src="images/prometheus-tier-alerts.png" alt="Prometheus alerts page with TierDataPlaneMismatch firing and TierHighSubsetEmpty and TierLabelFlapping inactive" caption="The tier alerts in Prometheus, with TierDataPlaneMismatch firing." light={true} /> }}

An alert tells you which predicate broke. A diagnosis has to name the object, the field and who wrote it.

## Automatic diagnosis with kagent

[kagent](https://kagent.dev) is a CNCF project, Apache 2.0, and a Kubernetes-native framework for agents. An Agent is a custom resource with a `systemMessage`, a list of tools and a `modelConfig`, versioned in git and applied with kubectl. No agent talks to the cluster directly; every call goes through the same pipeline:

- **Agent**: a custom resource that only declares the prompt, the tools and the model.
- **MCP server**: a custom resource that is only an address, a URL and a timeout.
- **Tool server**: a pod in the cluster. Each tool is a function with a schema, and it's the only thing the agent can call.
- **Target system**: the API server, Prometheus, Istio config. The credentials checked here are the tool server's.

The full pipeline is a small multi-agent setup:

{% <devlab.diagram id="diagnosis-pipeline" label="Diagnosis pipeline" description="Alertmanager calls a small adapter that opens a kagent session with a coordinator agent, which uses three subagents and an MCP tool server"> %}
flowchart LR
  am["Alertmanager<br/>three tier alerts"] -->|webhook| ad["alert-adapter<br/>opens a session"]
  ad -->|A2A| coord["mesh-priority-diagnostician<br/>coordinator"]
  coord --> k8s["k8s-agent<br/>pods and events"]
  coord --> istio["istio-agent<br/>DestinationRules and proxy"]
  coord --> obs["observability-agent<br/>PromQL on recording rules"]
  coord --> tools["mesh-priority-tools (MCP)<br/>the evidence tools"]
{% </devlab.diagram> %}

kagent has no Alertmanager receiver, so `alert-adapter` is the glue. For each firing alert it makes two calls: `POST /api/sessions` to open a session with the coordinator, then an A2A `message/send` with the alert's labels and annotations. No agent sits in a polling loop. Prometheus watches, the agent reacts, and the cost follows the number of incidents.

The on-call engineer opens the session, reads a finished diagnosis and asks follow-up questions in the same conversation. The coordinator and the tool server only have `get`, `list` and `watch` in RBAC, so read-only is enforced by the API server and not by the prompt.

The coordinator, `mesh-priority-diagnostician`, holds the decision tree and the output contract: a named root cause and the evidence behind it. The state of the tiers comes from three tools in the MCP server, built with kmcp:

- **`check_subset`**: how many healthy endpoints the subset has right now, read from Envoy, not Kubernetes. That's reality.
- **`get_qos_coverage`**: how many pods should have the label, how many do, which outsiders carry it, and who wrote it last according to `managedFields`. That's intent, and authorship.
- **`get_access_flags`**: the dominant Envoy response flag, the 409 rate and the label-change rate. `UH` separates refusal from slowness.

The tools are few and return small values on purpose. The model needs numbers that tell causes apart, not megabytes of proxy config.

### The decision tree

The tree lives in git, in `deploy/kagent/diagnostic-frame.md`, and is rendered into the agent's prompt. It asks for eight inputs. These are the values from a recorded incident, where someone had removed the label from both premium pods:

| Input | Tool | Value |
|---|---|---|
| `endpoints` | `check_subset` | 0 |
| `candidate_ready` | `get_qos_coverage` | 2 |
| `labeled_ready` | `get_qos_coverage` | 0 |
| `last_writer` | `get_qos_coverage` | null, `writer_undetectable: true` |
| `extraneous_labeled` | `get_qos_coverage` | 0 |
| `dominant_flag` | `get_access_flags` | `-` (no traffic pattern) |
| `conflict_rate_5m` | `get_access_flags` | 0.0 |
| `label_change_rate_10m` | `get_access_flags` | 0 |

The agent checks them against five branches, in order:

| Branch | Matches when |
|---|---|
| External overwrite through a blind patch | The subset is empty, some pods still have the label, the flag is `UH`, there are no conflicts, and the last writer is a patch client |
| Label fully stripped | The pods exist and are Ready, none has the label, and there are no conflicts or churn |
| Extraneous pod | A pod outside the workload carries the label |
| Coverage gap | Pods are still waiting for the label inside the poll window |
| Two writers fighting | The label changes more than 3 times in 10 minutes |

Here the first branch fails on one clause, `labeled_ready > 0`, and the second matches: `candidate_ready > 0`, `labeled_ready == 0`, no conflicts, no churn. Specificity comes from elimination. Zero conflicts and zero changes rule out a fight between writers, and two Ready candidates rule out a workload that simply isn't there. Without that, the finding would just be "the tier disappeared".

{{ <site.figure src="images/kagent-alert-session.gif" alt="Demo of a firing alert and a kagent session that lists the evidence, walks the decision tree and reports the label fully stripped branch" caption="Demo: TierHighSubsetEmpty fires, and the kagent session walks the tree to the finding." light={true} /> }}

The finding also says what it can't know. Kubernetes drops the `managedFields` entry when a field is removed, so nothing records who deleted the label. The agent reports that and points to the API server audit logs instead of guessing a name.

### Recognized or provisional

One warning that matters: the tree isn't executed, the model infers with it. It's probabilistic, not programmatic. The LLM can skip a branch or invent a leaf, so this is for triage, never for action. Two rules keep it honest: a branch only matches if every clause holds, and when nothing matches the finding is marked **provisional** and goes to a human.

That is how the tree grows, and two of its five branches came from live incidents on 2026-08-04:

1. **The full strip.** The tool used to look for pods by the `tier` label, so when the label was gone it saw nothing. Now it finds them by identity, `version=high`, and checks the label separately. In a replay, the agent talked itself into a match with one clause false. The strict rule about clauses was written that day.
2. **The stray label.** A load-generator pod had been labeled `tier=high` by hand. Every number for the workload looked perfect, 2 candidates, 2 labeled, 2 endpoints, and `TierDataPlaneMismatch` was still firing. It became the third branch.

{{ <site.figure src="images/decision-tree-walk.png" alt="The agent rejecting the first two branches and matching the third, extraneous pod carries the tier label" caption="The second incident: the workload is healthy, and only the third branch matches." light={true} /> }}

{{ <site.figure src="images/diagnostic-finding.png" alt="A kagent finding with status recognized, naming the premium-client pod that carries the tier label by mistake" caption="Its finding names the stray pod, with the evidence behind it." light={true} /> }}

Each new branch is reviewed by a human in a pull request and committed with its provenance. The agent never edits its own criteria. To find the next gap sooner, `hack/chaos/` keeps breaking the label at random: it removes it, swaps it, or writes garbage, every 90 seconds.

### Each root cause is an invariant

Every root cause the agent finds is a possible invariant for the developer:

| Root cause | Invariant | In the controller |
|---|---|---|
| Overwrite through a blind patch | No update may be lost | Server-side apply that owns only the label |
| Pods without the label inside the poll window | Watch, don't poll | A watch on Pods and on both custom resources |
| The script died overnight: four hours without reconciliation | Level-triggered and observable | Metrics, events and structured logs for every write |
| A full LIST on every pass | Load scales with change, not with cluster size | Reads from the informer cache, writes only on a diff |
| Split brain between two writers | Only one active writer | Leader election, mandatory at startup |

The agent proposes an explanation backed by evidence. A human stays in the loop and decides.

## Spec-driven development

In spec-driven development, the spec declares the invariants together with the criteria that would falsify them, and the checks run automatically against any candidate implementation. Before, code was the product and the spec was a draft that got written, used and forgotten. Now the spec is the central artifact, and the code is an output of it, traceable back.

[GitHub's Spec Kit](https://github.com/github/spec-kit) (MIT, the `specify` CLI, 30+ agents) turns each step into a command, and each step leaves a file in the repository:

- **`/speckit-constitution`** writes `.specify/memory/constitution.md`: the principles that govern everything after it.
- **`/speckit-specify`** writes `spec.md`: what to build, and why, with no stack.
- **`/speckit-plan`** writes `plan.md`: the stack and the chosen architecture.
- **`/speckit-tasks`** writes `tasks.md`: the task list derived from the plan.
- **`/speckit-implement`** runs the tasks through to code.

The constitution is where an operational lesson becomes a rule. This one forbids redundant writes:

> The controller MUST NOT write a label whose value is identical to the one already present on the pod. Every redundant label write triggers an Istio xDS config push; at fleet scale this produces a push storm that degrades the entire mesh control plane.

It also treats label flicker as a P0, and requires a test proving that an already correct label produces zero writes.

The talk follows the story order. The repo grew in a different one, six specs long:

| Spec | What it added |
|---|---|
| `001-kind-istio-setup` | A reproducible kind cluster with a registry and Istio |
| `002-pod-label-controller` | The controller: server-side apply, cache-safe reads, leader election |
| `003-podlabeler-bug-baseline` | The same idea with three deliberate bugs: a lost update, a stale cache read, no leader election |
| `004-kmcp-k8s-debug` | The MCP server, to debug those bugs live |
| `005-kagent-auto-diagnosis` | The coordinator, the alert adapter and the decision tree |
| `006-label-definition-controller` | The vocabulary as data, and the first spec that starts from past findings |

The three bugs of `003` stay in `act1/` on purpose. The same tests that fail there pass against the real controller, in `internal/controller/bug_regression_test.go`.

### Incidents feed the spec

The last piece closes the loop. `/speckit-specify` and `/speckit-clarify` used to write requirements against whatever incident happened to be in front of whoever was typing. Now a hook, `speckit-history-findings`, wired in `.specify/extensions.yml`, runs before both and calls an MCP tool over kagent's own session history, `list_diagnostic_findings`.

1. You run `/speckit-specify` as always. Nobody types anything extra or has to remember a step.
2. The hook fires on its own, with `optional: false`, and pulls the findings from the kagent history. If kagent isn't reachable, it says so in one line and moves on.
3. The relevant finding goes into the spec, cited by session while the requirement is written.

{{ <site.figure src="images/speckit-incident-history.gif" alt="Terminal demo of Spec Kit listing prior kagent findings before writing the spec" caption="Demo: /speckit-specify pulls prior incident findings into the spec (2x speed)." /> }}

Spec `006` was the first one written this way. It opens with a "Prior Findings" section that cites the kagent sessions from 2026-08-04 and reaches a useful conclusion: every one of those incidents was about applying the label, none about defining it. The gap was upstream, because changing the label's name or its values still meant editing Go code.

The spec no longer depends on someone remembering the incident. That's the difference between a spec written from memory and one written from evidence.

## The result: premium traffic declared, enforced and monitored

The controller that comes out of this replaces the shell loop with two custom resources. One says who has the authority to say "high", the other says which workloads get it:

```yaml
# 1. Who has the authority to say "high"
apiVersion: mesh.knabben.github.com/v1alpha1
kind: LabelDefinition
metadata: { name: tier }
spec:
  key: tier
  allowedValues: [high, standard]
---
# 2. The policy: which workload gets "high"
apiVersion: mesh.knabben.github.com/v1alpha1
kind: PodLabelerPolicy
metadata: { name: policy-high }
spec:
  imagePattern: "*/tier-app-high:*"
  tier: high
```

The write itself is small. Most of the design is about when not to write:

```go
// internal/controller/podlabelerpolicy_controller.go (trimmed)

// Step 6: Diff-gate — skip write if label already correct.
currentValue := pod.Labels[targetKey]
if currentValue == computedTier {
	labelsSkippedTotal.WithLabelValues(pod.Namespace).Inc()
	return ctrl.Result{}, nil
}

// applyTierLabel: server-side apply, only the tier label in the patch
return r.Patch(ctx, patch, client.Apply, //nolint:staticcheck
	client.FieldOwner(fieldManager),
	client.ForceOwnership,
)
```

- **It repairs on the event.** Removing the label is a change to the pod, so it triggers a reconcile. There is no 60-second window.
- **It leaves a signature.** The field owner is `mesh-priority-controller`, the name `managedFields` shows and the diagnosis reads. Everyone else's fields stay untouched.
- **It's deterministic.** If two policies match with different tiers, the first by name wins and a `TierConflict` event says so. The label never depends on the order of a list.
- **It fails closed.** A tier outside the vocabulary sets `DefinitionValid=False` on the policy, and nothing is written to the pod.

And what the cluster gives back:

```console
$ kubectl get pods -l app=tier-app,variant=high -L tier
NAME              READY   TIER
tier-app-high-…   1/1     high

Events:
  Normal  TierLabelApplied  applied tier=high (policy: policy-high, was: <none>)

$ kubectl patch labeldefinition tier --type=merge \
    -p '{"spec":{"allowedValues":["standard"]}}'
status.conditions: Blocked=True   reason=value_removal
  removal of [high] blocked: referenced by PodLabelerPolicy [policy-high]
status.effectiveValues: [high, standard]
```

That last one is consistency: nobody can remove `high` from the vocabulary while it's still in use. Renaming the key follows the same idea. The new key goes in and the old one comes out in the same patch, so a pod never carries both.

The alerts from the beginning don't retire. They were written against a shell loop, and now they guard the controller against the rest of the world: a GitOps tool fighting over the label, revoked RBAC, a mesh that stopped injecting sidecars.

## Run it yourself

You need Docker, kind, kubectl, istioctl and Helm. The first part gives you the cluster, the mesh, the alerts and the two clients:

```bash
bash hack/bootstrap.sh
bash hack/install-istio.sh
bash hack/install-monitoring.sh

kubectl label namespace default istio-injection=enabled
kubectl apply -f config/samples/quote-api-service.yaml
kubectl apply -f config/samples/tier-routing.yaml
kubectl apply -f config/samples/traffic-generator.yaml
```

The second part adds the diagnosis, and needs an Anthropic API key:

```bash
kubectl create namespace kagent
kubectl create secret generic kagent-anthropic -n kagent \
  --from-literal=ANTHROPIC_API_KEY=<your-key>

bash hack/install-kagent-platform.sh
bash hack/install-kagent-diagnosis.sh
```

Now break it, and watch `TierHighSubsetEmpty` turn into a session in the kagent dashboard:

```bash
kubectl label pod -l app=quote-api,version=high tier- --overwrite
kubectl port-forward -n kagent service/kagent-ui 8090:8080

# put it back
kubectl label pod -l app=quote-api,version=high tier=high --overwrite
```

Every alert that fires is a real model call, so run `bash hack/teardown.sh` when you're done. To deploy the controller too, follow `specs/006-label-definition-controller/quickstart.md`.

## LLMOps and the agent harness

Two ideas tie this together.

**LLMOps** treats prompts, context and model configuration as versioned artifacts shipped in releases. Those snapshots are measured with evals, because the output isn't deterministic and the cost varies. Keep the project's domain persisted, and make sure it serves as context for your agents.

**The agent harness** is the software infrastructure and runtime around a large language model that turns it from a stateless text predictor into an autonomous, multi-step agent. Here that harness is the Agent CRs, the MCP tool server, RBAC, the decision tree in git and the Spec Kit hooks.

It isn't finished. The findings reach the specs, but the constitution still states its principles without citing the incident behind each one. That link is still made by a person.

> "The future is already here, it's just not evenly distributed."

## References

- Code, alerts, agents and specs: <https://github.com/knabben/istio-qos>
- kagent: <https://kagent.dev>
- kmcp: <https://kagent.dev/docs/kmcp>
- Spec Kit: <https://github.com/github/spec-kit>
- Istio traffic management: <https://istio.io/latest/docs/concepts/traffic-management/>
- Envoy response flags: <https://www.envoyproxy.io/docs/envoy/latest/configuration/observability/access_log/usage>
