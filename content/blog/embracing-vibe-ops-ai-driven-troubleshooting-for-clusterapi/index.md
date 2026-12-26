+++
title = "Embracing Vibe Ops: AI-Driven Troubleshooting for ClusterAPI"
description = "How Observatio puts Cluster API health, controller logs and an AI assistant with kubectl access in one dashboard."
date = 2025-08-12
updated = 2026-12-26
aliases = ["/2025/0812/"]

[taxonomies]
tags = ["ai", "cluster-api", "kubernetes"]
series = ["Cluster API"]

[extra]
migrated_from = "https://knabben.github.io/old-site/2025/0812/"
featured = true   # shown on the home page
+++
Cluster API (CAPI) lets you manage Kubernetes clusters as Kubernetes objects. That works well until a cluster gets stuck. Then you read the conditions on the Cluster, move on to its Machines, check the infrastructure provider’s objects, and end up in the controller logs, usually with several terminals open.

[Observatio](https://github.com/knabben/observatio) is an open-source dashboard I built for that Day 2 work. It watches the Cluster API objects in a management cluster, shows what is broken and at which layer, and has an AI assistant that can run `kubectl` to investigate.

*This post was first published in August 2025. It now describes the refactored version of the project.*

## Architecture

Observatio is a single Go binary. It serves the web interface, the REST API and the WebSockets on one port, 8080. The backend watches the management cluster and streams each change to the browser, so the pages stay current without a refresh.

<figure class="site-figure site-layers">
<ol>
<li class="site-layer"><p>Web interface · Next.js, embedded in the binary</p><ul><li><strong>Day-2 dashboard</strong><span>Health, risks and backups</span></li><li><strong>Resource pages</strong><span>Tables, conditions and YAML</span></li><li><strong>Controller logs</strong><span>Live stream</span></li><li><strong>AI panel</strong><span>Chat on every page</span><em>→ AI assistant</em></li></ul></li>
<li class="site-layer"><p>Observatio server · Go, port 8080</p><ul><li><strong>Watchers</strong><span>Stream object changes over a WebSocket</span><em>→ Management cluster</em></li><li><strong>Day-2 checks</strong><span>Failing layer, early warnings, backup age</span><em>→ Management cluster</em></li><li><strong>AI assistant</strong><span>Streams answers and calls tools</span><em>→ Claude API, Tool aggregator</em></li></ul></li>
<li class="site-layer"><p>Tools · Model Context Protocol</p><ul><li><strong>Tool aggregator</strong><span>One list of tools for the assistant</span><em>→ kubectl, External MCP servers</em></li><li><strong>kubectl</strong><span>Built-in MCP server, in process</span><em>→ Management cluster</em></li><li><strong>External MCP servers</strong><span>Optional, over stdio or HTTP</span></li></ul></li>
<li class="site-layer"><p>Management cluster</p><ul><li><strong>Cluster API objects</strong><span>Clusters, Machines, control planes</span></li><li><strong>Provider objects</strong><span>Docker and vSphere</span></li><li><strong>Controllers</strong><span>CAPI, CAPD and CAPV</span></li><li><strong>Velero</strong><span>Optional, for backup health</span></li></ul></li>
</ol>
<figcaption>Observatio architecture. Arrows name the parts each component talks to.</figcaption>
</figure>

There is no database. The Kubernetes API is the source of truth, and the server keeps only the current state in memory.

## The Day-2 dashboard

{{ <site.figure src="images/dashboard.png" light={true} alt="Observatio Day-2 Operations dashboard with a Needs investigation banner, health counts, backup health, AI tool sources and the cluster topology" caption="The landing page: the most severe problem first, then the health counts" /> }}

The landing page answers one question: what needs attention now? The **Needs investigation** banner shows the most severe problem in the environment. In the screenshot, a MachineHealthCheck has stopped replacing machines because too many are unhealthy, which can point to a network partition rather than separate node failures.

Below it, Clusters, Machine Deployments and Machines are counted as healthy, degraded or failed. The page also shows the cluster topology, the ClusterClasses, and the tools available to the AI assistant.

### Finding the layer that failed

When a machine is unhealthy, the dashboard follows the same path an experienced operator would and marks the layer at fault:

1. **Object conditions**: what the Machine’s status reports.
2. **Machine phase**: where the machine is in its lifecycle.
3. **Provider resource**: the state of the infrastructure object, such as a DockerMachine or VSphereMachine.
4. **Controller activity**: recent events, when the other layers don’t explain the failure.

Each layer comes with its evidence, and the controller layer links to the logs.

### Early warnings

Some Cluster API problems build up slowly, so Observatio also checks for:

- **Certificate expiry**: cluster certificates that expire within 30 days.
- **Stalled rollouts**: a MachineDeployment that can’t finish replacing its old machines.
- **Version skew**: objects still stored in a CRD version that the API server no longer serves.
- **Drift**: infrastructure objects whose controller hasn’t caught up with the current spec.

If [Velero](https://velero.io/) is installed, the dashboard also shows whether the backup storage is reachable and whether each cluster has a backup from the last 24 hours. Without Velero, everything else works as usual.

## From a table to the cause

Clusters, Machines, MachineDeployments, MachineSets, KubeadmControlPlanes, MachineHealthChecks and ClusterClasses each have a live table. Observatio detects the infrastructure provider and adds the matching pages for Docker or vSphere.

{{ <site.figure src="images/cluster-detail.png" light={true} alt="Cluster detail page listing the spec, machine deployments and object conditions, with a failing Paused condition" caption="A cluster’s detail page. The conditions show that it is paused" /> }}

Select a row to see the object’s spec, its related objects, the full YAML and its conditions with timestamps. This is much of what you would look for with `kubectl describe`. The **Ask AI about this** button opens the assistant with that object already filled in as context.

{{ <site.figure src="images/logs.png" light={true} alt="Logs page streaming the capi-controller-manager output, with tabs for the CAPD and CAPV controllers" caption="Live logs from the Cluster API controllers" /> }}

The Logs page streams the output of the CAPI, Docker (CAPD) and vSphere (CAPV) controllers, so you don’t need a separate terminal for `kubectl logs -f`.

## The AI assistant

### Example: why is this cluster not ready?

In this example, a cluster named `capi-workload` isn’t ready. The dashboard shows a failed cluster and a failed machine deployment, but not how the two are connected. So we ask the assistant: “Why is the capi-workload cluster not ready?”

{{ <site.figure src="images/ai-demo.gif" light={true} alt="Animation of the AI assistant investigating the capi-workload cluster and listing five problems with suggested fixes" caption="The assistant inspects the cluster and explains why it is stuck" /> }}

The assistant reads the Cluster, KubeadmControlPlane, MachineDeployment and Machine objects, then reports five problems that build on each other:

1. **No CNI is installed**, so neither node ever became ready. This is the root cause.
2. **The control plane can’t repair itself.** It has one replica, and Cluster API won’t replace the only control plane machine.
3. **The cluster is paused** by the `cluster.x-k8s.io/paused` annotation, so its controllers have stopped reconciling it.
4. **A deletion is stuck.** Someone asked to delete the cluster two weeks earlier, but the cleanup can’t run while it is paused.
5. **The connection to the control plane node was lost** later, which left the conditions out of date.

The suggested first step is to remove the pause annotation, with a warning: doing so also lets the pending deletion continue. That is the kind of detail that’s easy to miss when you check one object at a time. The assistant suggests the fix, and you decide whether to run it.

### How it uses tools

The assistant runs on Claude and gets its tools through the Model Context Protocol (MCP). The built-in tool is `kubectl`, served by a small MCP server inside the Observatio process. The model asks for a command, reads the result, and can ask for more before it answers.

You can add more tools by listing other MCP servers in a YAML file:

```yaml
sources:
  - name: velero-mcp
    enabled: true
    transport:
      kind: stdio
      command: velero-mcp
      args: ["--read-only"]
```

Pass the file when you start the server:

```bash
./output/observatio serve --tool-sources-config sources.yaml
```

Observatio offers the assistant only the external tools that declare themselves read-only.

{% <devlab.callout type="warning" title="Use a read-only account"> %}
The built-in `kubectl` tool is meant for reading, but the code doesn’t block commands that change the cluster. Run Observatio with a kubeconfig that only has read permissions.
{% </devlab.callout> %}

## Running the project

You need:

- Go 1.25 or later
- Node.js 22 or later, and pnpm
- Linux and Make
- `kubectl`, for the AI assistant
- a Cluster API management cluster, reachable through `${HOME}/.kube/config`

Build it from source, because the latest release (v0.0.4) is older than most of the features in this post:

```bash
git clone https://github.com/knabben/observatio
cd observatio
make build
```

The assistant needs an Anthropic API key. Without one, the rest of the dashboard still works.

```bash
export ANTHROPIC_API_KEY=sk-ant-...
./output/observatio serve
```

Open http://localhost:8080 to see the dashboard.

### Development

For development, run the backend and the frontend separately. Start the backend on port 8080:

```bash
make run-backend what=serve
```

In a second terminal, start the frontend on port 3000:

```bash
cd front && pnpm install && cd ..
make run-frontend
```

Run the tests with:

```bash
make run-tests-backend
make run-tests-frontend
```

## Watch the talk

An earlier version of Observatio was presented at Cloud Native Santa Catarina: [watch the talk on YouTube](https://www.youtube.com/watch?v=opS_BNPL4TI) (in Portuguese).
