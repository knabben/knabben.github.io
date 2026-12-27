+++
title = "Pragmatically securing GitOps deployment pipelines"
description = "From a CVE to a cluster that refuses the image: SBOM, VEX, SLSA, keyless signing and Flux."
date = 2026-12-27

[taxonomies]
tags = ["kubernetes", "security", "sigstore", "gitops"]
series = ["Secure services"]
+++

This is a tale of secure delivery in three acts. A company, let's call it E Corp, ships a vulnerable product and hears about it from a customer. It learns to rank its vulnerabilities, secures the pipeline that builds the product, and gives customers a way to deploy it safely through GitOps.

It comes from a talk I prepared for KCD New York 2024. A recording, in Portuguese, is from GopherCon in 2024, with Juliana Gaioso: [Mitigando CVEs de aplicações Golang em produção](https://www.youtube.com/watch?v=dFfnVehb5TQ). The code is in the [gitops-supply-chain lab](https://github.com/knabben/k8s-labs/tree/main/labs/gitops-supply-chain): `app/` is E Corp's side and `env/` is the customer's.

## Act I: Embarking on a journey

Software has flaws because people write it. Nobody can fix all of them at once, so the first job is to name them, score them and decide what comes first.

### Naming a vulnerability

- **CVE** gives each public vulnerability one ID, so everybody talks about the same thing. MITRE started it in 1999, and the IDs are assigned by partner organizations, the CNAs.
- **NVD**, run by NIST, adds what you need to act: severity, impact and references.
- **CWE** names the type of mistake. CWE-787 is an out-of-bounds write, CWE-79 is cross-site scripting, and CWE-89 is SQL injection.
- **CPE** names the affected product. For packages, look at **purl** instead: `pkg:golang/golang.org/x/net@v0.6.0` says exactly which module and version.

### Scoring it: CVSS and EPSS

**CVSS** scores how bad a vulnerability is if someone exploits it. **EPSS**, from FIRST, estimates how likely it is that someone will. You need both, because most vulnerabilities with a high severity never get a public exploit, and fixing by severity alone spends time on the wrong ones.

{{ <site.figure src="images/cvss-metric-groups.png" alt="CVSS 4.0 metrics in four groups: base, threat, environmental and supplemental" caption="The CVSS 4.0 metric groups. Exploit maturity is one input among many. CVSS is owned by FIRST and used by permission." light={true} /> }}

### The customer calls

E Corp learns this the hard way, with a phone call about CVE-2023-39325, published on 2023-10-11:

- **Type:** CWE-770, allocation of resources without limits or throttling.
- **Score:** CVSS 7.5, high.
- **Problem:** a client opens HTTP/2 requests and resets them right away. A reset request no longer counts against `MaxConcurrentStreams`, but its handler is still running, so the client can keep adding work until the server has no resources left.

This is Go's side of the HTTP/2 rapid reset attack. The protocol flaw has its own ID, and comparing the two shows why one score isn't enough:

| CVE | What it covers | CVSS | EPSS, December 2026 |
|---|---|---|---|
| CVE-2023-44487 | The HTTP/2 protocol | 7.5 | above 99% |
| CVE-2023-39325 | Go's HTTP/2 server | 7.5 | about 4% |

Same attack, same severity, opposite likelihood. CISA listed the first one as exploited in the wild. If you only looked at the EPSS of the second, you would put off a fix for an attack that is already happening, so read the scores together with what the vulnerability is.

The product in the lab is a small HTTPS server in Go, [pinned to `golang.org/x/net` 0.6.0](https://github.com/knabben/k8s-labs/blob/main/labs/gitops-supply-chain/app/go.mod) on purpose. The fix is in 0.17.0.

## Act II: The delivery guy

### Software supply chain 101

Software has a supply chain like any other product. Source code is the raw material, CI and build systems are the factories, the network is the transport, and the registry is the shelf where the customer picks it up. Physical supply chains needed shared standards to work, such as GS1 and EDI. Software is going through the same thing now.

{{ <site.figure src="images/supply-chain.svg" alt="Five steps side by side: raw material and source code, factory and CI, transport and network, shop shelf and registry, customer and cluster" caption="The traditional supply chain and the software one, step by step." /> }}

| Standard | The question it answers |
|---|---|
| **SBOM** (CycloneDX, SPDX, SWID) | What is inside? |
| **VEX** (OpenVEX) | Does this vulnerability affect the product? |
| **SLSA** | How was it built, and can I trust that? |

**[SLSA](https://slsa.dev/spec/v1.2/build-track-basics)** is a checklist of controls against tampering. It defines four roles: producer, verifier, consumer and infrastructure provider. Its build levels say how far you can trust the **provenance**, the record of how something was built:

| Level | What it asks for | What it protects against |
|---|---|---|
| **L0** | Nothing, such as a script on a laptop | Nothing |
| **L1** | Provenance exists | Mistakes |
| **L2** | Signed provenance, from a hosted build platform | Tampering after the build |
| **L3** | A hardened platform with isolated builds | Tampering during the build |

{{ <site.figure src="images/slsa-threats.png" alt="Eight points of attack, A to H, between the developer, source, build, dependencies, package and consumer" caption="Where a supply chain can be attacked, from the SLSA v1.0 specification (slsa.dev, Community Specification License 1.0)." light={true} /> }}

**GitOps** is where this pays off. The cluster follows a declared state automatically, so a security rule placed there applies to every deployment, and nobody has to remember it.

{{ <site.figure src="images/gitops-pull.png" alt="A build pipeline updates an environment repository and an image registry, and an operator in the cluster observes both and deploys" caption="Pull-based deployment: the operator in the cluster fetches the state, nobody pushes to it. Diagram from gitops.tech." width={380} light={true} /> }}

{% <devlab.diagram id="securing-gitops-deployment-pipelines-diagram-1" label="From E Corp to the customer" description="E Corp's CI builds the image and the manifests, scans the image and attests the SBOM. In the customer's cluster, Flux applies the manifests and the policy controller checks the attestation before the pod runs."> %}
graph TD
  push[Git push] --> ci[CI builds image and manifests]
  ci --> attest[SBOM scanned and attested]
  attest --> registry[OCI registry]
  registry --> flux[Flux applies the manifests]
  flux --> policy[Policy controller checks the image]
  policy --> pod[Pod runs]
{% </devlab.diagram> %}

### E Corp: scan and write the SBOM

{% <devlab.callout type="info" title="About the examples"> %}
The screenshots are from the 2024 demo. The code comes from the lab, which I have since updated to current versions but not run from end to end. Replace `knabben` with your own GitHub user to try it.
{% </devlab.callout> %}

Trivy finds the CVEs and writes the SBOM in one step. By hand, from [`app/`](https://github.com/knabben/k8s-labs/tree/main/labs/gitops-supply-chain/app):

```bash
trivy image --format cyclonedx \
    --pkg-types os,library \
    --scanners vuln --severity CRITICAL,HIGH \
    --vex cves/cve-medium.json \
    --output dos-poc.sbom.json \
    ttl.sh/knabben/dos-poc:latest
```

The [signing workflow](https://github.com/knabben/k8s-labs/blob/main/labs/gitops-supply-chain/app/.github/workflows/sign.yml) runs the same scan on every build. To browse the result, load the file into [Dependency-Track](https://dependencytrack.org), which isn't part of the lab:

{{ <site.figure src="images/dependency-track.png" alt="Dependency-Track listing the components of dos-poc 0.0.1, with golang.org/x/net v0.6.0 at the top with a risk score of 13" caption="The SBOM of the demo in Dependency-Track. All the risk comes from one library." /> }}

### E Corp: justify what doesn't apply

A scanner reports what is present, not what is reachable. CVE-2023-3978 is a cross-site scripting flaw in the `html` package of `golang.org/x/net`, and this server never calls that package. **VEX** lets the vendor say so once, in a file every customer's tools can read. `vexctl` writes it:

```bash
vexctl create "pkg:golang/golang.org/x/net@v0.6.0" CVE-2023-3978 \
    --status="not_affected" \
    --justification="vulnerable_code_not_in_execute_path"
```

This is the statement inside [`app/cves/cve-medium.json`](https://github.com/knabben/k8s-labs/blob/main/labs/gitops-supply-chain/app/cves/cve-medium.json):

```json
{
  "vulnerability": { "name": "CVE-2023-3978" },
  "products": [{ "@id": "pkg:golang/golang.org/x/net@v0.6.0" }],
  "status": "not_affected",
  "justification": "vulnerable_code_not_in_execute_path"
}
```

Use it with care. It's a claim made by a person, and it stops being true when the code changes.

{{ <site.figure src="images/vex-combine.svg" alt="A scanner matches the SBOM against a CVE database, applies the VEX file to the components with known CVEs, and writes a report" caption="What a tool does with it: match the SBOM against known vulnerabilities, then apply the VEX to get the real status." /> }}

In the demo, Trivy reads the file through the `TRIVY_VEX` variable and drops the finding before it writes the SBOM. Dependency-Track still shows what the library brings on its own:

{{ <site.figure src="images/dependency-track-findings.png" alt="Three findings for golang.org/x/net v0.6.0: CVE-2022-41723 and CVE-2023-39325, both high, and CVE-2023-3978, medium" caption="The findings for the vulnerable library. The last one is the one the VEX file covers." /> }}

### E Corp: sign it in GitHub Actions

A signature says "this came from us". An **attestation** is a signed statement about the image, so it can carry the evidence, here the SBOM. From [`sign.yml`](https://github.com/knabben/k8s-labs/blob/main/labs/gitops-supply-chain/app/.github/workflows/sign.yml):

{% raw %}
```bash
cosign attest \
    --predicate ${{ env.SBOM_FILE }} \
    --yes \
    --type cyclonedx \
    --new-bundle-format=false \
    --use-signing-config=false \
    ${{ inputs.image-name }}@${{ inputs.image-id }}
```
{% endraw %}

The same job then signs the image and the manifests:

{% raw %}
```bash
cosign sign \
    --yes \
    --new-bundle-format=false \
    --use-signing-config=false \
    ${{ inputs.image-name }}@${{ inputs.image-id }}

cosign sign --yes ${{ inputs.manifests-ref }}
```
{% endraw %}

- **Why keyless:** the first version of the demo kept a private key as a CI secret. Whoever copies that key can sign anything. Now GitHub proves which workflow is running, and sigstore issues a certificate that lasts minutes. There is no key left to steal.
- **Why a digest:** a tag can move between the scan and the signature, and then you would sign something you never scanned.
- **Why the old bundle format:** it's what the policy-controller expects by default. Cosign 3 only writes it with both `false` options. The manifests use the new format, because Flux reads both.

The job doesn't fail when it finds a CVE. The scan records facts, and the customer's cluster decides.

{{ <site.figure src="images/github-actions-attest.png" alt="GitHub Actions log: Trivy filters out CVE-2023-3978 because of the VEX file, then cosign attest runs on the image digest" caption="The 2024 run. Line 27 is the VEX file at work, and below it cosign attests the SBOM. The step kept its old name, but no private key is used." /> }}

### The validator: check who signed

sigstore ties the pieces together. Fulcio checks the identity and issues the certificate, and Rekor keeps a public log of every signature:

{{ <site.figure src="images/sigstore-flow.png" alt="Developers request a certificate from Fulcio through OpenID Connect and publish the signed artifact, and end users check the signature in the Rekor log" caption="How sigstore connects the developer and the end user, from the sigstore project." light={true} /> }}

Anyone can check an attestation, not only the cluster. Name the workflow you expect and the issuer that vouches for it:

```bash
cosign verify-attestation \
    --type cyclonedx \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com \
    --certificate-identity-regexp '^https://github\.com/knabben/dos-poc/\.github/workflows/sign\.yml@refs/(heads/main|tags/v.+)$' \
    ttl.sh/knabben/dos-poc:canary \
    | jq -r '.payload | @base64d | fromjson | .predicate.vulnerabilities[].id'
```

The `jq` part opens the signed statement and lists the CVEs in it. Without the two `--certificate` options you would only learn that somebody signed it.

The image has a plain signature too, and `cosign verify` checks it. It answers who signed, but not what is inside:

```bash
cosign verify \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com \
    --certificate-identity-regexp '^https://github\.com/knabben/dos-poc/\.github/workflows/sign\.yml@refs/(heads/main|tags/v.+)$' \
    ttl.sh/knabben/dos-poc:canary
```

All the commands are in the [lab's README](https://github.com/knabben/k8s-labs/tree/main/labs/gitops-supply-chain#check-the-signatures).

### The rules of the pipeline

- A push to `main` builds the image with the `canary` tag, for **staging**.
- A Git tag such as `v0.0.1` builds a release, for **production**.
- Each build also renders the [Kustomize overlays](https://github.com/knabben/k8s-labs/tree/main/labs/gitops-supply-chain/app/kustomize) and pushes the manifests as an OCI artifact, next to the image.

{{ <site.figure src="images/pipeline.png" alt="A user pushes to a Git repository, a CI job pushes to the container registry, and Flux deploys to staging and production" caption="One pipeline, two environments." light={true} /> }}

The artifact is pushed with the Flux CLI, in [`build.yml`](https://github.com/knabben/k8s-labs/blob/main/labs/gitops-supply-chain/app/.github/workflows/build.yml):

```bash
REF=$(flux push artifact $OCI_REPO:$(git rev-parse --short HEAD) \
  --path="./deploy" \
  --source="$(git config --get remote.origin.url)" \
  --revision="$(git branch --show-current)@sha1:$(git rev-parse HEAD)" \
  --output json | jq -er '.repository + "@" + .digest')
```

{{ <site.figure src="images/github-actions-run.png" alt="GitHub Actions run of principal.yml with four green jobs: prepare, test, build and push, scan and sign" caption="The whole pipeline in GitHub Actions: 2 minutes and 10 seconds from push to signed." /> }}

### The customer: deploy with Flux

The customer runs Flux on both clusters. On staging, an `OCIRepository` checks the `canary` artifact every 5 minutes, and a `Kustomization` applies what it finds. From [`env/clusters/staging/app.yaml`](https://github.com/knabben/k8s-labs/blob/main/labs/gitops-supply-chain/env/clusters/staging/app.yaml):

```yaml
apiVersion: source.toolkit.fluxcd.io/v1
kind: OCIRepository
metadata:
  name: oci-dospoc
  namespace: flux-system
spec:
  interval: 5m0s
  provider: generic
  ref:
    tag: canary
  url: oci://ttl.sh/knabben/manifests/dos-poc
  verify:
    provider: cosign
    matchOIDCIdentity:
    - issuer: ^https://token\.actions\.githubusercontent\.com$
      subject: ^https://github\.com/knabben/dos-poc/\.github/workflows/sign\.yml@refs/heads/main$
---
apiVersion: kustomize.toolkit.fluxcd.io/v1
kind: Kustomization
metadata:
  name: app-dospoc
  namespace: flux-system
spec:
  interval: 1m0s
  path: ./
  prune: true
  wait: true
  retryInterval: 2m0s
  sourceRef:
    kind: OCIRepository
    name: oci-dospoc
  targetNamespace: default
  timeout: 3m0s
```

The `verify` block is the part to copy. The policy in the next section only looks at images, and `ttl.sh` has no login, so without it Flux would apply any manifests somebody pushed to that address. Staging trusts builds from `main`, and [production](https://github.com/knabben/k8s-labs/blob/main/labs/gitops-supply-chain/env/clusters/production/app.yaml) trusts only release tags.

The same check by hand:

```bash
cosign verify \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com \
    --certificate-identity-regexp '^https://github\.com/knabben/dos-poc/\.github/workflows/sign\.yml@refs/(heads/main|tags/v.+)$' \
    ttl.sh/knabben/manifests/dos-poc:canary
```

Once Flux has fetched it, the status shows the digest it's running:

```text
$ kubectl get ocirepositories.source.toolkit.fluxcd.io -n flux-system
NAME         URL                                     READY   STATUS                                                                                                          AGE
oci-dospoc   oci://ttl.sh/knabben/manifests/dos-poc   True    stored artifact for digest 'canary@sha256:4233a9b951d3229968ed6cb13fd1b1423ef32a6d0c81e8ab88fd34d32cb4bd3c'   38h
```

[Production](https://github.com/knabben/k8s-labs/tree/main/labs/gitops-supply-chain/env/clusters/production) also follows a different reference: `semver: ">=0.0.1"`, so only releases get there.

### The customer: refuse what can't be trusted

Flux does what the source says, good or bad. The check is the sigstore policy-controller, an admission webhook that inspects each image before the pod is created. This is the whole policy, from [`env/policy/policy.yaml`](https://github.com/knabben/k8s-labs/blob/main/labs/gitops-supply-chain/env/policy/policy.yaml):

```yaml
apiVersion: policy.sigstore.dev/v1alpha1
kind: ClusterImagePolicy
metadata:
  name: cve-policy
spec:
  images:
  - glob: "**"
  authorities:
  - keyless:
      identities:
      - issuer: https://token.actions.githubusercontent.com
        subjectRegExp: ^https://github\.com/knabben/dos-poc/\.github/workflows/sign\.yml@refs/(heads/main|tags/v.+)$
    attestations:
    - name: blockcve
      predicateType: "https://cyclonedx.org/bom"
      policy:
        type: cue
        data: |
          import "strings"

          cve: "CVE-2023-39325"

          predicate: {
            vulnerabilities: [...]
            error: strings.Join([
              for v in vulnerabilities
                if v.id == cve {
                  "**" + cve + "** encountered in the image."
                }
            ], "")
          }
          predicate: error: ""
```

It asks two questions:

1. **Who signed it?** Under `keyless`, only the signing workflow is accepted, on `main` or on a release tag.
2. **What does it say?** Under `attestations`, a CUE rule reads the SBOM. If it lists the CVE from the phone call, `error` has text in it, which conflicts with the empty string on the last line, and the image is refused.

An image with no attestation is refused too. **Why here and not only in CI:** CI protects one path into the cluster. Admission covers all of them, including a manual `kubectl apply`, in every namespace labelled `policy.sigstore.dev/include=true`.

{% <devlab.callout type="tip" title="Match the release tags too"> %}
My first policy only accepted `refs/heads/main`. Release builds run from a tag, so their identity ends in `refs/tags/v...` and production would have refused every release. Test the policy with a real release, not only with `main`.
{% </devlab.callout> %}

### The customer: get told about it

When the webhook refuses an image, Flux can't apply the manifests and the `Kustomization` fails. A Flux `Alert` sends that error to Slack, so the customer finds out from their own cluster and not from an outage. From [`env/alert/alert.yaml`](https://github.com/knabben/k8s-labs/blob/main/labs/gitops-supply-chain/env/alert/alert.yaml):

```yaml
apiVersion: notification.toolkit.fluxcd.io/v1
kind: Provider
metadata:
  name: slack-bot
  namespace: flux-system
spec:
  type: slack
  channel: alerts
  address: https://slack.com/api/chat.postMessage
  secretRef:
    name: slack-bot-token
---
apiVersion: notification.toolkit.fluxcd.io/v1
kind: Alert
metadata:
  name: slack
  namespace: flux-system
spec:
  summary: "Notification for Kustomization reconciliation error"
  providerRef:
    name: slack-bot
  eventSeverity: error
  eventSources:
    - kind: OCIRepository
      name: '*'
    - kind: Kustomization
      name: '*'
```

This is the message from the 2024 demo, when staging tried to run the vulnerable image:

{{ <site.figure src="images/slack-alert.png" alt="Slack message from kustomize-controller: the policy.sigstore.dev webhook denied the deployment because CVE-2023-39325 was encountered in the image" caption="The alert in Slack. The policy refused the image and named the CVE." light={true} /> }}

E Corp's fix is one line: update `golang.org/x/net` to 0.17.0 or later. The new image has an SBOM without the CVE, and the policy lets it in.

## Act III: The finish line

The world is still a dangerous place, and this pipeline has gaps of its own:

- **There is no signed provenance.** The SBOM says what is inside, not how it was built, so the demo is at SLSA Build L1 at best. Using GitHub Actions doesn't give you L3 by itself: [artifact attestations](https://docs.github.com/en/actions/concepts/security/artifact-attestations) bring you to L2, and building inside a [shared reusable workflow](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/increase-security-rating) can reach L3.
- **The scan gets old.** The policy reads the SBOM from the day of the build. A CVE published tomorrow won't be in it until the image is scanned again.
- **The pipeline is a target too.** In 2024 these workflows used `trivy-action@master`. In March 2026 an attacker [moved 76 of the 77 version tags](https://github.com/aquasecurity/trivy/security/advisories/GHSA-69fq-xp46-6x23) of that action to code that steals credentials. The lab now pins every action to a commit.

There is hope. Shift left whenever you can, because fixing a problem on the customer's side is the expensive way. The problem is old but the tools are new, and groups such as the OpenSSF are working on the missing standards.

In the talk I also said that AI assistants would automate much of this in the long run, but that they lacked the specialized context and made things up. Whoever does the work, the last part doesn't change: the cluster should check the evidence and not take anyone's word for it.

For more on signing and on the policy-controller, see [sigstore policy-controller validation](@/blog/sigstore-policy-controller-validation/index.md). Thanks to Andrew Martin and Jeffrey Sica, who got a shoutout in the slides.
