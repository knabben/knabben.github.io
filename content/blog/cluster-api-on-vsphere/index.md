+++
title = "How Cluster API builds Kubernetes clusters on an infra provider"
description = "What happens inside the infra provider when you create a cluster."
date = 2024-06-03

[taxonomies]
tags = ["kubernetes", "cluster-api", "vsphere", "image-builder", "tilt"]
series = ["Kubernetes Under the Hood"]
+++

The vSphere cloud provider tells Kubernetes about the nodes it runs on, but something still has to create, upgrade and delete those nodes. Cluster API does that with a declarative, Kubernetes-style API. In this post, I go through the project's architecture and providers, build a node template with image-builder, create a workload cluster with clusterctl, dig into the contracts the vSphere provider (CAPV) implements, set up a development loop with Tilt and Delve, and finish with ClusterResourceSet and ClusterClass.

## The Cluster API project

Cluster API is a subproject of the SIG Cluster Lifecycle. As stated in the charter, its goal is to simplify the creation, configuration, upgrade, downgrade, and teardown of Kubernetes clusters and their components. The operator can achieve the functionalities above by using the developed tools, relying on the portable APIs, and taking advantage of the cluster administration user experience. In layperson's terms, the subproject focuses solely on providing a declarative Kubernetes-based API with tools, controllers, and patterns to manage multiple clusters' lifecycles in the underlying infrastructure easily. The project within its providers can reconcile components like Virtual Machines, Virtual Networks, Load Balances, etc., in the abstraction API, managing them as part of Kubernetes objects and fully automating many of the pieces and components required to build the cluster in the cloud.

The project aims to simplify setting up multiple Kubernetes clusters in the cloud by standardizing the installation and addressing configuration concerns. Due to the complexity and many options available for Kubernetes components today, the project goals include the capacity to work in both on-premises and public clouds, reuse and integrate the Kubernetes cloud ecosystem instead of duplicating functionalities across these projects, and, most importantly, use the Kubernetes API to manage clusters in the infrastructure declaratively. The project’s motto in the documentation highlighted in the manifesto explains the term “Kubernetes all the way down” as the target state of the cluster defined using Kubernetes declarative APIs and the implementation of controllers to ensure the desired and current state remains consistent in the lifecycle of these clusters.

Cluster API relies on another project, Kubeadm, which uses best practices and sane default configuration to bootstrap a Kubernetes cluster from zero. Kubeadm is a tool that other systems can use to initialize a control plane cluster (installing all the control plane components) on a node and join workloads into this control plane. It is the default bootstrapping tool for CAPI and other projects like *Minikube* and *kind*.

### Architecture and concepts

The Cluster API project comprises two main types of clusters. The first category is the *Management Cluster*, responsible for managing the lifecycle of the second category, *Workload Clusters*. The management cluster contains all the providers' controllers and Custom Resources required to create the new clusters. *Workload Clusters* run on a previously defined cloud provider, specified at the time of cluster creation and managed by one *Management Cluster* only. Developers and other teams must use workload clusters directly when a Kubernetes cluster is required. It's important to note that both clusters have control plane nodes and workload nodes defined as flexible custom resources in the cluster API context.

{% <devlab.diagram id="capi-providers" label="Cluster API providers" description="A management cluster runs the core, infrastructure, bootstrap and control plane providers that create workload clusters on vSphere, Azure or AWS"> %}
flowchart LR
  subgraph mgmt[Management cluster]
    core[Cluster API core provider]
    infra[Infrastructure provider]
    boot[Bootstrap provider]
    cpp[Control plane provider]
  end
  subgraph wl[Workload clusters]
    vs[vSphere]
    az[Azure]
    aws[AWS]
  end
  infra -->|1 : n| vs
  infra --> az
  infra --> aws
{% </devlab.diagram> %}

Initially, ClusterAPI providers were meant to be Infrastructure providers; nowadays, providers refer to any controller that can provide functionalities to the management cluster. The diagram above presents an overview of component integrations and architecture; in the sequence, each one of these providers is discussed and detailed.

The **Cluster API** **Provider (cluster-api)** or **Core Provider** implements the core controllers. The CAPI controller manages the core Cluster, ClusterClass, ClusterResourceSet, Machine, MachineDeployment, and MachineSet resources. On a brief overview of the objects: the *Cluster* object represents the workload and management cluster states; it has essential definitions of the underlying topology (variables, used ClusterClass, workers used, etc.) and infrastructure objects relationships. ClusterClass is the template used to create these managed topologies, which are reused later by the Cluster object. It defines patches and changes executed in the core objects when a new cluster bootstraps. This controller manages the Machines definitions like Kubeadm configuration and infrastructure relationship with the provider machine. MachineSet owns machine objects and keeps a stable size count based on the initial state defined. MachineSets are similar to the ReplicaSet context. We will provide additional information about the main objects at a later time.

