+++
title = "What actually happens when a pod starts"
description = "How a Kubernetes node runs a container: namespaces, cgroups, the CRI, and the path from kubelet to runc."
date = 2024-05-30

[taxonomies]
tags = ["kubernetes", "containerd", "cri", "runc", "linux"]
series = ["Kubernetes Under the Hood"]
+++

In layperson's terms, the container runtime is the software responsible for running containers in the host. Each Kubernetes node is accountable for running the workload and comprises a container runtime, a Kubelet (that manages the runtime through the CRI interface), and, in most cases, a Service proxy, with the default proxy called *kube-proxy*. The container runtime follows the OCI runtime specification, which aims to define a container's configuration, execution environment, and lifecycle. The runtime implementation is platform and OS-specific, and the specification describes the differences between these OS nuances.

From the summarization of the five principles of Standard Containers, the goal is encapsulating a software component and all its dependencies in a self-describing and portable format so that any compliant runtime can run it without extra dependencies:

1. **Standard operations:** containers can be created, started, and stopped using standard container tools.
2. **Content-agnostic:** all standard operations have the same effect regardless of the content.
3. **Infrastructure-agnostic:** a container can run in any OCI-supported infrastructure; it can be bundled on a laptop and sent to a production instance later.
4. **Designed for automation:** because they offer the same standard operations regardless of the content and infrastructure, containers are well suited for automation.
5. **Industrial-grade delivery:** by leveraging all the properties listed before, containers enable large and small enterprises to streamline and automate their software delivery pipelines.

There are a few known implementations based on the specification. *gVisor*, for example, is a container sandbox developed by Google that puts an application kernel between the container and the host. The most used one is *runc* (for Windows nodes, the *runhcs* fork). This CLI tool spawns and runs containers from a low-level perspective; these are known as low-level container runtimes. They are the basic building blocks and are not intended for end-user usage. Instead, a high-level container runtime, like *containerd* or *CRI-O*, must be called. The rest of this post follows that integration.

## Isolation mechanisms

On Linux operating systems, a "container" is not a particular feature in the Kernel; instead, it is a grouping of functionalities that allow the application to be isolated. The first is the namespace. Processes apply this logical mechanism, and it defines the boundaries of the resources a process can access and manage. There are different namespaces (*cgroup*, *ipc*, *mnt*, *net*, *pid*, *time*, *user*, *uts*), each responsible for defining the boundary for a particular part of the system.

For the experiment below, docker and kind must be installed on the machine with a running cluster. The Kubernetes apiserver runs as *hostNetwork*, using the same IP address as the node it's running on; this can be confirmed by entering the container network namespace and checking the IP address.

```bash
# Find the container apiserver PID
CONTAINER_NAME="kube-apiserver"
kind$ CTR_ID=`crictl ps --name $CONTAINER_NAME -o json | \
    jq ".containers[0].id" -r`
kind$ CTR_PID=`crictl inspect $CTR_ID | jq ".info.pid"`

# Enter the container Network namespace and list the IP address
kind$ nsenter -t $CTR_PID -n ip addr
12: veth8ab19dbb@if2: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP group default
    link/ether 46:47:d3:8f:e7:22 brd ff:ff:ff:ff:ff:ff link-netns cni-296b8360-9779-fb51-d800-632a2ced0718
    inet 10.244.0.1/32 scope global veth8ab19dbb
       valid_lft forever preferred_lft forever
    inet6 fe80::4447:d3ff:fe8f:e722/64 scope link
       valid_lft forever preferred_lft forever
143: eth0@if144: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP group default
    link/ether 02:42:ac:12:00:02 brd ff:ff:ff:ff:ff:ff link-netnsid 0
    inet 172.18.0.2/16 brd 172.18.255.255 scope global eth0
       valid_lft forever preferred_lft forever
    inet6 fc00:f853:ccd:e793::2/64 scope global nodad
       valid_lft forever preferred_lft forever
    inet6 fe80::42:acff:fe12:2/64 scope link
       valid_lft forever preferred_lft forever
…
```

