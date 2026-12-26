+++
title = "Kubelet Debugging Session"
description = "Setting up a Kubernetes development environment to debug the kubelet with Delve, GoLand and a VirtualBox VM."
date = 2020-05-10
aliases = ["/2020/1005/"]

[taxonomies]
tags = ["kubernetes", "kubelet", "debugging"]

[extra]
migrated_from = "https://knabben.github.io/old-site/2020/1005/"
+++
## Introduction

This post reflects some work on setting up a development environment for Kubernetes. We need GoLand, VirtualBox, Delve and macOS. If you're using Linux, the VM part is probably not necessary.

## Installing the tools

### VirtualBox

Since we are on macOS, and kubelet nodes only work on Linux and Windows, we need to set up a VM. This step uses a Debian Buster image, and VirtualBox 6.1.6 with Guest Additions.

### Vagrantfile

Starting with the Vagrantfile, we are going to use both forwarded ports and synced folders.

```ruby
 Vagrant.configure("2") do |config|
   config.vm.box = "debian/buster64"
   config.vm.network "forwarded_port", guest: 2456, host: 2456
   config.vm.synced_folder "/Users/<user>/go/src", "/home/vagrant/go/src/"
 end
```

Port 2456 will be used by Delve and made available outside the VM. First, we need to upgrade linux-headers to get the guest additions running on this image.

```bash
 apt-get upgrade
 sudo apt upgrade linux-headers-amd64
 sudo apt-get install -y linux-headers-$(uname -r) curl
```

### Golang

Gimme is a good option to switch between Go versions. Here we use 1.13.10:

```bash
curl -sL -o ~/bin/gimme https://raw.githubusercontent.com/travis-ci/gimme/master/gimme; chmod +x ~/bin/gimme
export PATH=${PATH}:/home/vagrant/bin
eval "$(GIMME_GO_VERSION=1.13.10 gimme)"
```

### Kubernetes source code

```bash
mkdir -p $GOPATH/src/k8s.io
cd $GOPATH/src/k8s.io
git clone https://github.com/kubernetes/kubernetes
cd kubernetes
```

Starting with the kubelet, we should be able to build it:

```text
vagrant@buster:~/go/src/k8s.io/kubernetes$ make clean; make WHAT=cmd/kubelet
+++ [0511 22:15:55] Building go targets for linux/amd64:
    cmd/kubelet
```

### Testing with coverage

So far so good. It's even possible to generate an HTML coverage report:

```text
vagrant@buster:~/go/src/k8s.io/kubernetes$ make test WHAT=./pkg/kubelet KUBE_COVER=y
+++ [0512 00:28:11] Saving coverage output in '/tmp/k8s_coverage/20200512-002811'
ok  	k8s.io/kubernetes/pkg/kubelet	9.967s	coverage: 52.8% of statements
vagrant@buster:~/go/src/k8s.io/kubernetes$ sudo mv /tmp/k8s_coverage/20200512-002811/combined-coverage.html ~/go/src/
```

{{ <site.figure src="images/coverage.png" alt="HTML coverage report" caption="The HTML coverage report" /> }}

## Installing Kubernetes

### Kubeadm

Follow the Kubeadm guide for a Debian installation (you need Docker installed):

```bash
sudo apt-get update && sudo apt-get install -y apt-transport-https curl
curl -s https://packages.cloud.google.com/apt/doc/apt-key.gpg | sudo apt-key add -
cat <<EOF | sudo tee /etc/apt/sources.list.d/kubernetes.list
deb https://apt.kubernetes.io/ kubernetes-xenial main
EOF
sudo apt-get update
sudo apt-get install -y kubelet kubeadm kubectl
sudo apt-mark hold kubelet kubeadm kubectl
```

Run kubeadm init, untaint the node and install the CNI:

```bash
kubeadm init --apiserver-advertise-address=10.0.2.15
mkdir -p $HOME/.kube
sudo cp -i /etc/kubernetes/admin.conf $HOME/.kube/config
sudo chown $(id -u):$(id -g) $HOME/.kube/config
vagrant@buster:~/go/src/k8s.io/kubernetes$ kubectl get pods
No resources found in default namespace.
```