**Bootstrap Provider (bootstrap-kubeadm)** is the controller responsible for converting a regular server (Windows and Linux) into a Kubernetes node. Typically, this involves providing all the metadata and starting the initial node configuration only once by cloud-init. On vSphere, the Cluster API bootstrap provider Kubeadm (CABPK) converts the node to a control plane or workload node. This controller manages the KubeadmConfig and the KubeadmConfigTemplate objects.

The **Control Plane Provider (control-plane-kubeadm)** is responsible for creating and initializing the Control Plane nodes and managing the KubeadmControlPlane and KubeadmControlPlaneTemplate objects. Since these nodes run critical components to run the cluster, running workloads on control planes must be avoided, as they should not race for resources from the regular workloads. The control plane provider also manages the control plane machine upgrades, the control plane *Machine* objects, and the admin Kubeconfig for the cluster operator's usage.

**Infrastructure providers (infrastructure-vsphere)** interact directly with cloud infrastructure (AWS, Google, VMware, Azure) to provide the computational resources required to run a Kubernetes cluster on this particular cloud. Cluster API defines the Cluster, Machine, and Bootrasp Infrastructure Provider Specification. The infrastructure provider is responsible for following these integration guidelines and supplying any prerequisites necessary to run the machines orthogonally to the other CAPI providers. For the infrastructure provider implementation, the CAPV section later in this post covers the vSphere provider.

The *vSphereCluster* object represents the cluster's infrastructure and is owned by the Cluster API Provider vSphere. In terms of Kubernetes objects, it is owned by the ClusterAPI Cluster. A CAPI Cluster object utilizes a ClusterClass. We will cover customization and its relationship in the experimental features section at the end of this post. Additionally, a Cluster is related to the KubedmControlPlane object, which is created from a template, and multiple machine deployments are used to generate the workload nodes. The Machine object represents this object with KubeadmConfig retaining the node configuration, and the *vSphereMachine* saves the state from the vSphere infrastructure.

{% <devlab.diagram id="capi-objects" label="Cluster API objects" description="How Cluster, MachineDeployment, MachineSet, Machine and the vSphere and kubeadm objects relate"> %}
classDiagram
  direction TB
  Cluster "1" --> "1" VSphereCluster
  Cluster "n" --> "1" ClusterClass
  Cluster "1" --> "0..n" MachineDeployment
  Cluster "1" --> "0..1" KubeadmControlPlane
  MachineDeployment "1" --> "0..1" MachineSet
  MachineSet "1" --> "1..*" Machine
  KubeadmControlPlane "1" --> "1" Machine
  Machine "1" --> "0..1" KubeadmConfig
  Machine "1" --> "1" VSphereMachine
{% </devlab.diagram> %}

### Kubernetes node template

The *kubernetes-sigs/image-builder* project is the official ClusterAPI toolkit for building Kubernetes nodes for different providers. Each cloud provider has its image format, and Hashicorp Packer is used to enable this ability. VSphere uses the Open Virtual Appliance (OVA) open standard, which contains multiple files packaged together (.vmdk - the virtual machine disk, .ovf - XML packaging metadata, .nvram - stores the state of the VM’s BIOS/EFI), defining this pre-configured and ready VM template. These files can be used (or exported) to other vSphere environments. The OVF metadata contains a particular XML element under the ProductSection named Property, which is translated later to a vApp Property field and used by CAPI to find this template.

The tool has been forked and extended from a Heptio project called Wardroom. It hooks up two external software to build golden images. *HashiCorp Packer* allows users to create idempotent multi-cloud VM images using a single configuration source; in image builder, each provider has its own configured steps. *Ansible* is a configuration management software from *RedHat* that permits the operator to execute third-party software installations and customize configurations in the deployed operating system. The image builder project uses Goss to validate and test all the tasks before exporting the VM to the final provider.

The code structure of the Makefile located on images/capi/Makefile shows that the project is heavily dependent on Python. Although a *Dockerfile* is available, running the environment via an OCI Container is preferred. The project is highly customizable, but dealing with different options and JSON layers is a complex trade-off. A few files are common to all versions, and under the packer/config folder, it’s possible to find default configuration files for Kubernetes, containerd, CNI plugins, etc. These options can be overwritten on Packer by specific flags on *PACKER\_FLAGS* or entire files with *PACKER\_VAR\_FILES*.

