+++
title = "Kube-proxy ClusterIP"
description = "Follow a packet through the iptables chains kube-proxy creates for a ClusterIP Service."
date = 2021-06-14
aliases = ["/2021/0614/"]

[taxonomies]
tags = ["kubernetes", "networking", "kube-proxy"]
series = ["Kube-proxy modes"]

[extra]
migrated_from = "https://knabben.github.io/old-site/2021/0614/"
featured = true   # shown on the home page
+++
## Introduction

In this post I will go through a few details of the Kube-proxy codebase, how the rules are set up under `--mode=iptables`, and a few debugging commands that illustrate the packet paths and endpoints. The environment is a simple 3-node cluster on v1.21.1, created with Kind and with kindnet as the CNI.

## Setup

These are the IPs:

```text
$ kubectl get nodes -A -o wide                                                                                                                                                                   [21:42:09]

NAME                    STATUS   ROLES                  AGE   VERSION   INTERNAL-IP   EXTERNAL-IP   OS-IMAGE       KERNEL-VERSION     CONTAINER-RUNTIME
cluster-control-plane   Ready    control-plane,master   26h   v1.21.1   172.18.0.4    <none>        Ubuntu 21.04   5.8.0-55-generic   containerd://1.5.2
cluster-worker          Ready    <none>                 26h   v1.21.1   172.18.0.2    <none>        Ubuntu 21.04   5.8.0-55-generic   containerd://1.5.2
cluster-worker2         Ready    <none>                 26h   v1.21.1   172.18.0.3    <none>        Ubuntu 21.04   5.8.0-55-generic   containerd://1.5.2
```

Set up the pods, a client and an nginx server:

```text
$ kubectl run client --image=busybox --restart=Never -- sleep 1d
$ kubectl run nginx --image=nginx
$ kubectl expose pod/nginx --name nginx --port 80

$ kubectl get pods -o wide
NAME     READY   STATUS    RESTARTS   AGE     IP           NODE              NOMINATED NODE   READINESS GATES
client   1/1     Running   0          7m44s   10.244.1.3   cluster-worker    <none>           <none>
nginx    1/1     Running   0          25h     10.244.2.2   cluster-worker2   <none>           <none>

$ kubectl get svc
NAME         TYPE        CLUSTER-IP      EXTERNAL-IP   PORT(S)   AGE
nginx        ClusterIP   10.96.34.82     <none>        80/TCP    26h
```

So we have the client Pod on `10.244.1.3`, nginx on `10.244.2.2`, and the service running on ClusterIP `10.96.34.82`. This is a virtual IP address and, as we will see, it is used to load balance the traffic between the pods behind the service.

Let’s take a look at the Endpoint object for the service:

```text
$ kubectl get endpoints nginx
NAME    ENDPOINTS       AG
nginx   10.244.2.2:80   2d1h
```

## Connection tests

From `10.244.1.3`, our client will reach nginx on `10.244.2.2` via the service virtual IP (`10.96.34.82`).

```text
$ host nginx
nginx.default.svc.cluster.local has address 10.96.34.82
$ wget -S -O index.html nginx
Connecting to nginx (10.96.34.82:80)
...
```

Running tcpdump on the server, we can see the correct handshake.

```text
10.244.1.3.37328 > 10.244.2.2.80: Flags [S], cksum 0x191b (incorrect -> 0x1060), seq 1038765636, win 64240, options [mss 1460,sackOK,TS val 3348512221 ecr 0,nop,wscale 7], length 0
10.244.2.2.80 > 10.244.1.3.37328: Flags [S.], cksum 0x191b (incorrect -> 0x8a59), seq 1687129480, ack 1038765637, win 65160, options [mss 1460,sackOK,TS val 3660625428 ecr 3348512221,nop,wscale 7], length 0
10.244.1.3.37328 > 10.244.2.2.80: Flags [.], cksum 0x1913 (incorrect -> 0xb5b8), seq 1, ack 1, win 502, options [nop,nop,TS val 3348512221 ecr 3660625428], length 0
10.244.1.3.37328 > 10.244.2.2.80: Flags [P.], cksum 0x1957 (incorrect -> 0x59ab), seq 1:69, ack 1, win 502, options [nop,nop,TS val 3348512221 ecr 3660625428], length 68: HTTP, length: 68
```

