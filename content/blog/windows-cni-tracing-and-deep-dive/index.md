+++
title = "Windows CNI tracing and deep dive"
description = "Use containerd traces and CNI logs to find out why pod networking starts late on Windows nodes."
date = 2023-04-06
aliases = ["/2023/0406/"]

[taxonomies]
tags = ["kubernetes", "windows", "networking"]
series = ["Windows on Kubernetes"]

[extra]
migrated_from = "https://knabben.github.io/old-site/2023/0406/"
+++
## Introduction

I have spent some time debugging a very interesting issue in a Windows cluster: network initialization was delayed by a few seconds before communication with the external world could start. This post explains the steps taken and the deep dive done to find the root cause of the problem. It does not present a clear solution, but it can serve as a guide for debugging similar issues.

### Containerd Tracing

The first thing is to make sure Jaeger is installed and accessible from the nodes of the cluster. Take a look at the [Jaeger operator](https://www.jaegertracing.io/docs/1.43/operator/), which can be installed by applying a few specs in the cluster. You will need an ingress controller to give it an IP address and external access. For jaeger-query and the frontend, kubectl port-forward will probably do the trick. The second step is to configure containerd to send the samples directly to the agent. The containerd section will need the tracing plugin and the OpenTelemetry [configuration](https://github.com/containerd/containerd/blob/main/docs/tracing.md).

```toml
root = "C:\\ProgramData\\containerd\\root"
state = "C:\\ProgramData\\containerd\\state"
version = 2

imports = ["C:\\Program Files\\\\containerd\\conf.d\\*.toml"]

[grpc]
  address = "\\\\.\\pipe\\containerd-containerd"

[plugins]

  [plugins."io.containerd.internal.v1.tracing"]
    sampling_ratio = 1.0
    service_name = "containerd"

  [plugins."io.containerd.tracing.processor.v1.otlp"]
    endpoint = "http://10.0.0.5:30841"

  [plugins."io.containerd.grpc.v1.cri"]
    sandbox_image = "projects-stg.registry.vmware.com/tkg/pause:3.8-windows-amd64"
    [plugins."io.containerd.grpc.v1.cri".cni]
      bin_dir = "C:/opt/cni/bin"
      conf_dir = "C:/etc/cni/net.d"
```

Notice the endpoint, where I’m using a NodePort for the agent service. The last thing is to set the debug level in the containerd process, so you can see more information in the trace. It is also useful to enable logging in the service installed on the node.

```powershell
sc.exe config containerd binPath="c:\Program Files\containerd\containerd.exe \
  --run-service --log-file=c:\tmp\containerd.log -l debug"
```

After restarting the service and creating the pod again, you can see the RunPodSandbox trace:

{{ <site.figure src="images/trace.png" alt="Jaeger trace of RunPodSandbox" caption="The RunPodSandbox trace: the CNI setup takes about 5 seconds" light={true} /> }}

There are 2 interesting events: first, at `51.65ms`, `begin cni setup`, and 5 seconds later, `cni result`. OK, so the issue seems to be inside the CNI plugin. This particular plugin talks to the agent via gRPC, passing commands like `CmdAdd` and `CmdDel` every time a pod is created or deleted.

### Debugging the CNI plugin

After deducing that the problem is in the CNI, I increased the log level of the agent that receives the request:

```text
10:15:26.814722    3620 server.go:425] Received CmdAdd request cni_args:{container_id:"5b2919415cea791dd4ddff000f46e4ada5386e0c3147ae17ac5eebb82e008418" netns:"786877ce-0bdc-4ff7-a58a-0ba3a62b2a5d" ifname:"eth0" args:"K8S_POD_UID=ed06be31-28f0-44e8-b03e-be36a8e24afa;IgnoreUnknown=1;K8S_POD_NAMESPACE=default;K8S_POD_NAME=db-6cqff;K8S_POD_INFRA_CONTAINER_ID=5b2919415cea791dd4ddff000f46e4ada5386e0c3147ae17ac5eebb82e008418" path:"C:/opt/cni/bin" network_configuration:"{\"capabilities\":{\"dns\":true},\"cniVersion\":\"0.3.0\",\"ipam\":{\"type\":\"host-local\"},\"name\":\"cni\",\"runtimeConfig\":{\"dns\":{\"Servers\":[\"100.0.0.10\"],\"Searches\":[\"default.svc.cluster.local\",\"svc.cluster.local\",\"cluster.local\"],\"Options\":[\"ndots:5\"]}},\"type\":\"cni\"}"}
10:15:26.888326    3620 server.go:495] "Allocated IP addresses" container="5b2919415cea791dd4ddff000f46e4ada5386e0c3147ae17ac5eebb82e008418" result=&{Result:{CNIVersion:0.4.0 Interfaces:[] IPs:[{Version:4 Interface:<nil> Address:{IP:100.96.3.22 Mask:ffffff00} Gateway:100.96.3.1}] Routes:[] DNS:{Nameservers:[] Domain: Search:[] Options:[]}} VLANID:0}
10:15:26.889584    3620 server_windows.go:42] Got runtime DNS configuration: {[100.64.0.10]  [default.svc.cluster.local svc.cluster.local cluster.local] []}
10:15:26.891166    3620 interface_configuration_windows.go:136] Configuring IP address for container 5b2919415cea791dd4ddff000f46e4ada5386e0c3147ae17ac5eebb82e008418
10:15:29.386133    3620 pod_configuration_windows.go:97] Adding OVS port db-6cqff-568022 for container 5b2919415cea791dd4ddff000f46e4ada5386e0c3147ae17ac5eebb82e008418
10:15:30.354081    3620 agent.go:531] Deleting stale flows from previous round if any
10:15:30.354788    3620 agent.go:463] Persisting round number 12 to OVSDB
10:15:30.363033    3620 agent.go:468] Round number 12 was persisted to OVSDB
10:15:31.772203    3620 interface_configuration_windows.go:260] Send gratuitous ARP from container interface is not supported on Windows, return nil
10:15:31.772867    3620 pod_configuration.go:268] Configured interfaces for container 5b2919415cea791dd4ddff000f46e4ada5386e0c3147ae17ac5eebb82e008418
10:15:31.772867    3620 server.go:522] CmdAdd for container 5b2919415cea791dd4ddff000f46e4ada5386e0c3147ae17ac5eebb82e008418 succeeded
```

Then I measured how long the calls took. Notice that there are ~5 seconds between the event being received and the final success.

{{ <site.figure src="images/data.jpg" alt="Diagram of the time between CNI calls" caption="Time between the calls inside the CNI agent" width={500} light={true} /> }}

There are other ways to find these bottlenecks, like `go pprof`, which can build a call tree and measure it. When the pprof interface is not open, you can add `klog.Info` statements between the calls and keep measuring until you find the bottleneck.

Without going into too much detail about the issue in the CNI, it turned out that `Get-NetAdapter` calls were being used to verify the existence of the container interface. Those direct PowerShell calls are very slow and costly.

## Conclusion

Using external commands (mainly scripts) to execute tasks with the kernel can become a problem. PowerShell is very complete and useful, but it will slow down your application, and you will notice it when your service is under pressure.

Windows syscalls are available in Go, although coverage can be lower, and some data structures may be [missing required information](https://golang.google.cn/pkg/syscall/?GOOS=windows&GOARCH=amd64). Microsoft provides a good library, hcsshim, that covers some networking and process [functionality](https://github.com/microsoft/hcsshim).

In summary, Go could come with a higher-level, faster built-in API, so that these PowerShell cmdlets can be replaced.