Here are a few customization examples:

- If there’s a need to set an HTTP Proxy to Ansible to download files from the Internet or access any external resource, the options “http\_proxy” and “https\_proxy” can be used to set the proxy server as a value.
- Running an Ansible custom role is possible in the pre-and post-steps of *firstboot* and *node* roles using “*firstboot\_custom\_roles\_\[pre|post\]*” and “*node\_custom\_roles\_\[pre|post\].”*
- When adding additional Debian/Ubuntu packages, use the “extra\_debs” field separated by a space.

In this example, we build a Photon 5 VM template for the Kubernetes nodes. The image-builder Makefile target is *make build-node-ova-vsphere-photon-5.* Start creating the configuration file to access the hypervisor, write a file called *vsphere.json* with vSphere credentials, and add the infrastructure data required to construct the OVA file. A JSON schema example:

```json
{
    "vcenter_server": "vCenter FQDN",
    "username": "vCenter username",
    "password": "vCenter password",
    "datastore": "Datastore to store the template",
    "folder": "Folder to store the template",
    "cluster": "ESXi Cluster used on template creation",
    "network": "Network attached to the template VM",
    "insecure_connection": "false",
    "template": "Template path"
}
```

They are building the node on a “jumper” box with a Docker daemon; it needs an accessible vSphere Hypervisor \>= 6.5 as well. Packer runs an HTTP server inside Docker to transfer data between the Guest VM before enabling SSH. For this reason, use the option—*network=host* on Docker to prevent the HTTP server from using the container IP. To build the container and the node, clone the repository and run this Docker command:

```bash
$ export REGISTRY=registry.k8s.io/scl-image-builder/
$ export IMAGE=cluster-node-image-builder-amd64:v0.1.29
$ docker run -it \
 -v $(pwd)/vsphere.json:/home/imagebuilder/vsphere.json  \
 -v $(pwd)/output:/home/imagebuilder/output      \
 --network host          \
 -e PACKER_VAR_FILES="vsphere.json"      \
 ${REGISTRY}${IMAGE} build-node-ova-vsphere-photon-5
```

Packer has the concept of provisioners, built-in and third-party software that installs and configures the machine image. Image builder uses Ansible as a provider and runs by default seven roles. Each of these roles is responsible for one part of the installation: the setup role on Photon performs all the repository updates and cleanup, installing any extra RPMs from the configuration, and resetting iptables rules. The providers' role initializes cloud-init for the Kubeadm Provider integration and initializes chrony (NTP) and DHCP client. *Containerd* and *Kubernetes roles* install the packages and binaries in the node. Lastly, the *sysprep role* cleans up any leftovers and fixes final Os details like removing SSH host keys and authorized users from the installation, rotating *journalctl* to archive the logs, etc.

The last significant step is to use the OVA exported in *output/photon-5-kube-v1.28.9/photon-5-kube-v1.28.9.ova,* and delete the VM used to create this file from the vCenter datastore as a last step as mentioned required vApp

You can use a custom Photon ISO file and a specific version of the VMware Tools with the fields “os\_iso\_path” and “*vmtools\_iso\_path,*” respectively, pointing to the ISO in the datastore. To proceed with uploading the local file to vCenter make sure you have *govc* installed, import the OVA, and convert it to a template; this method is preferred instead of using the existent template because it contains the required vApp Properties mentioned before:

```bash
$ govc import.ova photon-5-kube-v1.28.9.ova
$ govc vm.markastemplate photon-5-kube-v1.28.9
```

The Cluster API bootstrap provider Kubeadm (CABPK) generates the cloud-init script for the Kubernetes node; the controller is responsible for converting the KubeadmConfig bootstrap object into this cloud-init script, which is consumed by the Machine object when using Kubeadm as the bootstrap tooling. Kubeadm executes the *init* subcommand for the control plane and the *join* subcommand for workload nodes. The configuration for these steps is available in the KubeadmConfig object *InitConfiguration* and *JoinConfiguration* fields, respectively. CAPBK saves the rendered cloud-init as a secret, and the vSphere Provider picks the value later to be used in the new node created, storing it as a user-data for the machine that is saved locally in the */var/lib/cloud/instance/user-data.txt* file.

### ClusterAPI Operations