## Kube-Proxy rules and chains

The mode is iptables. According to the documentation:

> In this mode, kube-proxy watches the Kubernetes control plane for the addition and removal of Service and Endpoint
> objects. For each Service, it installs iptables rules, which capture traffic to the Service's clusterIP and port,
> and redirect that traffic to one of the Service's backend sets. For each Endpoint object,
> it installs iptables rules which select a backend Pod.

OK, let’s check the rules created on the worker with `iptables-save`. There are some interesting rules for our service and other paths. A nice diagram from StackRox \[1\] shows the proper flow through the chains:

{% <devlab.diagram id="kube-proxy-clusterip-diagram-1" label="Path of a packet through the iptables chains" description="Redrawn from the StackRox diagram [1]. Dotted lines are jumps to another chain, and solid lines are the next rule. Each endpoint is picked with a 50% probability."> %}
flowchart TD
    lb[load-balancer to hello-world] --> fw[KUBE-FW-33X6KPGSXBPETFQV]
    fw -.-> masq[KUBE-MARK-MASQ]
    masq --> svc[KUBE-SVC-336KPGSXBPETFQV]
    svc -.->|50%| sep1[KUBE-SEP-ALKRUKLHE5DT3R34X]
    svc -.->|50%| sep2[KUBE-SEP-X7DMMHFVFOT4JLHD]
    svc --> drop[KUBE-MARK-DROP]
    drop --> hole([Blackhole])
    sep1 -.-> masq1[KUBE-MARK-MASQ]
    masq1 --> dnat1[DNAT to 10.16.0.11:8080]
    dnat1 --> pod1[node to 10.16.0.11]
    sep2 -.-> masq2[KUBE-MARK-MASQ]
    masq2 --> dnat2[DNAT to 10.16.1.8:8080]
    dnat2 --> pod2[node to 10.16.1.8]
{% </devlab.diagram> %}


```text
*nat
...
-A PREROUTING -m comment --comment "kubernetes service portals" -j KUBE-SERVICES
-A OUTPUT -m comment --comment "kubernetes service portals" -j KUBE-SERVICES
-A POSTROUTING -m comment --comment "kubernetes postrouting rules" -j KUBE-POSTROUTING
...
```

The important thing to notice here is that the first chain, on NAT PREROUTING, moves packets to the KUBE-SERVICES chain.

```text
-A KUBE-MARK-DROP -j MARK --set-xmark 0x8000/0x8000
-A KUBE-MARK-MASQ -j MARK --set-xmark 0x4000/0x4000
-A KUBE-POSTROUTING -m mark ! --mark 0x4000/0x4000 -j RETURN
-A KUBE-POSTROUTING -j MARK --set-xmark 0x4000/0x0
-A KUBE-POSTROUTING -m comment --comment "kubernetes service traffic requiring SNAT" -j MASQUERADE --random-fully
```

These rules are ensured by `syncProxyRules:871`, before each synchronization:

[https://github.com/kubernetes/kubernetes/blob/v1.21.1/pkg/proxy/iptables/proxier.go#L390](https://github.com/kubernetes/kubernetes/blob/v1.21.1/pkg/proxy/iptables/proxier.go#L390)

```go
var iptablesJumpChains = []iptablesJumpChain{
	{utiliptables.TableFilter, kubeExternalServicesChain, utiliptables.ChainInput, "kubernetes externally-visible service portals", []string{"-m", "conntrack", "--ctstate", "NEW"}},
	{utiliptables.TableFilter, kubeExternalServicesChain, utiliptables.ChainForward, "kubernetes externally-visible service portals", []string{"-m", "conntrack", "--ctstate", "NEW"}},
	{utiliptables.TableFilter, kubeNodePortsChain, utiliptables.ChainInput, "kubernetes health check service ports", nil},
	{utiliptables.TableFilter, kubeServicesChain, utiliptables.ChainForward, "kubernetes service portals", []string{"-m", "conntrack", "--ctstate", "NEW"}},
	{utiliptables.TableFilter, kubeServicesChain, utiliptables.ChainOutput, "kubernetes service portals", []string{"-m", "conntrack", "--ctstate", "NEW"}},
	{utiliptables.TableFilter, kubeForwardChain, utiliptables.ChainForward, "kubernetes forwarding rules", nil},
	{utiliptables.TableNAT, kubeServicesChain, utiliptables.ChainOutput, "kubernetes service portals", nil},
	{utiliptables.TableNAT, kubeServicesChain, utiliptables.ChainPrerouting, "kubernetes service portals", nil},
	{utiliptables.TableNAT, kubePostroutingChain, utiliptables.ChainPostrouting, "kubernetes postrouting rules", nil},
}

var iptablesEnsureChains = []struct {
	table utiliptables.Table
	chain utiliptables.Chain
}{
	{utiliptables.TableNAT, KubeMarkDropChain},
}

func (proxier *Proxier) syncProxyRules() {
...
	// Create and link the kube chains.
	for _, jump := range iptablesJumpChains {
		if _, err := proxier.iptables.EnsureChain(jump.table, jump.dstChain); err != nil {
			klog.ErrorS(err, "Failed to ensure chain exists", "table", jump.table, "chain", jump.dstChain)
			return
		}
		args := append(jump.extraArgs,
			"-m", "comment", "--comment", jump.comment,
			"-j", string(jump.dstChain),
		)
		if _, err := proxier.iptables.EnsureRule(utiliptables.Prepend, jump.table, jump.srcChain, args...); err != nil {
			klog.ErrorS(err, "Failed to ensure chain jumps", "table", jump.table, "srcChain", jump.srcChain, "dstChain", jump.dstChain)
			return
		}
	}

	// ensure KUBE-MARK-DROP chain exist but do not change any rules
	for _, ch := range iptablesEnsureChains {
		if _, err := proxier.iptables.EnsureChain(ch.table, ch.chain); err != nil {
			klog.ErrorS(err, "Failed to ensure chain exists", "table", ch.table, "chain", ch.chain)
			return
		}
	}
...
	masqRule := []string{
		"-A", string(kubePostroutingChain),
		"-m", "comment", "--comment", `"kubernetes service traffic requiring SNAT"`,
		"-j", "MASQUERADE",
	}
	if proxier.iptables.HasRandomFully() {
		masqRule = append(masqRule, "--random-fully")
	}
	utilproxy.WriteLine(proxier.natRules, masqRule...)
...
```

This part is important: the packet can be marked as `KUBE-MARK-MASQ` or `KUBE-MARK-DROP`. A source NAT masquerade can happen in `KUBE-POSTROUTING` if the packet comes from outside the cluster (not from a Pod), meaning the source IP is going to be the Node IP instead.

Next, the KUBE-SERVICES chain. It jumps to the `KUBE-SVC-2CMXP7HKUVJN7L6M` chain when the destination is the IP address of the service (from any source) on TCP 80.

```text
$ iptables -v --numeric --table nat --list KUBE-SERVICES
Chain KUBE-SERVICES (2 references)
 pkts bytes target                     prot opt in     out     source               destination         
    0     0 KUBE-SVC-2CMXP7HKUVJN7L6M  tcp  --  *      *       0.0.0.0/0            10.96.34.82          /* default/nginx cluster IP */ tcp dpt:80
```

These service rules for ClusterIP are created in this main loop:

[https://github.com/kubernetes/kubernetes/blob/v1.21.1/pkg/proxy/iptables/proxier.go#L1007](https://github.com/kubernetes/kubernetes/blob/v1.21.1/pkg/proxy/iptables/proxier.go#L1007)

```go
	for svcName, svc := range proxier.serviceMap {
		hasEndpoints := len(readyEndpoints) > 0	
		if hasEndpoints {  // create the service rules, jumping to SVC chain
			// proxier.masqueradeAll

			// -A KUBE-SVC-2CMXP7HKUVJN7L6M ! -s 10.244.0.0/16 -d 10.96.34.82/32 -p tcp -m comment --comment "default/nginx cluster IP" -m tcp --dport 80 -j KUBE-MARK-MASQ
			// -A KUBE-SERVICES -d 10.96.34.82/32 -p tcp -m comment --comment "default/nginx cluster IP" -m tcp --dport 80 -j KUBE-SVC-2CMXP7HKUVJN7L6M
		} else {
		    -j REJECT
		}
	}
```

There are a few things to consider in this chain: 1) the KUBE-MARK-MASQ tag (external SNAT applied) when the traffic comes from outside the cluster, and 2) another jump, to `KUBE-SEP-HUXRPHBUO34UVPEF`.

