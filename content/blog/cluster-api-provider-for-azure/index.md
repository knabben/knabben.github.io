+++
title = "Cluster API Provider for Azure"
description = "The Azure resources behind a CAPZ cluster, and the Cluster API objects that create and scale them."
date = 2022-03-20
aliases = ["/2022/0320/"]

[taxonomies]
tags = ["cluster-api", "kubernetes", "azure"]
series = ["Cluster API"]

[extra]
migrated_from = "https://knabben.github.io/old-site/2022/0320/"
+++
## Introduction

According to the official [documentation](https://capz.sigs.k8s.io/), Cluster API brings declarative, Kubernetes-style APIs to cluster creation, configuration and management. The API itself is shared across multiple cloud providers, allowing for true Azure hybrid deployments of Kubernetes.

## Target Cluster Diagram

This cluster was generated using `make create-workload-cluster` from the CAPZ repository.

The diagram describes the [CRDs](https://cluster-api.sigs.k8s.io/developer/crd-relationships.html) and the objects created for this workload cluster inside Azure.

{{ <site.figure src="images/capz.png" alt="Diagram of the Cluster API and Azure objects and the references between them" caption="How the Cluster API and Azure objects of the target cluster relate" light={true} /> }}

It’s possible to list the objects inside the management cluster.

{{ <site.figure src="images/screen1.png" alt="kubectl listing machine deployments, machine sets and machines" caption="The machine objects in the management cluster" /> }}

List the resources from both the Cluster API and Azure provider groups.

{{ <site.figure src="images/screen2.png" alt="kubectl listing the API resources of both groups" caption="Resources in the Cluster API and Azure infrastructure groups" /> }}

## Separation of concerns

Through its controllers, CAPZ manages the assets created inside Azure. First, a Resource Group is created with your cluster name on it.

{{ <site.figure src="images/resource1.png" alt="Azure portal listing the resources in the resource group" caption="The resource group created for the cluster" light={true} /> }}

### Networking

Looking at the vNET and the subnets created in it:

{{ <site.figure src="images/resource2.png" alt="Azure portal showing the virtual network topology" caption="Topology of the virtual network and its two subnets" light={true} /> }}

As described in the [CAPZ docs](https://capz.sigs.k8s.io/topics/custom-vnet.html#pre-existing-vnet-and-subnets), when providing a vnet, you also need to provide the two subnets that should be used for control planes and nodes.

By default, the control plane (apiserver) is accessible externally through a public IP load balancer. It takes a few tweaks to make it private!

{{ <site.figure src="images/azurecluster.png" alt="YAML with the subnets and security rules of the AzureCluster" caption="The network section of the AzureCluster object" /> }}

On the target cluster, check the node IPs: they MUST match the ones in the vnet subnets. The nodes are NotReady because the cluster has no CNI installed by default!

```text
❯ kubectl get nodes -o wide
NAME                          STATUS     ROLES                  AGE   VERSION   INTERNAL-IP   EXTERNAL-IP   OS-IMAGE             KERNEL-VERSION      CONTAINER-RUNTIME
azhack1-control-plane-tm5hq   NotReady   control-plane,master   31h   v1.23.4   10.0.0.4      <none>        Ubuntu 20.04.3 LTS   5.11.0-1028-azure   containerd://1.6.0
azhack1-md-0-tm2fh            NotReady   <none>                 31h   v1.23.4   10.1.0.4      <none>        Ubuntu 20.04.3 LTS   5.11.0-1028-azure   containerd://1.6.0
```

### Scaling the VMs

MachineDeployments work the same way as Deployment objects when you use `scale`. New VMs are (de)allocated as you scale.

```text
❯ kubectl scale machinedeployment azhack1-md-0 --replicas=3
machinedeployment.cluster.x-k8s.io/azhack1-md-0 scaled

❯ kubectl get machines
NAME                            CLUSTER   NODENAME                      PROVIDERID                                                                                                                                                   PHASE     AGE   VERSION
azhack1-control-plane-xgtpl     azhack1   azhack1-control-plane-tm5hq   azure:///subscriptions/a34749a5-7a5d-470a-88c1-c1154b402a8a/resourceGroups/azhack1/providers/Microsoft.Compute/virtualMachines/azhack1-control-plane-tm5hq   Running   31h   v1.23.4
azhack1-md-0-77cb8bfbbc-bczmw   azhack1                                                                                                                                                                                              pending   12s   v1.23.4
azhack1-md-0-77cb8bfbbc-lhgkt   azhack1   azhack1-md-0-tm2fh            azure:///subscriptions/a34749a5-7a5d-470a-88c1-c1154b402a8a/resourceGroups/azhack1/providers/Microsoft.Compute/virtualMachines/azhack1-md-0-tm2fh            Running   31h   v1.23.4
azhack1-md-0-77cb8bfbbc-zmrc5   azhack1                                                                                                                                                                                              pending   12s   v1.23.4
```
