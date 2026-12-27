+++
title = "SPIFFE/SPIRE for gRPC authz"
description = "Give gRPC services verifiable identities with SPIRE, and authorize their calls with go-spiffe."
date = 2023-06-11
aliases = ["/2023/0611/"]

[taxonomies]
tags = ["grpc", "security", "spire"]
series = ["Secure services"]

[extra]
migrated_from = "https://knabben.github.io/old-site/2023/0611/"
+++
## Introduction

The Zero Trust security model has a motto: “never trust, always verify”. As noted in the last post, verifying X.509 certificates in gRPC without much library support is dangerous, and the lack of good service identification can be a problem for the authorization and authentication of the party trying to access a particular service. In this post, let’s continue testing and validating a few cloud native security technologies available in Go for service identification.

## SPIFFE (Secure Production Identity Framework For Everyone)

[SPIFFE](https://spiffe.io) and SPIRE aim to strengthen the identification of software components in a common way that can be leveraged across distributed systems by anyone, anywhere.

As environments grow and services become more dynamic, service identification becomes a challenge, and policy enforcement and the lifecycle management of the PKI, service IDs and other traits become hard.

The key to this is a trustworthy identity that can represent a workload in a solid and identifiable way. In this framework, this identity is called a SPIFFE ID, and has the format `spiffe://<domain>/<workload>`. The other important part is the SPIFFE Verifiable Identity Document (SVID). It supports both X.509 and JWT; in the first, the SPIFFE ID exists as a URI in the Subject Alternative Name (SAN) extension.

### Architecture

{% <devlab.diagram id="spiffe-spire-for-grpc-authz-diagram-1" label="Workloads, agents and the SPIRE server" description="Each workload talks to the Workload API of its agent, and the agents talk to the Server API."> %}
flowchart LR
    agent_1 --> Server_API
    agent_2 --> Server_API

    subgraph agent_1[Agent]
      workloadapi1
    end

    workload1[Workload] --> workloadapi1[API]

    subgraph agent_2[Agent]
      workloadapi2
    end

    workload2[Workload] --> workloadapi2[API]
{% </devlab.diagram> %}

The Server API manages and issues identities in a SPIFFE trust domain, and holds information about its agents and workloads. It uses registration entries for agents and workloads.

The Workload API provides the following:

- Its identity, described as a SPIFFE ID.
- A private key tied to that ID that can be used to sign data on behalf of the workload.
- A corresponding short-lived X.509 certificate is also created, the X509-SVID. This can be used to establish TLS or otherwise authenticate to other workloads.
- A set of certificates – known as a trust bundle – that a workload can use to verify an X.509-SVID presented by another workload.

An agent runs on each node. It requests SVIDs from the server and caches them until a workload requests its SVID. It exposes the SPIFFE Workload API to the workloads on the node and attests their identity. Finally, it provides the identified workloads with their SVIDs.

The official docs describe the following [sequence](https://spiffe.io/docs/latest/spire-about/spire-concepts/) for the lifecycle of the SVID:

{% <devlab.diagram id="spiffe-spire-for-grpc-authz-diagram-2" label="How a workload gets its SVID" description="The agent proves its identity to the server, has the workload's SVID issued, and hands it over when the workload asks for it."> %}
sequenceDiagram
    participant Workload
    participant Agent
    participant Server 
    participant Cloud

    Agent->>Server: Performs node attestation (via TLS)
    Server->>Cloud: Node resolution to verify additional properties
    Cloud-->>Server: ACK
    Server->>Agent: Issues an SVID. 
    Agent-->>Server: Obtain the registration entries it is authorized for.
    Agent->>Agent: Completes mTLS handshake and auth the server with bundle
    Agent->>Server: Agent sends the workload CSR
    activate Server
    Server-->>Agent: Returns the workload SVID to the client
    deactivate Server
    Workload->>Agent: Request a SVID
    activate Agent
    Agent-->>Workload: Returns the SVID (JWT/X509)
    deactivate Agent
{% </devlab.diagram> %}

## go-spiffe

All the code is in [Tutorial SPIFFE](https://github.com/knabben/k8s-labs/tree/main/labs/istio-security/2-spire/go-spiffe). If you are interested in installing Kind and giving the specs a try, you need to install [the server](https://github.com/spiffe/spire-tutorials/tree/main/k8s/quickstart) and agent pods first.

For this example, 2 ServiceAccounts were created, one for the `client` and the other for the `server`. This allows us to create a different SPIFFE ID for each, in the format `spiffe://opssec.in/ns/spire/sa/default/client||server`.

The codebase for the client is similar to normal mTLS. The difference here is that the transport credentials now receive an ACL for the server’s SPIFFE ID authorization. The `allowID` must have the correct SPIFFE ID, otherwise some odd TLS errors like `tls: bad certificate` can happen.

```go
source, err := workloadapi.NewX509Source(ctx, workloadapi.WithClientOptions(workloadapi.WithAddr(*sockPath)))
if err != nil {
return fmt.Errorf("unable to create X509Source: %w", err)
}
defer source.Close()

// Allowed SERVER SPIFFE ID
serverID := spiffeid.RequireFromString(*allowID)

// Dial the server with credentials that do mTLS and verify that presented certificate has SPIFFE ID
conn, err := grpc.DialContext(ctx, *host, grpc.WithTransportCredentials(
    grpccredentials.MTLSClientCredentials(source, source, tlsconfig.AuthorizeID(serverID)),
))
if err != nil {
    return fmt.Errorf("failed to dial: %w", err)
}
```

The server requires the same mTLS authorization ACL, now with the `client` credentials.

```go
source, err := workloadapi.NewX509Source(ctx, workloadapi.WithClientOptions(workloadapi.WithAddr(*sockPath)))
if err != nil {
    return fmt.Errorf("unable to create X509Source: %w", err)
}
defer source.Close()

// Allowed CLIENT SPIFFE ID
clientID := spiffeid.RequireFromString(*allowID)

// Create a server with credentials that do mTLS and verify that the presented certificate has SPIFFE ID
s := grpc.NewServer(grpc.Creds(
    grpccredentials.MTLSServerCredentials(source, source, tlsconfig.AuthorizeID(clientID)),
))
```

The first workloadapi connection does the workload attestation, using the ServiceAccount created for each service as a selector. For this, we need to ensure a registration entry is created in the API server for the node and for each service account used.

```bash
kubectl exec -n spire spire-server-0 -- \
    /opt/spire/bin/spire-server entry create \
    -spiffeID spiffe://opssec.in/ns/default/sa/client||server \
	-parentID spiffe://opssec.in/ns/spire/sa/spire-agent \
	-selector k8s:ns:default \
	-selector k8s:sa:client||server
```

### Conclusion

{{ <site.figure src="images/opa.png" alt="Diagram of Envoy proxies using SPIRE and OPA" caption="Envoy with SPIRE for certificates and OPA for authorization" light={true} /> }}

Things start to get more interesting with complex implementations and integrations of these technologies. This is an example of the [Envoy+OPA](https://spiffe.io/docs/latest/microservices/envoy-opa/readme/) application. The tutorial shows how to configure Envoy SDS (Secret Discovery Service) to automatically retrieve these secrets: TLS certificates, trusted CAs, etc. The SPIRE agent can be configured as an SDS provider for Envoy, allowing it to directly provide Envoy with the key material it needs for TLS authentication. Having this layer decoupled from the codebase is a good first step towards separation of concerns and well-defined boundaries when developing microservices in the cloud.