```text
$ iptables -v --numeric --table nat --list KUBE-SVC-2CMXP7HKUVJN7L6M 
Chain KUBE-SVC-2CMXP7HKUVJN7L6M (1 references)
 pkts bytes target                      prot opt in     out     source               destination         
    0     0 KUBE-MARK-MASQ              tcp  --  *      *      !10.244.0.0/16        10.96.34.82          /* default/nginx cluster IP */ tcp dpt:80
    0     0 KUBE-SEP-HUXRPHBUO34UVPEF   all  --  *      *       0.0.0.0/0            0.0.0.0/0            /* default/nginx */
```

This iteration inside the service loop creates the new chains for the final DNAT and the jump between them, as seen in the last rule:

[https://github.com/kubernetes/kubernetes/blob/v1.21.1/pkg/proxy/iptables/proxier.go#L1391](https://github.com/kubernetes/kubernetes/blob/v1.21.1/pkg/proxy/iptables/proxier.go#L1391)

```go
// filling the endpoint chains from ready endpoints for this service.
for _, ep := range readyEndpoints {
	endpointChain = epInfo.endpointChain(svcNameString, protocol)
	endpointChains = append(endpointChains, endpointChain)
}

for i, endpointChain := range endpointChains {
	args = proxier.appendServiceCommentLocked(args, svcNameString)
	if i < (n - 1) {
		// Each rule is a probabilistic match.
		args = append(args,
			"-m", "statistic",
			"--mode", "random",
			"--probability", proxier.probability(n-i))
	}
	// The final (or only if n == 1) rule is a guaranteed match.
	args = append(args, "-j", string(endpointChain))
	utilproxy.WriteLine(proxier.natRules, args...)
```

```go
// -A KUBE-SVC-2CMXP7HKUVJN7L6M -m comment --comment default/nginx -j KUBE-SEP-HUXRPHBUO34UVPEF
```

Finally, the KUBE-SEP chain 1) ensures the SNAT happens, and 2) creates a DNAT, translating the ClusterIP address to the final Pod IP address. If multiple pods exist under this service, iptables load balances between them using probabilities.

```text
$ iptables -v --numeric --table nat --list KUBE-SEP-HUXRPHBUO34UVPEF
Chain KUBE-SEP-HUXRPHBUO34UVPEF (1 references)
pkts bytes target       prot opt in     out     source               destination
0     0    KUBE-MARK-MASQ  all  --  *      *       10.244.2.2           0.0.0.0/0            /* default/nginx */
0     0    DNAT            tcp  --  *      *       0.0.0.0/0            0.0.0.0/0            /* default/nginx */ tcp to:10.244.2.2:80
```

For each service, the DNAT is made with the proper probability and service port endpoint translation:

[https://github.com/kubernetes/kubernetes/blob/v1.21.1/pkg/proxy/iptables/proxier.go#L1422](https://github.com/kubernetes/kubernetes/blob/v1.21.1/pkg/proxy/iptables/proxier.go#L1422)

```go
// Handle traffic that loops back to the originator with SNAT.
utilproxy.WriteLine(proxier.natRules, append(args,
	"-s", utilproxy.ToCIDR(net.ParseIP(epIP)),
	"-j", string(KubeMarkMasqChain))...)
```

```go
// -A KUBE-SEP-HUXRPHBUO34UVPEF -m comment --comment default/nginx -s 10.244.2.2/32 -j KUBE-MARK-MASQ
```

```go
// DNAT to final destination.
args = append(args, "-m", protocol, "-p", protocol, "-j", "DNAT", "--to-destination", endpoints[i].Endpoint)
utilproxy.WriteLine(proxier.natRules, args...)
```

```go
// -A KUBE-SEP-HUXRPHBUO34UVPEF -m comment --comment default/nginx -m tcp -p tcp -j DNAT --to-destination 10.244.2.2:80
```

## References

\[1\] [https://www.stackrox.com/post/2020/01/kubernetes-networking-demystified/](https://www.stackrox.com/post/2020/01/kubernetes-networking-demystified/)

\[2\] [https://www.tigera.io/lp/courses-and-certifications/](https://www.tigera.io/lp/courses-and-certifications/)