If you'd rather run it from your machine than from inside the kind node, the same steps work through `docker exec`:

```bash
# Usage: CLUSTER_NAME=kind ./nsenter.sh
CLUSTER_NAME=${CLUSTER_NAME:-kind}
CONTAINER_NAME="kube-apiserver"

function run_docker() {
    docker exec ${CLUSTER_NAME}-control-plane $@
}

CTR_ID=`run_docker crictl ps --name $CONTAINER_NAME -o json | jq ".containers[0].id" -r`
CTR_PID=`run_docker crictl inspect $CTR_ID | jq ".info.pid"`

run_docker nsenter -t $CTR_PID -n ip addr
```

The control groups (*cgroups*), with v2 support stable since Kubernetes v1.25, enforce resource management for pods and containers, including CPU/memory requests and limits for the workloads in a particular group (Pod) of isolated processes.

Kindnet is the default CNI from kind. In the Pod specification, it has a CPU limit of *100m*. You can check this limit value from the *cgroup* directly from the container. The first column is the allowed time quota for the processes inside this container that can run during the timespan in the second column, and all measurements are in μs:

```bash
# Using the Container PID function, now for the kindnet container
kind$ nsenter -t $CTR_PID -a cat /sys/fs/cgroup/cpu.max
10000 100000
```

On Windows nodes, two container isolation modes are available: *process* and *hyper-v* isolation. Both modes run containers identically from external management and user view; the difference is at the Kernel and the level of isolation between the containers. With *hyper-v* isolation, each container runs inside a highly optimized virtual machine and effectively has its own Kernel. *Process* isolation provides the isolation through *namespaces* (server silos), resource control (job objects), and other techniques; in this mode, the host kernel is shared across containers. At the time of writing, only process isolation is supported on Kubernetes Windows nodes.

## The Container Runtime Interface

Historically, *Kubernetes* started with *Docker* support only, later through a communication layer known as *dockershim*. This layer was removed in release v1.24, and the preferred and default means of communication is an interface called the Container Runtime Interface (CRI). This plugin interface allows the Kubelet to use a wide range of container runtimes without requiring recompilation of the cluster's components. As observed, the node consists of a Kubelet and a container runtime (*containerd* in this post), and the CRI comprises definitions of protocol buffers, a gRPC API, and its libraries. The Kubelet is only a client and communicates with the container runtime (the gRPC API server) through a Unix socket (locally bound).

{{ <site.figure src="images/cri-call-path.svg" alt="kubelet calls the CRI plugin in containerd over gRPC; containerd hands off to containerd-shim-runc-v2 over ttRPC, which calls runc to start the container" caption="The call path from the kubelet to a running container" /> }}

It's important to note the two primary services available. The *ImageService* is responsible for pulling, removing, and inspecting images from an OCI repository. The *RuntimeService* is responsible for managing the container and pod lifecycle, as well as interacting with containers directly with the exec, port-forward, and attach functionalities. In the latest version, the *Protobuf* definition *api.proto* exists in */staging/src/k8s.io/cri-api/pkg/apis/runtime/v1* in the Kubernetes source code. A few *RPC* methods available by service are (trimmed):

```protobuf
service ImageService {
 // ImageStatus returns the status of the image. If the image is not
 // present, returns a response with ImageStatusResponse.
 rpc ImageStatus(ImageStatusRequest)

 // ImageFSInfo returns information of the filesystem that is used to
 // store images.
 rpc ImageFsInfo(ImageFsInfoRequest)

 // ListImages lists existing images.
 rpc ListImages(ListImagesRequest)

 // PullImage pulls an image with authentication config.
 rpc PullImage(PullImageRequest)

 // RemoveImage removes the image.
 rpc RemoveImage(RemoveImageRequest)
}
```

A Pod is a group of containers (sharing the same network namespace) and resource constraints. The CRI isolation environment is called a *PodSandbox*; in the case of *containerd*, the sandbox represents the Pod's shared Linux namespaces. With the *Protobuf* definition in place, let's see the entire call path, starting with the Kubelet as a gRPC client in the CRI interface to the *containerd* gRPC server. The RuntimeService is defined as follows:

```protobuf
service RuntimeService {
 // RunPodSandbox creates and starts a pod-level sandbox.
 rpc RunPodSandbox(RunPodSandboxRequest)

 // This call is idempotent, and must not return an
 // error if all relevant resources have already
 // been reclaimed. kubelet will call StopPodSandbox
 // at least once before calling RemovePodSandbox.
 rpc StopPodSandbox(StopPodSandboxRequest)

 // RemovePodSandbox removes the sandbox.
 rpc RemovePodSandbox(RemovePodSandboxRequest)

 // ListPodSandbox returns a list of PodSandboxes.
 rpc ListPodSandbox(ListPodSandboxRequest)

 // RemoveContainer removes the container. If the container
 // is running, the container must be forcibly removed.
 rpc RemoveContainer(RemoveContainerRequest)

 // CreateContainer creates a new container in specified PodSandbox
 rpc CreateContainer(CreateContainerRequest)
    …
}
```

## Kubelet and containerd

The Kubelet manages the Pod lifecycle, calling the RPC stubs from the *RuntimeService* service. For example, the Kubelet creates a new Pod sandbox environment with the *RunPodSandbox* method. Once the Pod sandbox is active, containers from the Pod can be managed inside it. On deletion, *RemovePodSandbox* cleans up the containers before finally removing the Pod sandbox. The same happens across the entire lifecycle, from the Kubelet to the CRI plugin on containerd via gRPC calls.

The Kubelet, when installed via kubeadm, uses the `--container-runtime-endpoint=unix:///run/containerd/containerd.sock` flag to connect directly to the containerd endpoint. The runtime is installed as a systemd service, and its configuration exists by default on */etc/containerd/config.toml*. The CRI plugin configuration is under the `"io.containerd.grpc.v1.cri"` section; besides the global configuration below, it's possible to configure the *runc*, *cni*, and *registry* submodules:

```toml
  [plugins."io.containerd.grpc.v1.cri"]
    disable_apparmor = false
    disable_cgroup = false
    disable_hugetlb_controller = true
    disable_proc_mount = false
    disable_tcp_service = true
    enable_selinux = false
    enable_tls_streaming = false
    restrict_oom_score_adj = false
    sandbox_image = "registry.k8s.io/pause:3.7"
    systemd_cgroup = false
    tolerate_missing_hugetlb_controller = true
    …
```

The CRI plugin lives inside containerd and handles all service requests from the Kubelet, using the runtime internals to manage images and the actual containers. The CRI plugin also starts and stops the CNI plugin and initializes networking for the Pod.

It's important to understand that containerd does not launch containers. It acts as a higher-level manager, a hub that coordinates the activities and requests. The lower-level programs are called "runtimes" (*runc* in this example), and they are responsible for directly starting, stopping, and managing containers locally; this happens after containerd lays out the container's filesystem and creates all the necessary configuration.

Communication with runc does not occur directly from the higher-level runtime either. Instead, *containerd* invokes an executable "shim" called *containerd-shim-runc-v2* that listens on a socket and communicates via *ttRPC*. The component that finally calls *runc* is the shim: it receives commands from the higher-level runtime and exists for each Pod, handling all of that Pod's containers. So the full path for a new Pod is:

1. **Kubelet** calls `RunPodSandbox`, `CreateContainer` and then `StartContainer` over gRPC on the containerd socket.
2. **The CRI plugin** inside containerd handles the call, prepares the image, the filesystem, and the Pod network through CNI.
3. **containerd-shim-runc-v2** receives the request from containerd over ttRPC.
4. **runc** creates the namespaces and cgroups from the OCI spec and starts the process.

The final piece of the node components is kube-proxy, which takes care of Services; that's a topic for another post.

## Further reading

- [Containerd Runtime V2 documentation](https://github.com/containerd/containerd/blob/main/core/runtime/v2/README.md)
- [Firecracker MicroVM](https://firecracker-microvm.github.io/)
