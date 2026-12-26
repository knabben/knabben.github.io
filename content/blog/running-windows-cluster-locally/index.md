+++
title = "Running Windows cluster locally"
description = "Create a local Kubernetes cluster with a Kind control plane and a Windows worker in a KVM virtual machine."
date = 2023-12-30
aliases = ["/2023/1230/"]

[taxonomies]
tags = ["kubernetes", "windows"]
series = ["Windows on Kubernetes"]

[extra]
migrated_from = "https://knabben.github.io/old-site/2023/1230/"
+++
## Introduction

Nowadays, hybrid OS Kubernetes clusters are a requirement for any PaaS product. Whether in managed Kubernetes solutions or not, the capability to run multiple operating systems in the same Kubernetes cluster has been a reality for quite some time. A few years ago, an initial attempt to create a local cluster in the [SIG-Windows Dev Tools](https://github.com/kubernetes-sigs/sig-windows-dev-tools) subproject showed how challenging it can be, due to different requirements such as supporting multiple host operating systems and keeping an immutable base image updated with each new release.

This post discusses some new experiments in the field of virtualization. QEMU with KVM has proven to be a good solution for running virtual machines with near-native performance, making it a valid technology to test the hypothesis of running a lightweight setup locally. It’s worth noting that other projects, such as [K3s](https://github.com/k3s-io/k3s/pull/7259), are also attempting to bring such technology to local machines. After two years, it’s important to consider alternative approaches and explore more native options.

{% <devlab.diagram id="running-windows-cluster-locally-diagram-1" label="Setting up the hybrid cluster" description="The admin creates the Windows VM and the Kind cluster, installs Calico, joins the VM with kubeadm and runs the E2E tests."> %}
sequenceDiagram

    participant adm as Admin
    participant kind as Kind
    participant win as QEMU/Windows
    participant calico as Calico CNI
    
    adm->>win: Create a new Windows 2022 VM
    adm->>kind: Create a new Kubernetes cluster on host 
    adm->>+calico: Install the Tigera Operator + CRD
    calico-->>-kind: Bootstrap the daemonset and controllers 
    
    adm->>+win: Kubeadm join with generated token
    win->>-kind: Joins the Windows VM in the Cluster
    calico-->>+calico: Windows node join detected  
    calico->>-win: Run the Windows Node Agent (pod) 
    adm->>kind: Run the E2E test suite    
{% </devlab.diagram> %}

### QEMU/KVM installations and Windows VMs

Let’s skip the complexity of this for now; later posts will take a deep dive into the automatic installation of Windows on QEMU/KVM. Here we assume that you already have a running version of Windows Datacenter 2019 or 2022. To enable the GUI, use the Desktop Experience.

{{ <site.figure src="images/install1.png" alt="Windows Server setup with the Desktop Experience selected" caption="Choose the Desktop Experience edition to get the GUI" width={600} light={true} /> }}

{{ <site.figure src="images/install2.png" alt="Windows Server setup copying files" caption="The installation in progress" width={600} light={true} /> }}

Check the interface with the *ipconfig* command on the node:

```text
Ethernet adapter vEthernet (Ethernet):

Connection-specific DNS Suffix  . :
Description . . . . . . . . . . . : Hyper-V Virtual Ethernet Adapter
   Physical Address. . . . . . . . . : 52-54-00-F5-C6-91
   DHCP Enabled. . . . . . . . . . . : Yes
   Autoconfiguration Enabled . . . . : Yes
   Link-local IPv6 Address . . . . . : fe80::2053:8fc5:a377:3f3c%12(Preferred)
   IPv4 Address. . . . . . . . . . . : 192.168.122.220(Preferred)
   Subnet Mask . . . . . . . . . . . : 255.255.255.0
   Lease Obtained. . . . . . . . . . : Sunday, December 31, 2023 7:56:23 AM
   Lease Expires . . . . . . . . . . : Sunday, December 31, 2023 9:26:23 AM
   Default Gateway . . . . . . . . . : 192.168.122.1
   DHCP Server . . . . . . . . . . . : 192.168.122.1
   DHCPv6 IAID . . . . . . . . . . . : 206722048
   DHCPv6 Client DUID. . . . . . . . : 00-01-00-01-2D-23-83-61-52-54-00-F5-C6-91
   DNS Servers . . . . . . . . . . . : 192.168.122.1
   NetBIOS over Tcpip. . . . . . . . : Enabled
                                       PS C:\>
```

Dump the XML from virsh (VM) to show the gateway IP and the DHCP server range. As you can see, the current interface has `192.168.122.220`.

```text
virsh # net-dumpxml default
<network connections='1'>
  <name>default</name>
  <uuid>f15a6c78-1aed-410a-bcf2-a725a9ef04df</uuid>
  <bridge name='virbr0' stp='on' delay='0'/>
  <mac address='52:54:00:b6:05:dd'/>
  <ip address='192.168.122.1' netmask='255.255.255.0'>
    <dhcp>
      <range start='192.168.122.2' end='192.168.122.240'/>
    </dhcp>
  </ip>
</network>
```

### Creating a Kind cluster

The control plane (and a few Linux workers) will live on the host, using Kind. The API server binds to the KVM/QEMU bridge address *192.168.122.1* on TCP port 6443. This way, the Windows VM can access the API server and join the cluster:

```yaml
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
networking:
  podSubnet: "192.168.0.0/19"
  disableDefaultCNI: true
  apiServerAddress: "192.168.122.1"
  apiServerPort: 6443
nodes:
  - role: control-plane
  - role: worker
  - role: worker
```

Run `kind create cluster --config kind.conf` and wait for the command to finish. The important parameter here is the Pod subnet, *192.168.0.0/19*, which is used to allocate the pods. Instead of [KindNET](@/blog/cni-plugins-and-kindnet/index.md), the default Kind CNI, we are going to use Calico.

Check the docker containers running Kubernetes on the Linux nodes:

```text
❯ docker ps
CONTAINER ID   IMAGE                  COMMAND                  CREATED          STATUS          PORTS                          NAMES
fe9c2bf3f9e5   kindest/node:v1.27.3   "/usr/local/bin/entr…"   49 minutes ago   Up 49 minutes                                  kind-worker2
5800a6a47917   kindest/node:v1.27.3   "/usr/local/bin/entr…"   49 minutes ago   Up 49 minutes   192.168.122.1:6443->6443/tcp   kind-control-plane
2ad0a5579ce3   kindest/node:v1.27.3   "/usr/local/bin/entr…"   49 minutes ago   Up 49 minutes                                  kind-worker
```

### Installing Calico with Operators

All nodes are still in the *NotReady* state, because the CNI is missing. Install the Calico CNI using the operator; it’s a pretty straightforward procedure. We use v3.27.0, where Windows hostProcess is not supported by default. Start by creating the Tigera Operator YAML and downloading the CR YAML:

```bash
$ kubectl create -f https://raw.githubusercontent.com/projectcalico/calico/v3.27.0/manifests/tigera-operator.yaml

$ wget https://raw.githubusercontent.com/projectcalico/calico/v3.27.0/manifests/custom-resources.yaml
```

Change the CR YAML with the default settings for the Kind cluster, disabling BGP and setting the CIDR to the same Pod subnet used in Kind. VXLAN encapsulation is being used, but BGP is available for Windows as well:

```yaml
apiVersion: operator.tigera.io/v1
kind: Installation
metadata:
  name: default
spec:
  serviceCIDRs: ["10.96.0.0/12"]
  calicoNetwork:
    bgp: Disabled
    windowsDataplane: "HNS"
    ipPools:
    - blockSize: 26
      cidr: 192.168.0.0/19
      encapsulation: VXLAN
      natOutgoing: Enabled
      nodeSelector: all()
---
apiVersion: operator.tigera.io/v1
kind: APIServer
metadata:
  name: default
spec: {}
---
kind: ConfigMap
apiVersion: v1
metadata:
  name: kubernetes-services-endpoint
  namespace: tigera-operator
data:
  KUBERNETES_SERVICE_HOST: "192.168.122.1"
  KUBERNETES_SERVICE_PORT: "6443"
```

Wait for the API server pod to be up, and make sure you set the StrictAffinity option in the IPAM configuration:

```bash
$ kubectl patch ipamconfigurations default --type merge --patch='{"spec": {"strictAffinity": true}}'
```

### Join the Windows node

The Kind cluster is running at this point, so it’s time to join the Windows VM to it. Start by installing containerd. This script installs the latest version, **1.7.11**. A restart is required if the Windows Containers feature was not installed before.

```powershell
PS C:\> Invoke-WebRequest https://raw.githubusercontent.com/kubernetes-sigs/sig-windows-tools/master/hostprocess/Install-Containerd.ps1 
  -OutFile c:\Install-Containerd.ps1

PS C:\> C:\Install-Containerd.ps1 -ContainerDVersion 1.7.11
    -skipHypervisorSupportCheck -CNIConfigPath "c:/etc/cni/net.d" 
    -CNIBinPath "c:/opt/cni/bin"
```

Next, prepare the node and install the kubeadm, kubelet and kubectl tooling. A new Windows service, *kubelet*, will exist:

```powershell
PS C:\> Invoke-WebRequest https://raw.githubusercontent.com/kubernetes-sigs/sig-windows-tools/master/hostprocess/PrepareNode.ps1 -OutFile c:\PrepareNode.ps1

PS C:\> c:\PrepareNode.ps1 -KubernetesVersion v1.27.3
```

Finally, install the kube-proxy DaemonSet:

```bash
curl -L  https://raw.githubusercontent.com/kubernetes-sigs/sig-windows-tools/master/hostprocess/calico/kube-proxy/kube-proxy.yml | sed "s/KUBE_PROXY_VERSION/v1.27.3/g" | kubectl apply -f -
```

The last step is to append `192.168.122.1 kind-control-plane` to `c:\Windows\System32\drivers\etc\hosts`:

```bash
kubeadm join kind-control-plane:6443 --token ejej6v... \
  --discovery-token-ca-cert-hash sha256:a97b5928dd546d13359a31a4dc6fe26a1a...
```

The Calico Windows agent must be running (check if an External HNS network exists with *Get-HNSNetwork* on the Windows host), and kube-proxy must be up as well:

```text
❯ kubectl get pods -A -w | grep windows
calico-system                    calico-node-windows-mhqt2                    2/2     Running   0               97m
kube-system                      kube-proxy-windows-f7975                     1/1     Running   1 (7m19s ago)   7m29s
```

## Running the Windows E2E

You can now run the test suite, compiling it from the Kubernetes source if necessary:

```bash
$ cd go/src/k8s.io/kubernetes
$ make WHAT="test/e2e/e2e.test"
$ ./_output/bin/e2e.test --ginkgo.trace --ginkgo.v --node-os-distro windows --kubeconfig ~/.kube/config --provider=local --ginkgo.focus="\[sig-windows\]"
```

{{ <site.figure src="images/e2e.png" alt="Terminal running the Windows E2E tests next to k9s" caption="The Windows E2E tests running, with the pods in k9s below" /> }}

Now, if you are looking for a full test suite to ensure your cluster is ready for operations, take a look at the [Windows Operational Readiness](https://github.com/kubernetes-sigs/windows-operational-readiness) subproject!

## Thoughts on automation

The initial idea is to turn the “immutable” node into a mutable one using the “agent” concept. This would allow end users to install, modify and update software at runtime or bootstrap time. All of these operations, such as bootstrapping (installing containerd, kubelet binaries and services, changing default settings), could be automated. In projects like Image-builder, these tasks are executed as custom roles through Packer provisioning, and there are several Go libraries available to wrap Ansible and reuse these tasks, as one possible solution.

There are other ways to achieve a similar outcome, though, such as executing PowerShell commands on the node from Go. This requires accessing the node via a pre-installed SSH server with PKI access for the administrator user. Once the node is baked, it joins the Kind cluster on the Linux host. At this point, Docker and KVM/QEMU are required.

Two important things need to be addressed to fully automate the cluster:

1. Replicating the procedure for native Windows Hyper-V VMs.
2. Automating the [Windows installation](https://learn.microsoft.com/en-us/windows-hardware/manufacture/desktop/automate-windows-setup) lifecycle across different hypervisors and OSs.

It is crucial to provide a smooth experience to the end users and Kubernetes developers who use these environments. This will enable them to focus on the problem they are trying to solve, rather than dealing with unexpected failures in the infrastructure setup. This can be considered one of the primary requirements of the project.

## Contribute

Interested in contributing? Find the team in the **#sig-windows** channel of the **Kubernetes Slack** workspace, show up and say hi!
