+++
title = "sigstore policy-controller validation"
description = "Sign container images with cosign, and block unsigned ones in Kubernetes with the policy-controller."
date = 2023-08-01
aliases = ["/2023/0801/"]

[taxonomies]
tags = ["kubernetes", "security", "sigstore"]
series = ["Secure services"]

[extra]
migrated_from = "https://knabben.github.io/old-site/2023/0801/"
+++
## Introduction

Software developers can securely sign software artifacts with the sigstore toolkit. The signing can range from blobs to OCI images and SBOMs with attestations. This post goes through a live usage of these tools, showing in a pragmatic way how to use them and what problems they solve.

## sigstore architecture

Sigstore claims to be the Let’s Encrypt of the supply chain, making it easy to fix some known issues in software provenance. [This presentation](https://www.youtube.com/watch?v=G7gU3WZTBpk) brings a few ideas around the challenges of digital signatures on integrity, authenticity and non-repudiation, highlighting key distribution and key compromise.

To solve this, the sigstore toolkit simplifies the signing interface, allowing transparency, integrity and assurance. Sigstore can eliminate the key management problem by using ephemeral keys.

According to [the author](https://www.amazon.com/Software-Transparency-Security-Software-Driven-Society/dp/1394158483/), *code provenance* is the ability to have a chain of custody showing where code originated and from whom.

A few key tools support the project:

1. *Fulcio* - the Root CA focused on code signing. It issues certificates bound to OIDC, using the developer’s identity.
2. *Cosign* - tools for signing and verifying containers.
3. *Rekor* - an immutable, append-only transparency ledger, so that signing events can be publicly audited.
4. *Policy Controller* - an admission controller used to enforce policy on a Kubernetes cluster based on cosign metadata.

{% <devlab.diagram id="sigstore-policy-controller-validation-diagram-1" label="Signing and validating an artifact" description="cosign requests a short-lived certificate from Fulcio, the digest, signature and certificate go to Rekor, and the policy controller validates the signature."> %}
sequenceDiagram
    autonumber

    participant admin

    participant cosign
    participant fulcio
    participant rekor

    participant polctrl
    
    admin->>cosign: signs an artifact using using OIDC
    cosign-->>fulcio: requests a certificate
    fulcio->>fulcio: issue a short-lived certificate
    fulcio->>rekor: persist the artifact digest, sig, and cert
    polctrl->>fulcio: validate signature and attestation
{% </devlab.diagram> %}

## [Signing and validation](https://docs.sigstore.dev/security/)

Fulcio was designed to avoid revocation by issuing short-lived certificates instead. When validating the signature, the policy controller only needs to know that the artifact was signed while the certificate was valid.

The policy controller can leverage Fulcio’s short-lived code signing certificates and Rekor’s transparency log to confirm this. When a signature is stored in the log, the associated entry is included with a signed timestamp. The controller can request the entry, cryptographically verify that the timestamp is correct, and verify that the artifact was signed while the certificate was valid.

### Installing the policy-controller

To install the policy-controller via Helm:

```bash
helm repo add sigstore https://sigstore.github.io/helm-charts
helm repo update
kubectl create namespace cosign-system
helm install policy-controller -n cosign-system sigstore/policy-controller --devel
```

Create a new namespace and apply the policy verification via admission webhook:

```bash
kubectl create namespace secure
kubectl label namespace secure policy.sigstore.dev/include=true
```

### Signing the OCI image

The first step is to sign the OCI image. In this case, I’m copying an external container image to a registry I can write to:

```bash
docker tag nicolaka/netshoot:latest knabben/netshoot:latest
docker push knabben/netshoot:latest
```

CI can use a SPIFFE ID for signing, and a regular developer can use OIDC authentication, with cosign:

{{ <site.figure src="images/sign.png" alt="Sigstore login page with GitHub, Google and Microsoft" caption="Logging in to sigstore with an OIDC provider" light={true} /> }}

```text
❯ cosign sign -a real=true knabben/netshoot:latest
Generating ephemeral keys...
Retrieving signed certificate...

        The sigstore service, hosted by sigstore a Series of LF Projects, LLC, is provided pursuant to the Hosted Project Tools Terms of Use, available at https://lfprojects.org/policies/hosted-project-tools-terms-of-use/.
        Note that if your submission includes personal data associated with this signed artifact, it will be part of an immutable record.
        This may include the email address associated with the account with which you authenticate your contractual Agreement.
        This information will be used for signing this artifact and will be stored in public transparency logs and cannot be removed later, and is subject to the Immutable Record notice at https://lfprojects.org/policies/hosted-project-tools-immutable-records/.

By typing 'y', you attest that (1) you are not submitting the personal data of any other person; and (2) you understand and agree to the statement and the Agreement terms at the URLs listed above.
Are you sure you would like to continue? [y/N] y
Your browser will now be opened to:

https://oauth2.sigstore.dev/auth/auth?access_type=online&client_id=sigstore&code_challenge=...

Successfully verified SCT...
WARNING: Image reference knabben/netshoot:latest uses a tag, not a digest, to identify the image to sign.
    This can lead you to sign a different image than the intended one. Please use a
    digest (example.com/ubuntu@sha256:abc123...) rather than tag
    (example.com/ubuntu:latest) for the input to cosign. The ability to refer to
    images by tag will be removed in a future release.

tlog entry created with index: 29686804
Pushing signature to: index.docker.io/knabben/netshoot
```

After authenticating in the web browser, the signature is pushed. You can use the certificate property to validate it manually:

```text
❯ cosign verify knabben/netshoot --certificate-identity=user@gmail.com --certificate-oidc-issuer=https://accounts.google.com | jq .

[
  {
    "critical": {
      "identity": {
        "docker-reference": "index.docker.io/knabben/netshoot"
      },
      "image": {
        "docker-manifest-digest": "sha256:d845da1645d514a0ddf3ee1fe4df9a2cdae4d0f1f45dc9d16a34cf253366cb71"
      },
      "type": "cosign container image signature"
    },
    "optional": {
      "1.3.6.1.4.1.57264.1.1": "https://accounts.google.com",
      "Bundle": {
        "SignedEntryTimestamp": "...",
        "Payload": {
          "body": "...",
          "integratedTime": 12345,
          "logIndex": 12345,
          "logID": "..."
        }
      },
      "Issuer": "https://accounts.google.com",
      "Subject": "user@gmail.com",
      "real": "true"
    }
  }
]
```

Use `$ crane manifest $(cosign triangulate $IMAGE) | jq .` to learn about the layers and bundle stored in the image.

#### Using a static policy

This works more like an ACL for running images, with `pass` || `fail` settings:

```yaml
apiVersion: policy.sigstore.dev/v1beta1
kind: ClusterImagePolicy
metadata:
  name: image-policy
spec:
  images:
  - glob: "index.docker.io/knabben/**"
  authorities:
  - static:
      action: pass
```

Run the netshoot image:

```text
kubectl run netshoot --image=docker.io/knabben/netshoot
pod/netshoot created
```

Try to run the official unsigned one and see the webhook deny it:

```text
❯ kubectl run netshoot --image=docker.io/nicolaka/netshoot
Error from server (BadRequest): admission webhook "policy.sigstore.dev" denied the request: validation failed: no matching policies: spec.containers[0].image
index.docker.io/nicolaka/netshoot@sha256:a7c92e1a2fb9287576a16e107166fee7f9925e15d2c1a683dbb1f4370ba9bfe8
```

#### Using keyless authority

It’s possible to add keyless authentication against the default Fulcio server, for example:

```yaml
apiVersion: policy.sigstore.dev/v1beta1
kind: ClusterImagePolicy
metadata:
  name: image-policy
spec:
  images:
  - glob: "index.docker.io/knabben/**"
  authorities:
  - keyless:
      identities:
      - issuer: https://accounts.google.com
        subject: amim.knabben@gmail.com
```

The same denial applies when the container is not signed:

```text
❯ kubectl run httpbin --image=docker.io/knabben/test
Error from server (BadRequest): admission webhook "policy.sigstore.dev" denied the request: validation failed: failed policy: image-policy: spec.containers[0].image
index.docker.io/knabben/test@sha256:e72dc35fb44df0b22e7ff622b7f702de7534d573767723aaa89ee6db2cb8ac78 signature keyless validation failed for authority authority-0 for index.docker.io/knabben/test@sha256:e72dc35fb44df0b22e7ff622b7f702de7534d573767723aaa89ee6db2cb8ac78: no signatures found for image
```

#### Using CycloneDX [Software Bill Of Material](https://www.nist.gov/itl/executive-order-14028-improving-nations-cybersecurity/software-security-supply-chains-software-1)

An SBOM is a “formal record containing the details and supply chain relationships of various components used in building software,” similar to food ingredient labels on packaging. SBOMs hold the potential to provide increased transparency, provenance, and speed at which vulnerabilities can be identified and remediated by federal departments and agencies.

It’s possible to generate a standard CycloneDX SBOM with syft and attest the OCI image using in-toto attestations:

```bash
syft knabben/netshoot:latest -o cyclonedx-json > netshoot.sbom.json
cosign attest --predicate netshoot.sbom.json --type cyclonedx knabben/netshoot -d
```

Validate that the attestation predicateType of the OCI image is CycloneDX using cosign:

```bash
cosign verify-attestation --type cyclonedx -d knabben/netshoot \
    --certificate-identity=user@gmail.com \
    --certificate-oidc-issuer=https://accounts.google.com
```

Generate a ClusterImagePolicy with the CUE settings for handling the predicateType. You can check information from the predicate as well:

```yaml
apiVersion: policy.sigstore.dev/v1beta1
kind: ClusterImagePolicy
metadata:
  name: image-policy
spec:
  images:
  - glob: "index.docker.io/knabben/**"
  authorities:
  - keyless:
      identities:
      - issuer: https://accounts.google.com
        subject: user@gmail.com
    attestations:
      - name: must-have-cyclonedx
        predicateType: "https://cyclonedx.org/bom"
        policy:
          type: cue
          data: |
            predicateType: "https://cyclonedx.org/bom"
            predicate: {
                specVersion: "1.4"
                metadata: {
                    tools: [
                        {
                            name: "trivy"
                        }
                    ]
                }
            }            
```

Start a new container with an SBOM attached with `syft`, or change the spec version to receive a DENY after the signature is checked:

```text
❯ kubectl run netshoot --image=docker.io/knabben/netshoot
Error from server (BadRequest): admission webhook "policy.sigstore.dev" denied the request: validation failed: failed policy: image-policy: spec.containers[0].image
index.docker.io/knabben/netshoot@sha256:e72dc35fb44df0b22e7ff622b7f702de7534d573767723aaa89ee6db2cb8ac78 failed evaluating cue policy for must-have-cyclonedx: failed to evaluate the policy with error: predicate.metadata.tools.0.name: conflicting values "syft" and "trivy"
```