https://kubernetes.io/docs/setup/production-environment/tools/kubeadm/install-kubeadm/

### Kind

As a second option, it's possible to use Kind instead of running directly from Kubeadm, and let the kubelet join an existing cluster. After creating a cluster, you can fetch all the data to access it externally:

```text
$ kind create cluster
Creating cluster "kind" ...
 ✓ Ensuring node image (kindest/node:v1.18.2) 🖼
 ✓ Preparing nodes 📦
...

$ docker exec -it kind-control-plane sh
root@kind-control-plane:/# kubeadm token create
97ihyk.ytx08cps3hbn1c6e

$ openssl x509 -pubkey -in /etc/kubernetes/pki/ca.crt | openssl rsa -pubin -outform 2>/dev/null |openssl dgst -sha256 -hex | cut -d" " -f2
e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855

$ kubectl -n kube-system get cm kubeadm-config -o json | jq ".data.ClusterStatus"
"apiEndpoints:\n  kind-control-plane:\n    advertiseAddress: 172.18.0.2\n    bindPort: 6443\napiVersion: kubeadm.k8s.io/v1beta2\nkind: ClusterStatus\n"

$ echo "172.18.0.2     kind-control-plane" >> /etc/hosts
```

Instead of running kubeadm init, use join like this:

```text
root@buster:/home/vagrant# kubeadm join --token 97ihyk.ytx08cps3hbn1c6e kind-control-plane:6443 --discovery-token-ca-cert-hash sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
W0512 18:00:22.629925   11660 join.go:346] [preflight] WARNING: JoinControlPane.controlPlane settings will be ignored when control-plane flag is not set.
...
[kubelet-start] Downloading configuration for the kubelet from the "kubelet-config-1.18" ConfigMap in the kube-syst
```

Check that the external node has connectivity with your cluster:

```text
root@buster:/home/vagrant# kubeadm join --token 97ihyk.ytx08cps3hbn1c6e kind-control-plane:6443 --discovery-token-ca-cert-hash sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
root@buster:/home/vagrant# kubectl get nodes
NAME                 STATUS   ROLES    AGE   VERSION
buster               Ready    <none>   80s   v1.18.2
kind-control-plane   Ready    master   20m   v1.18.2
```

## Goland environment

### Stopping Kubelet

The kubelet should be running via systemd; you can follow it with journalctl -flu kubelet. Copy the flags used to set it up, as we are going to use them later.

```bash
/usr/bin/kubelet --bootstrap-kubeconfig=/etc/kubernetes/bootstrap-kubelet.conf \
--kubeconfig=/etc/kubernetes/kubelet.conf --config=/var/lib/kubelet/config.yaml \
--cgroup-driver=cgroupfs --network-plugin=cni --pod-infra-container-image=k8s.gcr.io/pause:3.2
```

Stop it with **systemctl stop kubelet**.

### Running compiled Kubelet with Delve

Get Delve and rerun the kubelet, recompiling it with debug enabled:

```bash
vagrant@buster:~/go/src/k8s.io/kubernetes$ go get github.com/go-delve/delve/cmd/dlv
vagrant@buster:~/go/src/k8s.io/kubernetes$ dlv debug ./cmd/kubelet --headless --listen=:2456 --api-version=2
```

Finally, you should be able to connect to the listening port.

### Opening on Goland

Configure GoLand to debug the host:

{{ <site.figure src="images/config.png" alt="GoLand remote debug configuration" caption="The remote debug configuration in GoLand" /> }}

You can now debug the code normally; just use the project from the mounted folder with the actual source code.

{{ <site.figure src="images/debug.png" alt="GoLand stopped at a breakpoint in the kubelet" caption="Debugging the kubelet from GoLand" /> }}

## References

[@maulion](https://twitter.com/mauilion/) on TGIK 109