{% <devlab.diagram id="capi-bootstrap" label="From zero to a workload cluster" description="The operator creates a kind management cluster, builds the node template with image-builder, then creates the workload cluster on vSphere"> %}
sequenceDiagram
  participant Op as Operator
  participant Kind as kind
  participant Mgmt as Management cluster
  participant IB as image-builder
  participant VS as vSphere
  participant WL as Workload cluster
  par Management cluster
    Op->>Kind: kind create cluster
    Kind-->>Op: kubeconfig
    Op->>Mgmt: clusterctl init --infrastructure vsphere
  and Node image
    Op->>IB: build-node-ova-vsphere-photon-5
    IB->>VS: build and store the OVA template
  end
  Op->>Mgmt: clusterctl generate cluster, then kubectl apply
  Mgmt->>VS: clone VMs from the template
  VS-->>WL: nodes join with kubeadm
{% </devlab.diagram> %}

To start a management cluster, you can use the jumper box (if it's kept persistent). Docker is already installed so the management cluster can be installed on a local cluster created on Kind \>= v0.23.0 for development and tests. The Cluster objects can also be moved to another running cluster in the cloud or installed from zero on an existing cluster; this is the procedure most advised for production cases. It is also required in the box kubectl e clusterctl as the primary method of interaction with Cluster API providers. This command line assists in all tasks related to the cluster from an operator standpoint. The second way to install CAPI is via the Cluster API Operator. Custom Resources replaces the CLI, and the operator reconciliation creates the new provider controllers based on the input CRs. The clusterctl CLI is the method used in this post.

```bash
$ curl -L -o clusterctl \
https://github.com/kubernetes-sigs/cluster-api/releases/download/v1.7.2/clusterctl-linux-amd64
$ sudo install clusterctl /usr/local/bin
$ kind create cluster
```

We use clusterctl to install cluster providers and controllers. The first step is to enable any required feature flag to access experimental features, which is explained in more detail in a later section. The "init" command starts the management cluster, while the "generate cluster" command creates the cluster specification to set up a new workload cluster after defining the provider environment variables. For the management cluster, only the username and the password are required.

```bash
$ export CLUSTER_TOPOLOGY=true
$ export EXP_RUNTIME_SDK=true
$ export VSPHERE_USERNAME="username@vsphere.local"
$ export VSPHERE_PASSWORD="<vcenter-password>"
```

The init’s CLI subcommand downloads the providers and cert-manager specification from the ClusterAPI repository to create this *management cluster*. CAPI can define a specific infrastructure provider using the *–infrastructure* flag to download the vSphere provider controller specification:

```bash
$ clusterctl init --infrastructure vsphere
Fetching providers
Installing cert-manager Version="v1.14.5"
Waiting for cert-manager to be available...
Installing Provider="cluster-api" Version="v1.7.2"
Installing Provider="bootstrap-kubeadm" Version="v1.7.2"
Installing Provider="control-plane-kubeadm" Version="v1.7.2"
Installing Provider="infrastructure-vsphere" Version="v1.10.0"
```

Before initializing a Workload cluster in the Cluster API vSphere Provider section, let’s analyze some important features available to these clusters when using Cluster API.

New certificates are generated as part of the cluster management; rotating CA certificates on Kubernetes is not a trivial procedure, but other certificates can be rotated fairly easily. This procedure can be made manually using *kubeadm certs renew all* directly in the node or automatically via Cluster API within a specified number of days before the expiration. To enable this option in the *KubeadmConfig* set the field *spec.rolloutBefore.certificatesExpiryDays = \<days\>.* The clients' certificates created by Kubeadm expire in one year; this is not a changeable value. They reside in the /etc/kubernetes/pki folder in the control plane.

When working with MachineDeployments, it's crucial to consider the health of the machines. A *MachineHealthCheck (MHC)* is vital in providing machines with health monitoring and automated recovery. This feature is enabled by default for management and workload clusters, but the object is only created in the management cluster. Upon creation, users can define and set timeouts for specific node conditions. The *nodeStartupTimeout* determines how long an MHC waits for the node to join the cluster before setting the machine as unhealthy. The default value is 10 minutes, *maxUnhealthy* prevents more remediations if this threshold (in percentage) is reached. *unhealthyConditions* define a list of conditions for the machine if any matches the node is unhealthy. It's possible to set a *remediationStrategy* for the *KubeadmControlPlane*. This can help prevent unnecessary load on the infrastructure provider, allowing stabilization for these critical nodes. The operator can configure settings such as maximum retry or the retry period to ensure better management of the KubeadmControlPlane. If any object (cluster of machine) is paused with the *cluster.x-k8s.io/paused* annotation, the MHC won’t affect it.

The last feature detailed in this section is the capability to scale the cluster based on resource demand. The cluster can react to changes in demand, increasing its elasticity. Manual operations can be executed for horizontal and vertical scaling. On horizontal scaling, your resources fluctuate with the load based on the changed resource. The scale can be executed for applications with the *kubectl* scale subcommand applied to a Deployment object. This operation is also available for *MachineDeployments* on node objects, allowing the same subcommand to increase or decrease the node replicas on a specific manual pool of machines. If a machine is deleted, the controller ensures the infrastructure's defined number of node replicas. A similar procedure can be applied for vertical scaling and resources consumed in the same node; the application can modify resource limits in the specification with a redeploy. Since Kubernetes v1.27, a new feature flag, *InplacePodVerticalScaling* (still alpha at the time of writing), exists to allow on-the-fly resource requests and limits for running workloads in specific Quality of Service classes without interruption. The *vSphereMachineTemplate* object in the management cluster can be modified to reflect resource changes like CPU, memory, and disk in the virtual machine.

Knowing the existence of manual capability helps the operator make one-off modifications and fixes. On the other hand, automatic scaling is a more exciting approach as it eliminates the need for intervention and ensures better reliability without human error. Kubernetes, by default, provides a few mechanisms for workloads like the HorizontalPodAutoscaler (HPA). This object can be created with *kubectl autoscale*, adjusting the number of replicas from a deployment or replicaset based on a target average CPU utilization.

Another interesting subproject is the SIG Autoscaling's *Cluster Autoscaler* (CA). When the pod replicas increase and consume all the node's resources, the cluster's nodes must be scaled out. The Cluster Autoscaler integrates with Cluster API, which manages the provisioning and de-provisioning of the cluster's nodes. There are two conditions for the CA to adjust the cluster size: pods failing to be scheduled due to insufficient resources or nodes in the cluster that have been underutilized for an extended period and pods that can be planned in other nodes. To enable the Cluster Autoscaler, the operator needs to run the *cluster-autoscaler –cloud-provider=clusterapi* binary, which can run on a Deployment, and use the in-cluster configuration. To enable the automatic scaling, a *MachineDeployment* or *MachineSet* can have two annotations:

- *cluster.x-k8s.io/cluster-api-autoscaler-node-group-min-size*: specifying the minimum number of nodes on this particular node group.
- *cluster.x-k8s.io/cluster-api-autoscaler-node-group-max-size*: specifying the maximum number of nodes.

MachinePools are supported and will be covered later in the experimental features section with a complete example. The Vertical Pod Autoscaler is another subproject from SIG Autoscaling that enables automatic CPU and memory resource adjustments for Pods running in the cluster; it works by rescheduling the pod with the modified values so far in an adequately allocated node, the Inplace Pod Vertical Scaling feature can provide exciting capabilities as it matures in the long term for projects like that.

## ClusterAPI vSphere Provider (CAPV)

VMware provides a controller that implements the contracts defined in the CAPI projects, giving full integration with vSphere from a Cluster API perspective and bringing a declarative Kubernetes-like API for the cluster lifecycle management on this provider. From the existing functionalities of the Cluster API vSphere provider (CAPV), we can enumerate the management and bootstrap of VMs on vSphere, the compatibility to build nodes using predefined and customizable nodes exported as OVA templates, deploying and managing of entire Kubernetes control planes using cloud-init and Kubeadm for bootstrapping.

This section will break down the controller and present some internal details about the implementation, giving the reader a better insight into CAPV reconciliation flows and Cluster API integration. Start by creating a new workload cluster on vSphere. The cluster template is downloaded from the repository. The following section will explore ways to customize Cluster and ClusterClass objects. It is possible to pass a custom ClusterClass YAML definition during cluster creation instead of using the default template from CAPV. Start defining the required variable environments to be used in the specification template field:

```bash
# The vCenter server IP or FQDN
export VSPHERE_SERVER="10.0.0.1"
# The vSphere datacenter to deploy the management cluster on
export VSPHERE_DATACENTER="dc0"
# The vSphere datastore to deploy the management cluster on
export VSPHERE_DATASTORE="vmfs-0"
# The VM network to deploy the management cluster on
export VSPHERE_NETWORK="VM Network"
# The vSphere resource pool for your VMs
export VSPHERE_RESOURCE_POOL="rp0"
# The VM folder for your VMs.
export VSPHERE_FOLDER="folder0"
# The VM template to use for your VMs already created
export VSPHERE_TEMPLATE="photon-5-kube-v1.28.9"
# The public SSH-authorized key on all machines
export VSPHERE_SSH_AUTHORIZED_KEY=`cat ~/.ssh/id_rsa.pub -p `
# The certificate thumbprint for the vCenter server
export VSPHERE_TLS_THUMBPRINT="C3:C2:CF:C6:04..."
# The IP address reserved and used for the control plane endpoint
export CONTROL_PLANE_ENDPOINT_IP="10.0.0.20"
# Set the CPI K8s Version to be installed via CAPI
export CPI_IMAGE_K8S_VERSION=v1.28.0
# Set the CAPV default ClusterClass name
export CLUSTER_CLASS_NAME=template
$  clusterctl generate cluster wl-beer  \
   --kubernetes-version v1.28.9   \
   --control-plane-machine-count=3  \
   --worker-machine-count=3   \
 --flavor=topology    \
  > wl-beer.yaml
# Create the cluster object and get the kubeconfig
$ kubectl apply -f wl-beer.yaml
$ clusterctl get kubeconfig wl-beer > ~/.kube/beer-kubeconfig
```

The TLS thumbprint can be extracted with the *govc about.cert* subcommand. The CSI and CPI components are being installed in the workload cluster using another feature called ClusterResourceSet, which will be covered later. The next crucial step to set the workload clusters’ nodes in a ready state is deploying the CNI, along with other network components.

### Cluster API Contracts

The Cluster API project provides contracts requiring providers to implement specific patterns, fields, and procedures at a minimum for each one of the core objects on the infrastructure side, listing the installed resources in the *infrastructure.cluster.x-k8s.io* group and *v1beta1* version from CAPV it is possible to observe the following objects types:

- *VSphereClusterIdentity* defines the account to be used for reconciling clusters. A secret object holds the vSphere credentials, and a reference for the ClusterIdentity or the secret is directly in the VSphereCluster. The *identityRef* field is supported.
- VSphereCluster is the concrete cluster infrastructure that supplies everything required to run the machines (networking, storage, etc.).
- The *VSphereClusterTemplate* is the cluster template used only for *ClusterClass* as an infrastructure specification reference.
- ***\*VSphereMachine\* represents the vSphere infrastructure VM instance.***
- VSphereVM is the lower-level object representation of the VM in the vCenter, created to decouple the Kubernetes relationship.
- **\*VSphereDeploymentZone\* and \*VSphereFailureDomain\* are used for Multi-Availability Zones topologies.**

The CLI *clusterctl* should obey defined contracts to work appropriately with the CAPV provider. The provider repository must contain the *metadata* YAML, which holds the mapping between CAPV and CAPI versions, the *Infrastructure Components* YAML with RBACs, CAPV Deployments, and the Custom Resource Definition for the provider. Optionally, the provider can offer workload cluster templates and ClusterClass template definitions used in the *clusterctl generate cluster* subcommand, and CAPV delivers them by default. The vSphere Provider maintains a tool called *flavorgen* (it can be evocated with *make generate-flavors* from the code repository) that generates all these templates for encoded Golang definitions in the binary. Providers also must comply with the *clusterctl move* command and implement a discovery mechanism to support it.

The Cluster contract reconciles the *vSphereCluster* object lifecycle. For the vSphereClusterTemplate, only a Webhook exists to guarantee that the template is immutable and can’t be updated. CAPV is split into two main paths in the controller: para-virtualized, supported by vSphere Supervisor, and non-paravirtualized, using the API v1beta1 definition. The vSphere Cluster controller has external objects watches; the first is the VSphereMachines looks for machines that belong to the control plane, reconciling the infrastructure cluster afterward to set the control plane endpoint IP. The reconciliation for the Supervisor can detect NSX-T as a Load Balancer for the control plane endpoint IP automatically; the other watcher is a  vSphere Deployment Zone to enqueue the vSphereCluster-related object when there’s a match on them. Finally, Infrastructure clusters can be externally managed, and the controllers should ignore all vSphereClusters with the *cluster.x-k8s.io/managed-by* annotation.

The machine infrastructure controller is responsible for managing VSphere VirtualMachines. It handles the instances through the *VsphereMachine* object, which represents an object the Kubernetes controller will deal with directly. A “mirrored” used for lower-level operations by the govmomi library called VSphereVM is usually managed in the pkg/services module. The only required field in the VsphereMachine object is the *providerID*, a UUID that identifies the VM on VSphere. The *VsphereVM* object is created at the end of the *VsphereMachine* creation reconciliation process; this triggers the controller responsible for cloning the template into a VM on vSphere. A similar procedure happens when deleting a machine.

The bootstrap provider contract is implemented in the CAPI project and used on CAPV. This provider's Kubeadm controller generates the cloud-init configuration based on the machine role (worker or control plane). The bootstrap data is saved in a secret file, and the DataSecretAvailable condition is set in the KubeadmConfig owned by the machine. Other controllers exist to manage more functionalities available on CAPV, such as NodeIPAM and Deployment Zones.

### Developing the Cluster API vSphere Provider

New functionalities and bug fixes can be tested using the Cluster API's convenient development environment setup with Tilt. Tilt (now under the Docker company) is a toolkit for microservices and Kubernetes controller development required for this experiment, providing a smooth and efficient way to set up these environments locally.

Before diving into the configuration, be aware that the infrastructure Cluster API Providers are typically created with the Kubebuilder toolkit covered in the [API server post](@/blog/inside-the-api-server/index.md).  The providers must follow a specific naming format cluster-api-provider-${infra}, where infra is the short name for the environment, vSphere in CAPV case, for the API while CAPI uses the *cluster.x-k8s.io* group the infrastructure provider resource must exist on the infrastructure.cluster-k8s.io group.

To use Tilt, an initial Titlfile settings file must point to the CAPV provider folder and enable it within the CAPV *tilt-provider.yaml* file already provided; CAPI has a proper Makefile target called *make tilt-up* to help build the setup up with Kind and local registry used for rapid iterations:

```yaml
# tilt-settings.yaml
default_registry: localhost:5000
provider_repos:
- ../cluster-api-provider-vsphere
enable_providers:
- capv
- kubeadm-bootstrap
- kubeadm-control-plane
kustomize_substitutions:
  VSPHERE_USERNAME: "username@vsphere.local"
  VSPHERE_PASSWORD: "<password>"
debug: # optional
  vsphere:
    continue: false
    port: 30000
    profiler_port: 40000
    metrics_port: 40001
```

```bash
# Start the kind and controllers with debug enabled
$ make tilt-up
# (optional) Use Delve to debug the controller
$ dlv connect :30000
# Add a new breakpoint on startup function
(dlv) b main.setupVAPIControllers
Breakpoint 1 set at 0x2d64c16 for main.setupVAPIControllers() ./cluster-api-provider-vsphere/main.go:356
# Iterate in the stacktrace
(dlv) c
> main.setupVAPIControllers() ./cluster-api-provider-vsphere/main.go:356 (hits goroutine(1):1 total:1) (PC: 0x2d64c16)
…
=> 356: func setupVAPIControllers(ctx context.Context, controllerCtx *capvcontext.ControllerManagerContext, mgr ctrlmgr.Manager, tracker *remote.ClusterCacheTracker) error {
…
# Shutdown the test cluster and tilt
$ make clean-tilt
```

CAPV also exposes profiling and metrics endpoints, which a later post in this series uses to troubleshoot the controller.

## Experimental features

This section covers the modules in the Cluster API as functionalities considered experimental and kept in the *exp/* folder. They are maintained there until ready for graduation. We will analyze some fundamental features, which are expected to be graduated soon since they significantly enhance the operator experience and are outstanding for managing and allowing the customization of the cluster's lifecycle. Before the management cluster creation, these features must be enabled by defining their feature flags on an environment variable.

### ClusterResourceSet

The first feature is the ClusterResourceSet (CRS), enabled by the feature flag:  EXP\_CLUSTER\_RESOURCE\_SET; it establishes a way to automatically apply resources defined by the operator on newly created or existing clusters. This is important for installing critical systems like CNI/CSI and the CPI without the operator intervention. In the template provided by CAPV, both the CSI manifests and CPI manifests are created as CRS by default, the resources referred to in the *ClusterResourceSet* object must exist in the management cluster, and the Configmap contains all the specifications (Deployments, RBAC, ServiceAccounts, etc.) to bring the deploy the component in the new cluster:

```yaml
apiVersion: addons.cluster.x-k8s.io/v1beta1
kind: ClusterResourceSet
metadata:
  labels:
    cluster.x-k8s.io/cluster-name: wl-beer
  name: wl-beer-crs-0
  namespace: default
spec:
  clusterSelector:
    matchLabels:
      cluster.x-k8s.io/cluster-name: wl-beer
  resources:
  - kind: Secret
    name: vsphere-config-secret
  - kind: ConfigMap
    name: csi-manifests
  - kind: Secret
    name: cloud-provider-vsphere-credentials
  - kind: ConfigMap
    name: cpi-manifests
```

The strategy field in the CRS defines how these resources will be applied in the cluster. This field is immutable, and any change requires the operator to recreate the object instead. Two values are available: *ApplyOnce*, the default strategy, and *Reconcile*, which reapplies the resource if its normalized hash changes.

### ClusterClass

{% <devlab.diagram id="capi-clusterclass" label="ClusterClass templates" description="The templates a ClusterClass references for the infrastructure, control plane and machine deployments"> %}
flowchart LR
  cc[ClusterClass] -->|infrastructure.ref| vct[VSphereClusterTemplate]
  cc -->|controlPlane.ref| kcpt[KubeadmControlPlaneTemplate]
  cc -->|controlPlane.machineInfrastructure.ref| vmt1[VSphereMachineTemplate]
  cc --> mdc[MachineDeploymentClass]
  mdc -->|bootstrap.ref| kct[KubeadmConfigTemplate]
  mdc -->|infrastructure.ref| vmt2[VSphereMachineTemplate]
{% </devlab.diagram> %}

The ClusterClass was a very expected feature since it solves many issues the old model could not handle correctly, reducing the boilerplate and enabling the reusing of related objects; this is enabled via the *CLUSTER\_TOPOLOGY* feature flag. In this section, let's analyze the template collection that defines the cluster topology.

The *ClusterClass* object defines a *VSphereClusterTemplate*, used as a base when a new Cluster uses this ClusterClass topology. The spec.controlePlane holds information about the cluster's Control Plane, including the VSphereMachineTemplate for the VSphereMachine and a base Kubeadm control plane. Multiple *MachineDeployment* objects are defined for the workload nodes to efficiently manage the scaling and deployment of multiple machines within the Kubernetes cluster. The functionality also introduces the capability of separated node pool definitions and multi-OS (including Windows and Linux) nodes in the same cluster.

On the Cluster side, the topology needs to be defined, referencing one of the existent ClusterClass, the Kubernetes version used, and optionally, a list of *machineDeploymentClasses* and the replicas for each class. After the creation, the Cluster object will be filled with *controlPlaneRef,* holding the instance reference of the KubeadmControlPlane, and the *infrastructureRef* field should point to the final *VSphereCluster* object related to this Cluster. This example defines a Cluster object specification with hybrid OS and multiple *machineDeploymentClasses*:

```yaml
apiVersion: cluster.x-k8s.io/v1beta1
kind: Cluster
metadata:
  name: cluster-cc
  namespace: default
spec:
  …
  topology:
    class: a-custom-cc
    controlPlane:
      replicas: 1
    version: v1.28.9
    workers:
      machineDeployments:
      - class: md-linux-class
        name: md-0
        replicas: 1
      - class: md-windows-class
        name: win-md-0
        replicas: 1
```

JSON Patches are part of the *ClusterClass* specification. They are defined in the *patches* field as a list of objects with the JSON patch definitions. The definitions also receive a selector to apply the changes to specific objects. Besides being enabled by default with the ClusterClass functionality, this approach could be more precise when scaling. The YAML specification for the ClusterClass can be extend to thousands of lines, creating a huge maintenance burden. For this reason, the author's preferred method of patching the Cluster object before creation is using the Runtime Extensions and the Runtime Hooks, giving the developer pragmatic means and libraries to implement the patches with Golang, and includes the ability to write unit tests with changes validation before shipping the code.

## Summary

- Cluster API gives Kubernetes a declarative API for the lifecycle of whole clusters, with a management cluster that creates and runs workload clusters.
- image-builder builds the node templates (OVA on vSphere) that CAPV clones into machines.
- The vSphere provider implements the Cluster API contracts with its own objects, such as VSphereCluster, VSphereMachine and VSphereVM.
- Tilt and Delve make the controller development loop fast, and ClusterClass with patches or runtime extensions removes most of the cluster template boilerplate.

## Further reading

- [Kubernetes Image Builder](https://image-builder.sigs.k8s.io/)
- [The Cluster API documentation](https://cluster-api.sigs.k8s.io/)
- [ClusterClass and managed topologies](https://kubernetes.io/blog/2021/10/08/capi-clusterclass-and-managed-topologies/)
- [Writing a ClusterClass](https://cluster-api.sigs.k8s.io/tasks/experimental-features/cluster-class/write-clusterclass)
- [Implementing runtime extensions](https://cluster-api.sigs.k8s.io/tasks/experimental-features/runtime-sdk/implement-extensions)
