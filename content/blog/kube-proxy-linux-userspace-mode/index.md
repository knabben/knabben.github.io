+++
title = "Kube-proxy Linux Userspace Mode"
description = "Trace kube-proxy’s userspace mode with Jaeger to see what happens when a Service is created and deleted."
date = 2021-11-27
aliases = ["/2021/1127/"]

[taxonomies]
tags = ["kubernetes", "networking", "kube-proxy"]
series = ["Kube-proxy modes"]

[extra]
migrated_from = "https://knabben.github.io/old-site/2021/1127/"
+++
{% <devlab.callout type="info" title="Historical"> %}
Kubernetes 1.26 removed this mode, in [a change I wrote](https://github.com/kubernetes/kubernetes/pull/112133).
{% </devlab.callout> %}

## Introduction

This post continues the deep dive into kube-proxy modes, with another approach to tackling the complexity of this kind of system. Loop diagrams are an interesting one, and we used them to analyze the information flow in the Windows userspace mode. Getting a holistic view of an entire mode and understanding how its parts are interconnected can be a hard task in distributed systems. This is true not only for systems running on different machines, but also for ones with parallel and concurrent mechanisms.

Let’s use observability in our favor and trace all the methods and functions on the main path of creating a ClusterIP and deleting it later. Analyzing the traces in Jaeger \[1\] helps us understand the stack trace, complemented by the important metadata added to each span. To further document and explain it, we can add time-based graphs like sequence diagrams.

I recommend reading the post on the Windows userspace mode first. The idea is pretty similar, and the flow graph there gives a nice big picture of what is going on. All the code is under `pkg/proxy/userspace`.

### Services

Let’s start with some notes on the informers and caches for both services and endpoints. These are the most important Kubernetes objects that kube-proxy reacts to when actions like Add/Delete/Update happen. The informer provides a reflector and caches for any Kubernetes object. The signatures for these methods are under `pkg/proxy/config/config`, and each mode implements a Service handler called by these `handle*Service` functions.

```go
// NewServiceConfig creates a new ServiceConfig.
func NewServiceConfig(serviceInformer coreinformers.ServiceInformer, resyncPeriod time.Duration) *ServiceConfig {
	result := &ServiceConfig{
		listerSynced: serviceInformer.Informer().HasSynced,
	}

	serviceInformer.Informer().AddEventHandlerWithResyncPeriod(
		cache.ResourceEventHandlerFuncs{
			AddFunc:    result.handleAddService,
			UpdateFunc: result.handleUpdateService,
			DeleteFunc: result.handleDeleteService,
		},
		resyncPeriod,
	)

	return result
}
```

This is the `glue` between the Kubernetes API and the business logic implemented in each mode. Let’s take a closer look at how they react to each event.

#### Winkernel, Iptables, IPVS

These modes use the internal cache for tracking changes in both endpoints and services, and the signature is the same. They will not be detailed right now.

```go
func (proxier *Proxier) OnServiceAdd(service *v1.Service) {
	proxier.OnServiceUpdate(nil, service)
}

func (proxier *Proxier) OnServiceUpdate(oldService, service *v1.Service) {
	if proxier.serviceChanges.Update(oldService, service) && proxier.isInitialized() {
		proxier.Sync()
	}
}

func (proxier *Proxier) OnServiceDelete(service *v1.Service) {
	proxier.OnServiceUpdate(service, nil)
}

func (proxier *Proxier) OnServiceSynced() {
	proxier.mu.Lock()
	proxier.servicesSynced = true
	proxier.setInitialized(proxier.endpointSlicesSynced)
	proxier.mu.Unlock()

	// Sync unconditionally - this is called once per lifetime.
	proxier.syncProxyRules()
}
```

#### Userspace

This mode instead uses a parallel tracking struct, and implements the `serviceChange` method in the proxy to save data to it.

```go
type serviceChange struct {
	current  *v1.Service
	previous *v1.Service
}

serviceChanges:  make(map[types.NamespacedName]*serviceChange), // datastruct to keep a serviceChangeTracker

func (proxier *Proxier) OnServiceAdd(service *v1.Service) {
	proxier.serviceChange(nil, service, "OnServiceAdd")
}
func (proxier *Proxier) OnServiceUpdate(oldService, service *v1.Service) {
	proxier.serviceChange(oldService, service, "OnServiceUpdate")
}
func (proxier *Proxier) OnServiceDelete(service *v1.Service) {
	proxier.serviceChange(service, nil, "OnServiceDelete")
}
func (proxier *Proxier) OnServiceSynced() {
	...
	go proxier.syncProxyRules()
}
```

#### Winuserspace

Curiously, Windows userspace is simpler than the other modes. Basically, it does not guarantee the sync of services via a background goroutine; it only cleans up the stale UDP connections in this loop, as documented in the last post. The other difference is that mergeService and unmergeService are called directly, while other modes use the serviceChange data structure and keep an internal cache of changes with ServiceChangeTracker and EndpointChangeTracker.

```go
func (proxier *Proxier) OnServiceAdd(service *v1.Service) {
	_ = proxier.mergeService(service)
}
func (proxier *Proxier) OnServiceUpdate(oldService, service *v1.Service) {
	existingPortPortals := proxier.mergeService(service)
	proxier.unmergeService(oldService, existingPortPortals)
}
func (proxier *Proxier) OnServiceDelete(service *v1.Service) {
	proxier.unmergeService(service, map[ServicePortPortalName]bool{})
}
func (proxier *Proxier) OnServiceSynced() {
}
```

The cool thing here is to see how they evolved over time, and how the design emerged across the modes. These are the services running in the test cluster:

```text
❯ kubectl get services -A                                                                                                                                                                                                           [21:36:29]
NAMESPACE     NAME               TYPE        CLUSTER-IP     EXTERNAL-IP   PORT(S)                  AGE
default       kubernetes         ClusterIP   10.96.0.1      <none>        443/TCP                  4d3h
default       nginx-deployment   ClusterIP   10.96.232.82   <none>        80/TCP                   83m
kube-system   kube-dns           ClusterIP   10.96.0.10     <none>        53/UDP,53/TCP,9153/TCP   4d3h
```

## Endpoints

As a quick overview of the endpoint signatures, Windows kernel, iptables and IPVS listen for endpointslices \[2\] instead of endpoints.

```go
func (proxier *Proxier) OnEndpointSliceAdd(endpointSlice *discovery.EndpointSlice) {
	if proxier.endpointsChanges.EndpointSliceUpdate(endpointSlice, false) && proxier.isInitialized() {
		proxier.Sync()
	}
}
func (proxier *Proxier) OnEndpointSliceUpdate(_, endpointSlice *discovery.EndpointSlice) {
	if proxier.endpointsChanges.EndpointSliceUpdate(endpointSlice, false) && proxier.isInitialized() {
		proxier.Sync()
	}
}
func (proxier *Proxier) OnEndpointSliceDelete(endpointSlice *discovery.EndpointSlice) {
	if proxier.endpointsChanges.EndpointSliceUpdate(endpointSlice, true) && proxier.isInitialized() {
		proxier.Sync()
	}
}
func (proxier *Proxier) OnEndpointSlicesSynced() {
    ...
	proxier.syncProxyRules()
}
```

### Usermode Linux and Windows

As detailed before, the round-robin interface gives us a load balancer for the endpoints bound to a service. In both cases this is implemented as follows:

```go
func (proxier *Proxier) OnEndpointsAdd(endpoints *v1.Endpoints) {
	proxier.loadBalancer.OnEndpointsAdd(endpoints)
}
func (proxier *Proxier) OnEndpointsUpdate(oldEndpoints, endpoints *v1.Endpoints) {
	proxier.loadBalancer.OnEndpointsUpdate(oldEndpoints, endpoints)
}
func (proxier *Proxier) OnEndpointsDelete(endpoints *v1.Endpoints) {
	proxier.loadBalancer.OnEndpointsDelete(endpoints)
}
```

Existing endpoints in the test cluster:

```text
❯ kubectl get endpoints -A                                                                                                                                                                                                          [21:43:55]
NAMESPACE            NAME                    ENDPOINTS                                               AGE
default              kubernetes              172.18.0.2:6443                                         4d3h
default              nginx-deployment        10.244.0.24:80,10.244.0.3:80                            84m
kube-system          kube-dns                10.244.0.4:53,10.244.0.5:53,10.244.0.4:53 + 3 more...   4d3h
local-path-storage   rancher.io-local-path   <none>                                                  4d3h
```

Userspace modes DO NOT support dual-stack.

## Tracing userspace

It’s clear at this point that the modes are different. The spans were inserted across the main functions in `pkg/proxy/userspace`, starting with the main method of the proxier, `syncProxyRules`. You can consider these `OnService*` and `OnEndpoints*` methods entry points that change the internal tracking data struct with the values sent via the API. The real deal happens when the user CONNECTS to the ClusterIP (the ones on 10.96.0.0/12); this will become clear later.

### Custom kube-proxy

With a local binary compiled with `make WHAT=cmd/kube-proxy`, I overwrite the binary in the default kube-proxy image like this:

```dockerfile
FROM k8s.gcr.io/kube-proxy:v1.21.1
COPY ./kube-proxy /usr/local/bin/kube-proxy
```

Compile and push it:

```bash
docker build -t kube-proxy . --no-cache
docker tag kube-proxy:latest knabben/kube-proxy:latest
docker push # knabben/kube-proxy...
```

On your Kind cluster, first edit the configuration and change it to `mode: userspace` in the configmap. There’s a bug where flags are ignored when the config file exists, so change the config file only.

```bash
kubectl edit -n kube-system configmap kube-proxy
kubectl edit -n kube-system daemonset kube-proxy

image: knabben/kube-proxy
```

This will restart kube-proxy with the new image. Just make sure you can reach your Jaeger server; in my case, it is accessible from Kind via the docker network (172.17.0.1:6831).

### First plot on Jaeger

{{ <site.figure src="images/screen1.png" alt="Jaeger scatter plot and list of kube-proxy traces" caption="Traces over time: frequent endpoint updates and three longer syncProxyRules calls" light={true} /> }}

The Y axis is the duration in ms of each method call, and the X axis is the time passing. The span is created at the beginning of the method and closed at the end, with attributes added in the middle. When there’s a span hierarchy, the parent span is propagated down the stack. Two continuous events are happening at different frequencies, and there’s something to be investigated here: an uncommon Endpoints update every 2 seconds, which can be seen in the endpoint watcher. Since it may require some debugging of the controller, let’s ignore it for now and continue with the kube-proxy analysis (yeah, I know). If you go down this path, send me an email and I will add your updates here.

```text
I1129 00:27:12.940632       1 config.go:171] "Calling handler.OnEndpointsUpdate"
I1129 00:27:12.940712       1 log.go:184] Reporting span 3f6423af672e92fc:3f6423af672e92fc:0000000000000000:1
I1129 00:27:12.940729       1 log.go:184] Reporting span 10b4c5990e470261:10b4c5990e470261:0000000000000000:1
I1129 00:27:14.946938       1 config.go:171] "Calling handler.OnEndpointsUpdate"
I1129 00:27:14.947036       1 log.go:184] Reporting span 61893aa75f27cb1f:61893aa75f27cb1f:0000000000000000:1
I1129 00:27:14.947051       1 log.go:184] Reporting span 608f53a74cd73869:608f53a74cd73869:0000000000000000:1

❯ kubectl get endpoints -A -w -o wide                                                                                                                                                                                               [21:27:47]
NAMESPACE            NAME                    ENDPOINTS                                               AGE
default              kubernetes              172.18.0.2:6443                                         4d3h
default              nginx-deployment        10.244.0.24:80,10.244.0.3:80                            67m
kube-system          kube-dns                10.244.0.4:53,10.244.0.5:53,10.244.0.4:53 + 3 more...   4d3h
local-path-storage   rancher.io-local-path   <none>                                                  4d3h
local-path-storage   rancher.io-local-path   <none>                                                  4d3h
local-path-storage   rancher.io-local-path   <none>                                                  4d3h
local-path-storage   rancher.io-local-path   <none>                                                  4d3h
```

UPDATE: `@jayunit100` has filed an issue: `https://github.com/kubernetes-sigs/kind/issues/2453`

The big upper circle is `syncProxyRules`, which is what matters for this post.

### Starting the proxy

{{ <site.figure src="images/screen3.png" alt="Jaeger list of the first kube-proxy traces" caption="The first traces after kube-proxy starts" light={true} /> }}

`createProxier` returns the main Proxier object, and starts `initIptables` first. This method ensures that the main iptables chains exist and that the infrastructure we use is set up. According to the comments, this method is idempotent and can be called multiple times (as happens in the sync).

```go
	// We match portal rules first, then NodePort rules.  For NodePort rules, we filter primarily on --dst-type LOCAL,
	// because we want to listen on all local addresses, but don't match internet traffic with the same dst port number.
```

{{ <site.figure src="images/screen5.png" alt="Jaeger trace of initIptables" caption="The initIptables span and the chains it creates" light={true} /> }}

Next, we can see the `serviceAdd` and `EndpointsAdd` events. The informers react not only to new changes but also to things that already exist in the cluster, so the current state is reflected in the controllers when they bootstrap.

{{ <site.figure src="images/screen6.png" alt="Jaeger trace of onServiceAdd" caption="onServiceAdd calling onServiceUpdate for default/nginx-deployment" light={true} /> }}

At this point we can confirm that OnServiceAdd uses OnServiceUpdate for the service `default/nginx-deployment`. Simple, but still useful for tracking these events in real time.

### syncProxyRules: the first run

{{ <site.figure src="images/screen2.png" alt="Jaeger trace of syncProxyRules with its child spans" caption="The first syncProxyRules run, with one group of spans per service" light={true} /> }}

Let’s cheat here and go to the first `syncProxyRules` call. The first run has the details we are interested in, since all the others are just reconciling existing things. Three services are added to `proxy.serviceChanges` by the `OnServiceAdd` calls.

It looks like a lot of different things, but they are just similar events in the loop. To simplify, let’s focus on nginx-deployment.

{{ <site.figure src="images/screen7.png" alt="Jaeger logs of the syncProxyRules span" caption="The service changes logged by syncProxyRules" light={true} /> }}

```go
func (proxier *Proxier) syncProxyRules() {
    iptablesInit()
	
	// iterate and merge/unmerge them
	for _, change := range proxer.serviceChange {
		existingPorts := proxier.mergeService(change.current)
		proxier.unmergeService(change.previous, existingPorts)
	}
	
	proxier.ensurePortals()
	proxier.cleanupStaleStickySessions()
}
```

As noted, for the `nginx-deployment` service, current has the service object and previous is nil:

{{ <site.figure src="images/screen8.png" alt="Jaeger trace of mergeService and openPortal" caption="mergeService and openPortal for the nginx-deployment service" light={true} /> }}

Inside `mergeService`, a lot of things are happening; the main span is still `createProxier`.

```go
func (proxier *Proxier) mergeService(service *v1.Service) sets.String {
	svcName := types.NamespacedName{Namespace: service.Namespace, Name: service.Name}
	for i := range service.Spec.Ports {
		servicePort = &service.Spec.Ports[i]
		serviceName = proxy.ServicePortName{NamespacedName: svcName, Port: servicePort.Name}

		proxyPort = proxier.proxyPorts.AllocateNext()
		serviceIP := netutils.ParseIPSloppy(service.Spec.ClusterIP)
		
		proxier.addServiceOnPortInternal(serviceName, servicePort.Protocol, proxyPort, proxier.udpIdleTimeout)
		proxier.openPortal(serviceName, info)
		
		// creates a new load balancer -> service
		proxier.loadBalancer.NewService(serviceName, info.sessionAffinityType, info.stickyMaxAgeSeconds)
	}
```

The `addServiceOnPortInternal` method starts listening on an internal port (33059 in this random example), dispatching a goroutine to handle the real connections to the service IP.

```go
	go func() {
		defer runtime.HandleCrash()
		sock.ProxyLoop(service, si, proxier)
	}()
```

For the `openPortal` -&gt; `openOnePortal`:

{{ <site.figure src="images/screen9.png" alt="Jaeger trace of openOnePortal" caption="The iptables arguments logged by openOnePortal" light={true} /> }}

You can see the iptables rules redirecting the service to the internal port on the node IP. These rules allow traffic coming from nodes and from containers. The last functions are not relevant here; they ensure the portals are open and clean up the stale connections from the cache.

### Connecting to the service

At this point the node should have a listening socket for kube-proxy, which takes the requests to the clusterIP and load balances them across the endpoint list (the pod IPs).

```text
root@kind-control-plane:/# lsof -nP -iTCP:33059 -sTCP:LISTEN && iptables-save | grep nginx-deployment &&  curl 10.96.232.82
COMMAND       PID USER   FD   TYPE   DEVICE SIZE/OFF NODE NAME
kube-prox 2060619 root   20u  IPv6 38627113      0t0  TCP *:33059 (LISTEN)
-A KUBE-PORTALS-CONTAINER -d 10.96.232.82/32 -p tcp -m comment --comment "default/nginx-deployment" -m tcp --dport 80 -j REDIRECT --to-ports 33059
-A KUBE-PORTALS-HOST -d 10.96.232.82/32 -p tcp -m comment --comment "default/nginx-deployment" -m tcp --dport 80 -j DNAT --to-destination 172.18.0.2:33059
<!DOCTYPE html>
<html>
<head>
<title>Welcome to nginx!</title>
<style>
    body {
        width: 35em;
        margin: 0 auto;
        font-family: Tahoma, Verdana, Arial, sans-serif;
    }
</style>
</head>
<body>
<h1>Welcome to nginx!</h1>
<p>If you see this page, the nginx web server is successfully installed and
working. Further configuration is required.</p>

<p>For online documentation and support please refer to
<a href="http://nginx.org/">nginx.org</a>.<br/>
Commercial support is available at
<a href="http://nginx.com/">nginx.com</a>.</p>

<p><em>Thank you for using nginx.</em></p>
</body>
</html>
```

Not cool enough? Hitting the service from the pod IP `10.244.0.25/24` gives us the byte copy trace…

{{ <site.figure src="images/screen10.png" alt="Jaeger trace of ProxyLoop and proxyTCP" caption="A new connection in ProxyLoop, and the byte copy in proxyTCP" light={true} /> }}

### Reference

\[1\] [https://www.jaegertracing.io/](https://www.jaegertracing.io/)

\[2\] [https://kubernetes.io/blog/2020/09/02/scaling-kubernetes-networking-with-endpointslices/](https://kubernetes.io/blog/2020/09/02/scaling-kubernetes-networking-with-endpointslices/)
