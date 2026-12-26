+++
title = "Kubernetes Windows Nodes"
description = "Set up a Windows node for Kubernetes development, and trace a kubelet CPU stats problem down to the CRI."
date = 2024-01-04
aliases = ["/2024/0104/"]

[taxonomies]
tags = ["kubernetes", "windows"]
series = ["Windows on Kubernetes"]

[extra]
migrated_from = "https://knabben.github.io/old-site/2024/0104/"
featured = true   # shown on the home page
+++
## Introduction

On Day 1, after [the first steps](@/blog/running-windows-cluster-locally/index.md) and setting up a Kubernetes cluster, I was left wondering what to do next. Running mundane workloads was definitely not the reason for setting up the cluster in the first place. Instead, I want to develop Kubernetes itself from this environment, specifically the Windows node components. In this post, I would like to share an experimental CLI tool created in SWDT (SIG Windows Dev Tools) that helps with binary deployment and node configuration, with a simple syntax and standardized configurations.

I also describe the concise development workflows I use daily for testing and validating newly built custom components. The idea of this toolkit is to give developers more robust and reusable mechanisms than shell scripts (which are perfectly fine) for managing Windows nodes remotely.

## SIG Windows Development Environment

{% <devlab.callout type="tip" title="Update"> %}
A new demo in Brazilian Portuguese can be found [here](https://www.youtube.com/watch?v=krI6Ivv7zdQ).
{% </devlab.callout> %}

The SWDT repository contains the [experiments/swdt](https://github.com/kubernetes-sigs/sig-windows-dev-tools/tree/master/experiments/swdt) folder for the proof-of-concept CLI. There’s great documentation in the project, provided by Mateusz Loskot, on how to set up the same Windows cluster using Hyper-V; check if it fits your use case. After compiling with `make build`, the binary provides a few subcommands. Before looking at the command options, let’s explore the configuration format.

### Settings

The configuration file has the following fields, and is passed to swdt with the flag `--config`.

```yaml
apiVersion: windows.k8s.io/v1alpha1
kind: Node
metadata:
  name: sample
spec:
  credentials:
    username: Administrator
    hostname: 192.168.122.220:22
    privateKey:
  setup:
    enableRDP: true
    chocoPackages:
      - vim
      - grep
  kubernetes:
    provisioners:
      - name: containerd:
        version: 1.7.11
        sourceURL: http://xyz/containerd.exe
        destination: c:\Program Files\containerd\bin\containerd.exe
        overwrite: true
      - name: kubelet
        version: 1.29.0
        sourceURL: http://xyz/kubelet.exe
        destination: c:\k\kubelet.exe
        overwrite: true
```

- Credentials: SSH settings, with either a password or a private key path (neither is encrypted in this version)
- Setup: options for the initial node bootstrap
- Kubernetes: installation of auxiliary Kubernetes binaries

### Initial node setup

The initial setup bootstraps the basic node settings and installs the packages a developer needs to work inside the node. Right now it can:

1. Enable the Remote Desktop Service
2. Install the Chocolatey package manager for Windows and a list of packages (vim and grep in the sample):

{{ <site.figure src="images/setup.gif" alt="Animation of swdt setting up a node" caption="swdt running the initial node setup" /> }}

### Kubernetes binaries locations and deployment

SWDT has developed the idea of **provisioners**, a list of objects used to replace specific binaries on your machine, mostly for Kubernetes and containerd services that have already been created in the Windows VM. Developers can compile a custom binary on their own machine, using the target architecture, and push it directly to the node, where the Windows service is automatically restarted afterward. This significantly reduces the time required to replace components at runtime on a Windows node while testing and developing them.

In the example, `containerd` and `kubelet` were both compiled with `GOOS=windows` in the Linux GOPATH and uploaded to the running Windows node:

{{ <site.figure src="images/kubernetes.gif" alt="Animation of swdt deploying Kubernetes binaries" caption="swdt replacing the containerd and kubelet binaries" /> }}

#### BONUS: Enabling tracing

The containerd Windows service can be changed to enable logs and tracing. For more information, look at this [old post](@/blog/windows-cni-tracing-and-deep-dive/index.md).

## Deep diving on a real use case

### CRI, gRPC connections and API

According to the [official documentation](https://kubernetes.io/docs/concepts/architecture/cri/), the CRI (Container Runtime Interface) is a plugin interface that allows the kubelet to use a wide range of container runtimes without recompiling the cluster’s components. Each node has a container runtime, so that the kubelet can launch pods and their containers. CRI is the primary protocol for communication between the kubelet and the container runtime (containerd, cri-o, etc.). This 2016 [blog post](https://kubernetes.io/blog/2016/12/container-runtime-interface-cri-in-kubernetes/) states that the CRI comprises protocol buffer definitions, a gRPC API, and its own libraries. The kubelet itself is only a client, and communicates with the container runtime (the gRPC API server) through a Unix socket (locally bound).

{{ <site.figure src="images/architecture.png" alt="Diagram of the kubelet, the CRI plugin, containerd and CNI" caption="From the kubelet to the containers, through the CRI plugin and containerd" light={true} /> }}

The Kubernetes API has two services: RuntimeService and ImageService. To set the communication socket, the kubelet uses two flags: `--container-runtime-endpoint` and `--image-service-endpoint`. The RuntimeService has an interface for exec, attach and port-forward requests. It also provides interfaces for managing the lifecycle of a pod and providing statistics. The ImageService provides Remote Procedure Calls (RPCs) to pull an image from a repository, inspect it, and remove it.

```go
// Runtime service defines the public APIs for remote container runtimes
service RuntimeService {
	...
    rpc RunPodSandbox(RunPodSandboxRequest) returns (RunPodSandboxResponse) {}
    rpc StopPodSandbox(StopPodSandboxRequest) returns (StopPodSandboxResponse) {}
    rpc RemovePodSandbox(RemovePodSandboxRequest) returns (RemovePodSandboxResponse) {}
    rpc PodSandboxStatus(PodSandboxStatusRequest) returns (PodSandboxStatusResponse) {}
    rpc ListPodSandbox(ListPodSandboxRequest) returns (ListPodSandboxResponse) {}
	...
}
// ImageService defines the public APIs for managing images.
service ImageService {
    rpc ListImages(ListImagesRequest) returns (ListImagesResponse) {}
    rpc PullImage(PullImageRequest) returns (PullImageResponse) {}
	...
}
```

To understand the entry point of the next journey, let’s first look at how we can access these endpoints in practice. The kubelet is a client, so there isn’t much to observe here except for its client implementation (which we will revisit later; for now we can access it using kubectl).

`Containerd` has a second layer that provides the CRI server API. This gRPC API is accessed through the CRI plugin, which is configured under the `io.containerd.grpc.v1.cri` section of the configuration file. The `cri` plugin uses containerd to manage the complete lifecycle of containers and all container images. It also handles pod networking using CNI. To interact with the gRPC interface, you can use the `crictl` tool, for example to list all pods or retrieve their stats on the node.

```text
PS C:\Users\Administrator> crictl stats  -o table

CONTAINER           NAME                                                CPU %               MEM                 DISK                INODES
03f68fd87079e       cpulimittest-57aeaf8c-406e-4568-bba7-5ba86e390b04   44.81               121.1MB             37.75MB             0
c2cdaa1334388       cpulimittest-71a8a462-bfb6-4306-a1be-176f0266ebf1   53.41               121.5MB             37.75MB             0
```

To access `containerd` directly, you can still use the `ctr` tool. To list the images and the running sandbox pods, you can do something like:

```text
PS C:\Users\Administrator> ctr -n k8s.io task ls
TASK                                                                PID      STATUS    
03f68fd87079e79116818242b12a9f4ba06510dae4740087f07a3adc97e207f3    24436    RUNNING

PS C:\Users\Administrator> Get-Process -Id 24436 | Format-table *

Name    Id PriorityClass FileVersion HandleCount WorkingSet PagedMemorySize PrivateMemorySize VirtualMemorySize TotalProcessorTime SI Handles            VM      WS       PM   NPM Path                                       Company      CPU ProductVersion Description Prod
                                                                                                                                                                                                                                                                          uct  
----    -- ------------- ----------- ----------- ---------- --------------- ----------------- ----------------- ------------------ -- -------            --      --       --   --- ----                                       -------      --- -------------- ----------- ----
pwsh 24436        Normal                     573    3751936        40202240          40202240         613908480 00:00:02.5781250    5     573 2203932131328 3751936 40202240 50872 C:\Program Files\PowerShell\powershell.exe         2.578125
```

The last layer you may want to access is the creation of a container directly in the Windows OS. The OCI provides a standard CLI tool called `"runc"` (used by “containerd” under the hood) to create an isolated and resource-restricted process. On Windows, things are different: there are no cgroups and namespaces like in Linux. Instead, Windows implements the same isolation mechanisms via Job Objects (cgroups) and Object Namespaces (namespaces). The call goes directly to a subsystem called the [Host Compute Service (HCS)](https://learn.microsoft.com/en-us/virtualization/windowscontainers/deploy-containers/containerd), and the CLI in this case is called `"runhcs"`.

{% <devlab.diagram id="kubernetes-windows-nodes-diagram-1" label="From containerd to Windows isolation" description="containerd calls the Host Compute Service, which provides control groups, object namespaces and layer capabilities."> %}
flowchart TD
    containerd --> HCS[Host Compute Service]
    HCS --> cg[Control Groups]
    HCS --> ns[Object Namespace]
    HCS --> Layer[Layer Capabilities]
{% </devlab.diagram> %}

This example uses a native Windows tool called `hcsdiag.exe` instead, to access the local containers running on the machine, read a file and execute commands in the container, with the same functionality as `runhcs`:

```text
PS C:\Users\Administrator> hcsdiag read 03f68fd87079e79116818242b12a9f4ba06510dae4740087f07a3adc97e207f3 "c:\Windows\System32\drivers\etc\hosts"

# Kubernetes-managed hosts file.

127.0.0.1       localhost
::1     localhost ip6-localhost ip6-loopback
fe00::0 ip6-localnet
fe00::0 ip6-mcastprefix
fe00::1 ip6-allnodes
fe00::2 ip6-allrouters
192.168.15.167  cpulimittest-57aeaf8c-406e-4568-bba7-5ba86e390b04
PS C:\Users\Administrator> hcsdiag exec 03f68fd87079e79116818242b12a9f4ba06510dae4740087f07a3adc97e207f3 ipconfig

Windows IP Configuration

Ethernet adapter vEthernet (a9f5cf921ea270074c43af661312016dee9e7f5d59b949e6e21ce9a0a3846236_Calico):

Connection-specific DNS Suffix  . : cpu-resources-test-windows-7116.svc.cluster.local
Link-local IPv6 Address . . . . . : fe80::9055:ad42:5090:120f%45
IPv4 Address. . . . . . . . . . . : 192.168.15.167
Subnet Mask . . . . . . . . . . . : 255.255.255.192
Default Gateway . . . . . . . . . : 192.168.15.129
```

If you want to see more tricks related to this stack, these two videos are recommended:

- [Kubernetes Is Not Magic III.: Kubelet, Containerd, CRI(-0) and runc](https://www.youtube.com/watch?v=3dPWD64eeBM)
- [Who’s Running My Pods? A Deep Dive into the K8s Container Runtime Interface - Phil Estes](https://www.youtube.com/watch?v=f4x8Yk5rhUg)

### CRI API and cAdvisor KEP

The CRI provides abstractions for container runtimes to integrate with Kubernetes, and expects the runtime to provide resource [usage statistics](https://github.com/kubernetes/community/blob/master/contributors/devel/sig-node/cri-container-stats.md) for the containers. The cAdvisor library (an open-source project) previously provided the information about CPU and memory, and these metrics were aggregated in the kubelet’s Summary API. With the adoption of CRI, the goal is now to extract all metrics from there.

The CPU, memory and filesystem information is gathered via these gRPC stubs:

```go
service RuntimeService {
    rpc ContainerStats(ContainerStatsRequest) returns (ContainerStatsResponse) {}
    rpc ListContainerStats(ListContainerStatsRequest) returns (ListContainerStatsResponse) {}
    rpc PodSandboxStats(PodSandboxStatsRequest) returns (PodSandboxStatsResponse) {}
    rpc ListPodSandboxStats(ListPodSandboxStatsRequest) returns (ListPodSandboxStatsResponse) {}
}
```

You can extract these metrics from the kubelet of a specific node using kubectl:

```bash
$ kubectl get --raw "/api/v1/nodes/kind-control-plane/proxy/stats/summary”
```

There are more metrics than in this sample. Let’s focus on the CPU for now:

```json
 {
   "pods": {
      "podRef": {"name": "cpulimittest-57aeaf8c-406e-4568-bba7-5ba86e390b04"},
      "startTime": "2024-01-20T22:06:16Z",
      "containers": [
        {
          "name": "cpulimittest-57aeaf8c-406e-4568-bba7-5ba86e390b04",
          "startTime": "2024-01-20T22:06:18Z",
          "cpu": {
            "time": "2024-01-22T19:48:13Z",
            "usageNanoCores": 504720890,
            "usageCoreNanoSeconds": 82450187500000
          },
          "memory": {},
          "rootfs": {},
          "logs": {}
        }
      ],
      "cpu": {
        "time": "2024-01-22T19:48:13Z",
        "usageNanoCores": 504720890,
        "usageCoreNanoSeconds": 82450187500000
      },
      "memory": {},
      "network": {},
      "volume": []
    }
}
```

The primary problem is that the Container Runtime Interface (CRI) doesn’t offer enough data to cover the specifications of both endpoints. This leads to confusion when cAdvisor and CRI content is merged during the request, resulting in inconsistent metrics due to the different origins. The problem can escalate across operating systems with different code paths.

A new KEP (Kubernetes Enhancement Proposal) was created to [replace the cAdvisor](https://github.com/kubernetes/enhancements/blob/master/keps/sig-node/2371-cri-pod-container-stats/README.md#summary-pod-stats-object) metrics path and exclusively use the CRI (Container Runtime Interface) path. As part of this, the `PodSandboxStats` stub was created. This feature, which relies only on CRI, is currently in beta. You can test it by enabling the `PodAndContainerStatsFromCRI` feature gate.

When accessing the `/stats/summary` endpoint with the feature gate disabled, a request is made directly to the `listPodStatsPartiallyFromCRI` kubelet function.

```go
func (p *criStatsProvider) listPodStats(ctx context.Context, updateCPUNanoCoreUsage bool) ([]statsapi.PodStats, error) {
    if p.podAndContainerStatsFromCRI {
        return p.listPodStatsStrictlyFromCRI(ctx, updateCPUNanoCoreUsage, containerMap, podSandboxMap, &rootFsInfo)
        if err == nil {
            return result, nil
        }
		// ...
    }
    return p.listPodStatsPartiallyFromCRI(ctx, updateCPUNanoCoreUsage, containerMap, podSandboxMap, &rootFsInfo)
}
```

The handler calls the `listPodStats` function in `pkg/kubelet/stats/cri_stats_provider.go`. That function calls `getPodAndContainerMaps` and uses the runtimeService to call `Listcontainers` and `ListPodSandbox`.

The code in `listPodStatsPartiallyFromCRI` then processes the result and iterates over it, merging the other values from cAdvisor:

```go
func (p *criStatsProvider) listPodStatsPartiallyFromCRI(ctx context.Context, updateCPUNanoCoreUsage bool, containerMap map[string]*runtimeapi.Container, podSandboxMap map[string]*runtimeapi.PodSandbox, rootFsInfo *cadvisorapiv2.FsInfo) ([]statsapi.PodStats, error) {
    resp, err := p.runtimeService.ListContainerStats(ctx, &runtimeapi.ContainerStatsFilter{})  // ListContainerStats from CRI (containerd)
    allInfos, err := getCadvisorContainerInfo(p.cadvisor)
    caInfos, allInfos := getCRICadvisorStats(allInfos)
	
    for _, stats := range resp {
        p.addPodNetworkStats(ps, podSandboxID, caInfos, cs, containerNetworkStats[podSandboxID])
        p.addPodCPUMemoryStats(ps, types.UID(podSandbox.Metadata.Uid), allInfos, cs)
        p.addSwapStats(ps, types.UID(podSandbox.Metadata.Uid), allInfos, cs)
        p.addProcessStats(ps, types.UID(podSandbox.Metadata.Uid), allInfos, cs)
    }
}
```

OK, gRPC named pipes are not supported by grpcurl (the tool we are using to call the stub), so let’s use TCP instead. In the `c:\Program Files\containerd\config.toml` configuration file, change these parameters:

```toml
[grpc]
  address = "\\\\.\\pipe\\containerd-containerd"
  gid = 0
  tcp_address = "192.168.122.220:8888"

[plugins]
    [plugins."io.containerd.grpc.v1.cri"]
        disable_tcp_service = false
```

This example shows how to call the CRI endpoint directly with grpcurl, using the Linux node instead, on containerd 1.7.12:

```bash
$ grpcurl \
  -import-path ~/go/src/github.com/containerd/containerd/vendor/k8s.io/cri-api/pkg/apis/runtime/v1 \
  -import-path ~/go/src/github.com/containerd/containerd/vendor \
  -proto api.proto -plaintext 192.168.122.220:8888 \
  runtime.v1.RuntimeService/ListContainerStats
```

ListContainerStats should return something like:

```json
{
  "stats": {
      "attributes": {
        "metadata": {
          "name": "cpulimittest-57aeaf8c-406e-4568-bba7-5ba86e390b04"
        }
      },
      "cpu": {
        "timestamp": "1705956821372245000",
        "usageCoreNanoSeconds": {
          "value": "84401234375000"
        },
        "usageNanoCores": {
          "value": "407471100"
        }
      },
      "memory": {},
      "writableLayer": {}
  }
}
```

### An interesting Containerd metric issue

Woof! That was a long ride! From this point on, we at least know how to hot-swap binaries on Windows nodes in Kubernetes, and have a general idea of how metrics are extracted from the runtime. So, let me tell you a story :)

The daily end-to-end (E2E) job, using the latest version of containerd, started having issues with a specific test, which failed intermittently.

`[It] [sig-windows] [Feature:Windows] Cpu Resources [Serial] Container limits should not be exceeded after waiting 2 minutes`

If you examine the code base (located at k/k/test/e2e/windows/cpu_limits.go), the test begins by starting 2 pods with resource limits and a PowerShell job that consumes all available CPU for the isolated process. While the job is running, the test checks the CPU value at the `/stats/summary` endpoint. If the value is `0`, which should never happen while the PowerShell script is running, it indicates a failure. This occasionally occurs, as shown in the image.

{{ <site.figure src="images/wait.png" alt="Failed test report: reported CPU usage is 0" caption="The failing test: CPU usage is reported as 0" /> }}

{% <devlab.callout type="info" title="Note"> %}
This only happens in the containerd 1.7 daily test. The other test, running on containerd 1.6, has never failed. This never happens on Linux.
{% </devlab.callout> %}

The first step is to replicate it locally. I need to compile containerd in these two versions (1.6 and 1.7) and run the same upstream test. Let’s use the `swdt` provisioner:

```text
$ cd ~/go/src/github.com/containerd/containerd/
containerd$ git checkout v1.7.12
containerd$ GOOS=windows make bin/containerd
containerd$ file bin/containerd
bin/containerd: PE32+ executable (console) x86-64, for MS Windows, 8 sections
containerd$ swdt kubernetes
```

The containerd service is restarted with the new binary, and running e2e.test confirms the issue. It makes sense now to emulate the test. The first thing we can do is curl the `/stats/summary` endpoint in a loop, as we did before, and check the return:

```text
$ while true; do kubectl get --raw "/api/v1/nodes/win-j9svr57644r/proxy/stats/summary"  | jq '.pods[] | [ .podRef.name,.cpu.usageNanoCores ] | @csv'; done | grep cpulimit
"\"cpulimittest-57aeaf8c-406e-4568-bba7-5ba86e390b04\",439449510"
"\"cpulimittest-71a8a462-bfb6-4306-a1be-176f0266ebf1\",503096265"
"\"cpulimittest-57aeaf8c-406e-4568-bba7-5ba86e390b04\",0"
"\"cpulimittest-71a8a462-bfb6-4306-a1be-176f0266ebf1\",0"
"\"cpulimittest-57aeaf8c-406e-4568-bba7-5ba86e390b04\",1506845973"
"\"cpulimittest-71a8a462-bfb6-4306-a1be-176f0266ebf1\",337382462"
"\"cpulimittest-57aeaf8c-406e-4568-bba7-5ba86e390b04\",0"
"\"cpulimittest-71a8a462-bfb6-4306-a1be-176f0266ebf1\",0"
```

Let’s recompile and push the latest changes to this branch to confirm that this unexpected behavior does not occur on version 1.6.

```text
containerd$ git checkout v1.6.27
containerd$ GOOS=windows make bin/containerd
containerd$ swdt kubernetes

# Getting the /stats/summary endpoint again

"\"cpulimittest-57aeaf8c-406e-4568-bba7-5ba86e390b04\",500618452"
"\"cpulimittest-71a8a462-bfb6-4306-a1be-176f0266ebf1\",478772447"
"\"cpulimittest-71a8a462-bfb6-4306-a1be-176f0266ebf1\",478772447"
"\"cpulimittest-57aeaf8c-406e-4568-bba7-5ba86e390b04\",500618452"
"\"cpulimittest-71a8a462-bfb6-4306-a1be-176f0266ebf1\",478772447"
"\"cpulimittest-57aeaf8c-406e-4568-bba7-5ba86e390b04\",500618452"
```

Another way to retrieve this information is directly from containerd, using `crictl stats -o json`, which confirms that the bug is not in the kubelet. If you are curious enough (or still reading), take a look at `stats[].cpu.usageNanoCores` on version 1.6 and note that the value is `null`. Yes, the runtime does not return this value on this containerd branch, while version 1.7 returns an integer (although not always accurate, as mentioned).

If we dive into `container_stats_list.go` on containerd 1.6, we find the stub response code for `(c *criService) ListContainerStats`. Microsoft provides the stats from runhcs, and returns only `UsageCoreNanoSeconds: &runtime.UInt64Value{Value: wstats.Processor.TotalRuntimeNS}`; you can see the code [here](https://github.com/Microsoft/hcsshim/cmd/containerd-shim-runhcs-v1/stats). This returns `nil` in the `ListContainerStatsResponse` for the `usageCoreNano` field.

Some progress has been made in isolating the issue.

Before diving into the details, let’s first examine how the kubelet handles this response and how containerd 1.6 receives a value, to have a mental model of the entire stack.

To compile the kubelet with some klog calls for debugging and push the binary to the Windows node, use:

```bash
$ make WHAT=cmd/kubelet KUBE_BUILD_PLATFORMS=windows/amd64
$ swdt kubernetes
```

Now to the kubelet code. We saw before that `listPodStatsPartiallyFromCRI` extracts the metrics; the kubelet function `getAndUpdateContainerUsageNanoCores` provides the first `usageNanoCore` metric to be cached. This cache is stable: no matter how many requests I make in parallel, the value remains.

```go
func (p *criStatsProvider) makeContainerStats(
        ...
		var usageNanoCores *uint64
		if updateCPUNanoCoreUsage {
			usageNanoCores = p.getAndUpdateContainerUsageNanoCores(stats)
		} else {
			usageNanoCores = p.getContainerUsageNanoCores(stats)
		}
		if usageNanoCores != nil {
			result.CPU.UsageNanoCores = usageNanoCores
		}
}
```

Back on the newer version (1.7.12), when I curl the `/stats/summary` endpoint, the kubelet logs show that the path is not the same. All these functions are no longer reached, because the value is now calculated in the runtime and passed in the gRPC CRI response. Version 1.7 added a new function to calculate the `usageNanoCore` field value, which did not exist before. In the ListContainerStats function we now have:

```go
func (c *criService) toCRIContainerStats(...) {

    if cs.Cpu != nil && cs.Cpu.UsageCoreNanoSeconds != nil {
        // this is a calculated value and should be computed for all OSes
        nanoUsage, err := c.getUsageNanoCores(cntr.Metadata.ID, false, cs.Cpu.UsageCoreNanoSeconds.Value, time.Unix(0, cs.Cpu.Timestamp))
        cs.Cpu.UsageNanoCores = &runtime.UInt64Value{Value: nanoUsage}
    }
}
```

If we jump into `getUsageNanoCore`, there seems to be an error in the calculation of the `newUsageNanoCores` variable. This was migrated from the kubelet, and it is expected that `currentUsageCoreNanoSeconds` will be lower than `oldStats.UsageCoreNanoSeconds`. However, when multiple operations are updating the `containerStore` cache concurrently, this may not be the case.

The inconsistent behavior during testing may be caused by the kubelet or containerd calling the CRI API every 10 seconds.

```go
func (c *criService) getUsageNanoCores(containerID string, isSandbox bool, currentUsageCoreNanoSeconds uint64, currentTimestamp time.Time) (uint64, error) {
  
    // oldStats comes from a previous cached value
    container, err := c.containerStore.Get(containerID)
    oldStats = container.Stats

	newUsageNanoCores := uint64(float64(currentUsageCoreNanoSeconds-oldStats.UsageCoreNanoSeconds) /
		float64(nanoSeconds) * float64(time.Second/time.Nanosecond))
		
}
```

The issue is [open](https://github.com/containerd/containerd/issues/9531), and something is odd in the cache and its update function.

**The saga continues…**

## Contribute

Now that you have all the tools to start hacking on Kubernetes, are you interested in helping out with engaging challenges like this? Join the **#sig-windows** channel on the **[Kubernetes Slack](https://communityinviter.com/apps/kubernetes/community)** workspace and say hello!
