+++
title = "Kube-proxy Winuserspace Mode"
description = "A code walkthrough of how kube-proxy’s Windows userspace mode reacts to Service and Endpoints changes."
date = 2021-10-17
aliases = ["/2021/1017/"]

[taxonomies]
tags = ["kubernetes", "networking", "kube-proxy", "windows"]
series = ["Kube-proxy modes"]

[extra]
migrated_from = "https://knabben.github.io/old-site/2021/1017/"
+++
{% <devlab.callout type="info" title="Historical"> %}
Kubernetes 1.26 removed this mode, in [a change I wrote](https://github.com/kubernetes/kubernetes/pull/112133).
{% </devlab.callout> %}

## Introduction

This post introduces and details the Windows userspace mode of kube-proxy. The code walkthrough aims to clarify the event-based architecture of kube-proxy, and to show how this component watches and reacts to events on the Services and Endpoints API objects. The goal of this component is to proxy and load-balance the traffic sent to a bound IP/PORT pair across different backend services. Read more about kube-proxy in the official docs \[1\].

### Windows Isolation Modes

Windows offers two distinct modes of runtime isolation: process and Hyper-V. We are using `process`, since Kubernetes currently does not support running Windows containers with Hyper-V isolation. \[2\]

According to \[3\], this is the default isolation mode for containers on Windows, and the architecture of process isolation is similar to what you have when running containers on Linux. All containers use the same shared kernel. Process isolation provides a lightweight runtime for containers (compared to Hyper-V isolation) and offers greater deployment density, better performance and lower spin-up time.

The setup uses `sig-windows-dev-tools` with the `Antrea CNI on 1.3.0`.

### Kube-proxy and Networking model

In short, networking in Kubernetes has the following challenges to overcome:

- Intra-Pod communication between containers: Handled by standard localhost communication.
- Pod-to-Pod communication: Handled by underlying network implementation.
- Pod-to-Service and External-to-Service communication: Handled by Service API objects, communication is dependent on the underlying network implementation. We will cover this later in this section.
- Automation of networking setup by kubelet when a new Pod is created: Handled by Container Network Interface (CNI) plugins. We will cover this in the next section.

Kube-proxy handles the pod-to-service and external-to-service part.

## Kube-Proxy Windows Modes

For Windows, two modes are supported. The first is winuserspace, which is deprecated and used by CNIs like Antrea. Since it’s the simplest, we start with it, to give readers who are not familiar with kube-proxy a better overview of the model.

The second is the Windows kernel mode, used by Project Calico. It is more complex, uses the Go shim for the HCN (Host Compute Network) service API, and is the recommended mode for Windows. This is the coolest part and it’s coming next, stay tuned.

## Kubernetes and Kube-proxy

{{ <site.figure src="images/bootstrap.jpg" alt="Call graph of the kube-proxy bootstrap" caption="How kube-proxy starts in winuserspace mode" light={true} /> }}

This workflow shows the initial path of registering event handlers and the Service/Endpoint listeners and watchers; the black box shows the binary called. The initial `cli.Run` is the beginning of the `spf13/cobra` command integration with kube-proxy. The function `NewProxyCommand` returns the base `cobra.Command`, and the `Options` object is used to:

1. Complete() - Load the configuration from the file, if it exists, and set all default parameters.
2. Validate() - Validate the field values based on predefined API logic.
3. Run() - Real deal.

Initially, the `NewProxyServer` call returns a `proxyServer` object based on the operating system and the parameters passed via args. This gives the user the correct mode settings: for Linux, userspace, ipvs and iptables are available; for Windows, as already said, there are userspace and kernelspace.

This is set at compilation time, using the `_windows` prefix to select the files compiled for this OS. The core object here is `proxyServer.proxier`. In our case, it is created as an instance of `winuserspace.Proxier` in `server_windows.go:winuserspace.NewProxier(...)`.

The main loop, in `runLoop`, only runs `ProxyServer.Run()` in a goroutine and listens on an errorChannel to end the infinite loop of the main goroutine.

This bootstrap process is similar across all the different services and operating systems. When it runs, the `ProxyServer` does a few interesting things:

- Starts the oomAdjuster
- Starts serveHealthz and serveMetrics
- Sets up the conntracker (nil for Windows)
- Creates the configs (watchers for services and endpoints/endpointslices)

This is a very important part, since at this point we start registering the internal proxy’s service/endpoint handling functions for Kubernetes object events. More details in the next section.

```go
	serviceConfig := config.NewServiceConfig(informerFactory.Core().V1().Services(), s.ConfigSyncPeriod)
	serviceConfig.RegisterEventHandler(s.Proxier)
	go serviceConfig.Run(wait.NeverStop)

	if endpointsHandler, ok := s.Proxier.(config.EndpointsHandler); ok && !s.UseEndpointSlices {
		endpointsConfig := config.NewEndpointsConfig(informerFactory.Core().V1().Endpoints(), s.ConfigSyncPeriod)
		endpointsConfig.RegisterEventHandler(endpointsHandler)
		go endpointsConfig.Run(wait.NeverStop)
	} 
```

Finally, it starts the SyncLoop of the Proxier at the end of the function:

```go
	go s.Proxier.SyncLoop()
```

The `SyncLoop` method is normally used heavily in other modes. In winuserspace, it’s only used to clean up stale affinity sessions, the ones past the TTL setting.

```go
	if int(time.Since(affinity.lastUsed).Seconds()) >= state.affinity.ttlSeconds {
```

### Services and Endpoints informers

To understand what is being implemented here, this was extracted from the official docs \[4\]:

In this (legacy) mode, kube-proxy watches the Kubernetes control plane for the addition and removal of Service and Endpoint objects. For each Service it opens a port (randomly chosen) on the local node. Any connections to this “proxy port” are proxied to one of the Service’s backend Pods (as reported via Endpoints). kube-proxy takes the SessionAffinity setting of the Service into account when deciding which backend Pod to use.

Lastly, the user-space proxy installs iptables rules which capture traffic to the Service’s clusterIP (which is virtual) and port. The rules redirect that traffic to the proxy port which proxies the backend Pod. For Windows the netns tool is used instead of iptables.

By default, kube-proxy in userspace mode chooses a backend via a round-robin algorithm.

{{ <site.figure src="images/listener.png" alt="Call graph of the service and endpoint handlers" caption="The service and endpoint handlers, down to the netsh calls and the proxy loop" light={true} /> }}

Now the fun starts. From the green boxes, we can see the `proxier` is registered on both `serviceConfig` and `endpointsConfig`, providing an informer on `Add`, `Update`, `Delete` for both objects. The rest of the flow starts in the pink boxes with `On*Add/Update/Delete`.

#### Services

The most important methods here are `mergeService` and `unmergeService`. Basically, they are responsible for starting and removing the listeners, and for forwarding the connections to the backends in a round-robin fashion.

```go
// OnServiceAdd is called whenever creation of new service object
// is observed.
func (proxier *Proxier) OnServiceAdd(service *v1.Service) {
	_ = proxier.mergeService(service)
}

// OnServiceUpdate is called whenever modification of an existing
// service object is observed.
func (proxier *Proxier) OnServiceUpdate(oldService, service *v1.Service) {
	existingPortPortals := proxier.mergeService(service)
	proxier.unmergeService(oldService, existingPortPortals)
}

// OnServiceDelete is called whenever deletion of an existing service
// object is observed.
func (proxier *Proxier) OnServiceDelete(service *v1.Service) {
	proxier.unmergeService(service, map[ServicePortPortalName]bool{})
}
```

The concept here is the `ServicePortPortalName`. When a new service is added, `proxier.addServicePortPortal` is called, starting the listener for the new service using the `netsh` tools:

```go
	args := proxier.netshIPv4AddressAddArgs(serviceIP)
	if existed, err := proxier.netsh.EnsureIPAddress(args, serviceIP); err != nil {
		return nil, err
	} else if !existed {
		klog.V(3).InfoS("Added ip address to fowarder interface for service", "servicePortPortalName", servicePortPortalName.String(), "addr", net.JoinHostPort(listenIP, strconv.Itoa(port)), "protocol", protocol)
	}
```

A new `ProxySocket` listens on the proto/port and waits in a `ProxyLoop`. `tcp.Accept()` blocks until an incoming connection arrives, then `tryConnect` finds the `loadbalancer.NextEndpoint` available in the round-robin and bumps the index for the next in the list. This method is also responsible for handling the affinity logic, if it is set. A `net.DialTimeout` is executed on the endpoint, returning the connection object. In the final step, bytes are copied across both connections.

```go
go proxyTCP(inConn.(*net.TCPConn), outConn.(*net.TCPConn))
```

`UnmergeServices` does the opposite: it calls `closeServicePortPortal`, stopping the connections and cleaning up the interfaces with `netsh` commands.

#### Endpoints

There’s no `Endpointslices` support in this mode, so the logic is fairly simple here. Kube-proxy keeps an internal list of endpoints/services, which is used when a service connection is made, and merged when the endpoints change. A `balancerState` struct is kept internally for each service.

```go
// LoadBalancerRR is a round-robin load balancer.
type LoadBalancerRR struct {
	lock     sync.RWMutex
	services map[proxy.ServicePortName]*balancerState
}
...
type balancerState struct {
	endpoints []string // a list of "ip:port" style strings
	index     int      // current index into endpoints
	affinity  affinityPolicy
}
```

Adding a new endpoint updates the internal affinity mapping and saves the new endpoints in the correct balancer state, shuffling the list of endpoints and resetting the index. The logic for updates is similar and guarantees the merge.

```go
	state.endpoints = util.ShuffleStrings(newEndpoints)
	state.index = 0
```

To delete this list of endpoints, the service balancer’s endpoint list is emptied.

## Conclusion

These two flows allow kube-proxy to work on Windows and live up to its proxy name. More advanced, reliable and faster techniques are implemented outside userland, so keep in mind that the userspace mode is deprecated and is only used in very specific cases.

## References

\[1\] [https://kubernetes.io/docs/concepts/architecture/#kube-proxy](https://kubernetes.io/docs/concepts/architecture/#kube-proxy)

\[2\] [https://docs.microsoft.com/en-us/virtualization/windowscontainers/manage-containers/hyperv-container](https://docs.microsoft.com/en-us/virtualization/windowscontainers/manage-containers/hyperv-container)

\[3\] [https://www.amazon.com/Hands-Kubernetes-Windows-Effectively-orchestrate-ebook/dp/B08576JXTW/](https://www.amazon.com/Hands-Kubernetes-Windows-Effectively-orchestrate-ebook/dp/B08576JXTW/)

\[4\] [https://kubernetes.io/docs/concepts/services-networking/service/#proxy-mode-userspace](https://kubernetes.io/docs/concepts/services-networking/service/#proxy-mode-userspace)
