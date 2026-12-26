+++
title = "Multi AZ on Kubernetes and vSphere"
description = "Use vSphere tags and failure domains to spread a cluster’s nodes across availability zones."
date = 2023-03-22
aliases = ["/2023/0322/"]

[taxonomies]
tags = ["cluster-api", "kubernetes", "vsphere"]
series = ["Cluster API"]

[extra]
migrated_from = "https://knabben.github.io/old-site/2023/0322/"
+++
## Introduction

Multi-AZ is a well-known concept in public clouds: a technique used to provide high availability for services. On AWS, availability zones are distinct locations within a region that are engineered to be isolated from failures in other AZs. With vSphere and on-premises, the datacenter is normally in a single building, and the AZs can be defined by server racks instead, for example. In this blog post I will cover a few notes on how to use ClusterAPI vSphere to set up a Kubernetes cluster on a segmented infrastructure in vCenter.

## Initial concepts

To integrate with the underlying infrastructure, Kubernetes provides the Cloud Provider Interface (CPI), which decouples the infrastructure-related control loops from the Controller Manager. A few interfaces that can be implemented in the CPI are Node, Route, Service and custom control loops. The CPI can also apply zone and region labels to the nodes, which is enabled by tagging VMs on vSphere with the desired labels. You can check the spread through the [node labels](https://github.com/kubernetes/cloud-provider-vsphere/blob/master/docs/book/cloud_provider_interface.md#node-zonesregions-topology) `failure-domain.kubernetes.io/zone` and `failure-domain.kubernetes.io/region`.

According to the ClusterAPI vSphere failure domain proposal, vSphere DOES NOT support a native region/zone concept. To make use of the Kubernetes failure domain feature, which relies on nodes with region/zone labels, the vSphere CPI added support for region/zone deployment options, using tags to configure the topology. It gives users full flexibility to configure arbitrary region and [zone definitions](https://github.com/kubernetes-sigs/cluster-api-provider-vsphere/blob/main/docs/proposal/20201103-failure-domain.md).

### Practice

For this example we are going to spread the nodes across multiple compute clusters in the same Datacenter. This diagram was taken from the [CPI website](https://cloud-provider-vsphere.sigs.k8s.io/tutorials/deploying_cpi_with_multi_dc_vc_aka_zones.html).

{{ <site.figure src="images/clusterbased.png" alt="Datacenter with two compute clusters, each with its own datastore" caption="One region with a zone per compute cluster (from the CPI website)" light={true} /> }}

Create 2 categories called k8s-zone and k8s-region. Clusters must be tagged as zones and your DC as a region. In this example, the region `us-east-1` has 3 zones:

```bash
$ govc tags.attach -c k8s-region us-east-1 /dc0

$ govc tags.attach -c k8s-zone us-east-1a /dc0/host/cluster0
$ govc tags.attach -c k8s-zone us-east-1b /dc0/host/cluster1
$ govc tags.attach -c k8s-zone us-east-1c /dc0/host/cluster2
```

Create 3 clusters in the datacenter and add a resourcePool to each. Make sure DRS is enabled for the constraint update.

### Running with failure domain

Create the failure domain and deployment zone objects, as in the example, for all 3 zones:

```yaml
apiVersion: infrastructure.cluster.x-k8s.io/v1beta1
kind: VSphereFailureDomain
metadata:
 name: us-east-1a
spec:
 region:
   name: us-east-1
   type: Datacenter
   tagCategory: k8s-region
 zone:
   name: us-east-1a
   type: ComputeCluster
   tagCategory: k8s-zone
 topology:
   datacenter: dc0
   computeCluster: cluster0
   datastore: sharedVmfs-0
   networks:
   - VM Network
---
apiVersion: infrastructure.cluster.x-k8s.io/v1beta1
kind: VSphereDeploymentZone
metadata:
 name: us-east-1a
spec:
 server: 10.180.0.1
 failureDomain: us-east-1a
 placementConstraint:
   folder: folder0
   resourcePool: rp0
```

Make sure the machine deployments in your Cluster object have the correct `failureDomain` set.

```yaml
    workers:
      machineDeployments:
      - class: windows
        failureDomain: us-east-1a
        name: md-0
        replicas: 1
      - class: windows
        failureDomain: us-east-1b
        name: md-1
        replicas: 1
      - class: worker
        failureDomain: us-east-1c
        name: md-2
        replicas: 1
```

### Creating the cluster

You will get a balanced node spread across the vSphere clusters, for both worker and control plane nodes:

{{ <site.figure src="images/cluster.png" alt="vSphere inventory with nodes spread across clusters" caption="The nodes spread across the vSphere clusters" light={true} /> }}
