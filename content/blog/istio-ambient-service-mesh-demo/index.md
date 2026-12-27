+++
title = "Istio Ambient Service Mesh Demo"
description = "Install Istio without sidecars, delay part of the traffic, and add Layer 7 authorization."
date = 2023-06-22
updated = 2023-06-25
aliases = ["/2023/0622/"]

[taxonomies]
tags = ["istio", "service-mesh", "networking"]
series = ["Istio Ambient Mesh"]

[extra]
migrated_from = "https://knabben.github.io/old-site/2023/0622/"
featured = true   # shown on the home page
+++
## Introduction

In this post I will discuss the new Istio service mesh architecture, which works without sidecars. It solves the problem with a very interesting approach, and a deep dive into its pieces helps to understand the underlying connections, the design of each component and how they work inside.

All the code is stored [here](https://github.com/knabben/k8s-labs/tree/main/labs/istio-security/3-istio-gw) as magefile targets. PRs are welcome.

The following architecture defines this example, with 2 services, `appA` and `appB`, where `appB` will be accessed from both the Gateway API and `appA`. A Waypoint is added with the `appB` service account, and `ztunnel` is responsible for handling all the Layer 4 traffic.

The Istio-CNI component (a DaemonSet), running on each Kubernetes worker node, is responsible for redirecting application traffic to the zero-trust tunnel (ztunnel).

{% <devlab.diagram id="istio-ambient-service-mesh-demo-diagram-1" label="How requests reach App B" description="The gateway and App A both go through the waypoint proxy, then through the ztunnel and istio-cni on App B's node. Dashed lines are the connections to istiod."> %}
graph TD
  LoadBalancer --> gateway([gateway api])
  gateway --> waypoint[Waypoint Proxy - SA B]

  subgraph node 1
  appa([App A]) --> istio-cni --> ztunnel1[ztunnel]
  end

  subgraph node 2
  ztunnel2[ztunnel] --> istio-cni2[istio-cni] --> svcb([Service B])
  svcb --> appb([App B])
  end

  waypoint --> ztunnel2
  ztunnel1 --> waypoint

  ztunnel1 -.-> istiod
  ztunnel2 -.-> istiod
  waypoint -.-> istiod

  istiod
{% </devlab.diagram> %}

### Installing

The first step is to install Kind and Istio on it. The targets install the available addons as well (Prometheus, Grafana, Jaeger, Kiali). You need to increase the fs.inotify parameters in the kernel for Kind, otherwise the waypoint won’t come up. The steps are documented as follows:

```bash
$ INSTALL_KIND=y mage sm:install
```

The following steps are automated in the `sm:install` target, and are listed here for documentation purposes.

```bash
$ kind create cluster --name ambient --config k8s-labs/labs/istio-security/3-istio-gw/specs/kind.yaml

$ docker exec ambient-worker2 sysctl -w fs.inotify.max_user_instances=1024
$ docker exec ambient-worker2 sysctl -w fs.inotify.max_user_watches=1048576
$ docker exec ambient-control-plane sysctl -w fs.inotify.max_user_instances=1024
$ docker exec ambient-control-plane sysctl -w fs.inotify.max_user_watches=1048576
$ docker exec ambient-worker sysctl -w fs.inotify.max_user_instances=1024
$ docker exec ambient-worker sysctl -w fs.inotify.max_user_watches=1048576
```

The target installs MetalLB for Gateway API access.

```text
$ kubectl apply -f https://raw.githubusercontent.com/metallb/metallb/v0.13.10/config/manifests/metallb-native.yaml
$ kubectl apply -f k8s-labs/labs/istio-security/3-istio-gw/specs/metallb_cr.yaml
ipaddresspool.metallb.io/docker created
l2advertisement.metallb.io/empty created
```

Install the Gateway API CRDs:

```text
$ kubectl kustomize github.com/kubernetes-sigs/gateway-api/config/crd?ref=v0.6.2 -o /tmp/kustomized
$ kubectl apply -f /tmp/kustomized
customresourcedefinition.apiextensions.k8s.io/gatewayclasses.gateway.networking.k8s.io created
customresourcedefinition.apiextensions.k8s.io/gateways.gateway.networking.k8s.io created
customresourcedefinition.apiextensions.k8s.io/httproutes.gateway.networking.k8s.io created
```

Finally, set up Istio in ambient mode with the debug flag enabled:

```text
$ istioctl install -y --set values.global.proxy.logLevel=debug -f k8s-labs/labs/istio-security/3-istio-gw/specs/istio.yaml
$ kubectl label namespace default istio.io/dataplane-mode=ambient
namespace/default labeled
```

As a last step, install the OTel addons:

```bash
$ kubectl apply -f k8s-labs/labs/istio-security/specs/otel
```

### The application

The `appA` and `appB` applications use a common `httpbin` Dockerfile.

{{ <site.figure src="images/snap.png" alt="k9s listing the pods of the ambient cluster" caption="The pods running on the ambient cluster, in k9s" /> }}

```text
$ kubectl apply -n default -f k8s-labs/labs/istio-security/3-istio-gw/specs/apps
serviceaccount/appa created
service/appa created
deployment.apps/appa created
serviceaccount/appb created
service/appb created
deployment.apps/appb created
```

Create a new global Gateway API and HTTPRoute:

```yaml
apiVersion: gateway.networking.k8s.io/v1beta1
kind: Gateway
metadata:
  name: gateway
  namespace: default
spec:
  gatewayClassName: istio
  listeners:
  - name: default
    hostname: "*.opssec.in"
    port: 80
    protocol: HTTP
    allowedRoutes:
      namespaces:
        from: All
---
apiVersion: gateway.networking.k8s.io/v1beta1
kind: HTTPRoute
metadata:
  name: http
  namespace: default
spec:
  parentRefs:
  - name: gateway
  hostnames: ["appb.opssec.in"]
  rules:
  - matches:
    - path:
        type: PathPrefix
        value: /
    backendRefs:
    - name: appb
      port: 8000
```

Apply the waypoint configuration only for the `appB` service account:

```bash
$ istioctl x -n default waypoint apply --service-account appb
```

Test the proxy-config listener and route configuration:

```text
$ istioctl proxy-config listener deploy/gateway-istio
ADDRESS PORT  MATCH DESTINATION
        0     ALL   Cluster: connect_originate
0.0.0.0 80    ALL   Route: http.80
0.0.0.0 15021 ALL   Inline Route: /healthz/ready*
0.0.0.0 15090 ALL   Inline Route: /stats/prometheus*

$ istioctl proxy-config route deploy/gateway-istio
NAME        VHOST NAME                    DOMAINS                    MATCH                  VIRTUAL SERVICE
http.80     appb.apifloripa.com.br:80     appb.opssec.in             /*                     http-0-istio-autogenerated-k8s-gateway.default
            backend                       *                          /stats/prometheus*
            backend                       *                          /healthz/ready*
```

In the Kiali Istio Config view you can see a few objects, converted into autogenerated VirtualService and Istio Gateway resources. The other option is to remove the Gateway from ambient and point it to the services inside the mesh.

{{ <site.figure src="images/gw.png" alt="Kiali list of Istio configuration objects" caption="The autogenerated Gateway and VirtualService in Kiali" light={true} /> }}

### VirtualService and traffic control

Create a new VirtualService that adds a delay of 2s to 50 percent of the traffic.

```yaml
apiVersion: networking.istio.io/v1beta1
kind: VirtualService
metadata:
  name: appb
spec:
  hosts:
  - appb
  http:
  - fault:
      delay:
        percentage:
          value: 50.0
        fixedDelay: 2s
    match:
    - uri:
        prefix: "/headers"
    route:
    - destination:
        host: appb
  - route:
    - destination:
        host: appb
```

Start requesting `appB` from `appA` and observe the latency introduced on half of the requests.

```text
$ while true; do curl http://appb:8000/headers -s -o /dev/null -w "%{http_code}\n"; date; done

200 Mon Jun 26 01:01:38 UTC 2023
200 Mon Jun 26 01:01:40 UTC 2023
200 Mon Jun 26 01:01:42 UTC 2023
200 Mon Jun 26 01:01:42 UTC 2023
200 Mon Jun 26 01:01:44 UTC 2023
200 Mon Jun 26 01:01:44 UTC 2023
...
200 Mon Jun 26 01:02:01 UTC 2023
200 Mon Jun 26 01:02:03 UTC 2023
200 Mon Jun 26 01:02:03 UTC 2023
200 Mon Jun 26 01:02:05 UTC 2023
200 Mon Jun 26 01:02:05 UTC 2023
200 Mon Jun 26 01:02:05 UTC 2023
```

### Authorization L7

As a last exercise, create an AuthorizationPolicy for `appB` allowing only `appA` and the `gateway-istio` service account. Notice that it is bound to the waypoint proxy.

```yaml
apiVersion: security.istio.io/v1beta1
kind: AuthorizationPolicy
metadata:
  name: authz-appb
  namespace: default
spec:
  selector:
    matchLabels:
      istio.io/gateway-name: appb
  action: ALLOW
  rules:
    - from:
        - source:
            principals:
              - cluster.local/ns/default/sa/appa
              - cluster.local/ns/default/sa/gateway-istio
      to:
      - operation:
          methods:
          - GET
```

To test the authorization change, remove the SPIFFE ID `cluster.local/ns/default/sa/appa`.

Observe the graph for east-west traffic on Kiali. By filtering on TCP, you can see the throughput of the L4 requests and the L7 metrics, with HTTP status 403 shown in red on the connection.

{{ <site.figure src="images/req.png" alt="Kiali graph of requests from appa to appb" caption="Kiali after the policy change: requests from appA to appB are denied" light={true} /> }}

### Conclusion

{% <devlab.callout type="warning"> %}
Ambient mesh is still in alpha, so breaking changes are expected. The Gateway API is v1beta1. Kiali dashboard support is still a work in progress.
{% </devlab.callout> %}

With ztunnel and a decoupled Layer 7 proxy, Ambient provides a service mesh setup with a much cleaner interface and components, lower resource consumption and stable rules. I’m excited to follow the next steps and the integrations this approach makes possible.

One piece of great work in progress is the replacement of the istio-cni iptables rules with [eBPF upstream](https://www.solo.io/blog/ebpf-for-service-mesh/). That would round off this story nicely and take the architecture to another level, maybe with 1.19?
