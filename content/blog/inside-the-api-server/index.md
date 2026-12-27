+++
title = "One request, end to end: inside the Kubernetes API server"
description = "What happens to a request inside kube-apiserver, how to extend the API, and how the vSphere provider plugs in."
date = 2024-06-01

[taxonomies]
tags = ["kubernetes", "api-server", "client-go", "vsphere", "cloud-provider"]
series = ["Kubernetes Under the Hood"]

[extra]
featured = true   # shown on the home page
+++

Every `kubectl` command, every controller and every kubelet ends up talking to the same component: the API server. In this post, I start with the overall architecture of a cluster, then follow a single HTTP request through kube-apiserver, look at the ways to extend the API, and close with the out-of-tree vSphere cloud provider, the controller that connects a cluster to the infrastructure underneath it.

## Kubernetes Architecture

Kubernetes comprises an orchestrator in the control plane, the central system where all workloads and data planes connect and exchange information to define their internal state, and a runtime and container lifecycle management components plus a local service proxy in the data plane. The user interacts directly with the API Server, which only exists in the control plane, via the kubectl client.

The diagrams below follow the C4 model, an "abstraction-first" approach to architecture diagrams with a lean notation and different levels of detail.

### Control Plane Components

{% <devlab.diagram id="control-plane" label="Control plane" description="The API server at the center, with etcd, the scheduler, the controller manager and the cloud controller manager"> %}
flowchart LR
  user([kubectl]) -->|HTTPS REST| api[API Server<br/>validates and configures API objects]
  api <-->|store and fetch| etcd[(etcd<br/>key/value store)]
  sched[Scheduler<br/>matches Pods to Nodes] -->|watch and bind| api
  cm[Controller Manager<br/>core control loops] -->|reconcile| api
  ccm[Cloud Controller Manager<br/>cloud-specific loops] -->|reconcile| api
  ccm -->|manage nodes, routes, LBs| cloud[(Public or private cloud)]
{% </devlab.diagram> %}

The main component here is the **API Server**, consumed by all other clients and components to CREATE, UPDATE, DELETE, GET, and LIST objects in the cluster. As detailed next, the APIServer performs many different operations, treatments, and validations in the request before fully processing it, giving the operator an easy way to extend its functionalities. This component services a RESTful facade and provides the front end to the cluster’s shared state. When the user interacts with *kubectl*, the CLI tool executes an HTTP request to the control plane (API Server), following a defined schema and paths based on the fetched resources.

**Etcd** is a strongly consistent, distributed key-value store that provides a way to store data on a distributed system. Kubernetes uses it behind the scenes and can give the cluster administrator highly available control plane capabilities in production scenarios. A compelling feature is the watch operation. Due to this functionality, Kubernetes supports efficient change notifications from the API. The storage has a few other exciting functionalities, such as snapshot/backup and encryption at rest. Kubernetes data can be read directly from a client (with the proper certifications and validation); in the example, a read from a ConfigMap object called kube-proxy is stored on an instance of etcd running in the control plane. This configmap contains the configuration for the Kube-Proxy component:

```bash
$ etcdctl         \
 --cert=/etc/kubernetes/pki/etcd/server.crt  \
 --key=/etc/kubernetes/pki/etcd/server.key  \
 --cacert=/etc/kubernetes/pki/etcd/ca.crt  \
 --endpoints=https://localhost:2379    \
 get "/registry/configmaps/kube-system/configmap"
/registry/configmaps/kube-system/kube-proxy
…
          kube-system"*$00642fa5-f1dc-499f-bbe0-c9d4f2d1be0b2ZB
kubeadmUpdatevFieldsV1:m
k{"f:data":{".":{},"f:config.conf":{},"f:kubeconfig.conf":{}},"f:metadata":{"f:labels":{".":{},"f:app":{}}}}B
config.conf
apiVersion: kubeproxy.config.k8s.io/v1alpha1
bindAddress: 0.0.0.0
bindAddressHardFail: false
clientConnection:
  acceptContentTypes: ""
  burst: 0
  contentType: ""
  kubeconfig: /var/lib/kube-proxy/kubeconfig.conf
  qps: 0
clusterCIDR: 10.244.0.0/16
…
```

The **scheduler** finds an available node to arrange the Pod in. Finding the best node is based on two operations: filtering and scoring. Filtering finds feasible nodes to schedule the Pod, meaning searching for particular nodes with the available resources based on the Pod limits of the resources requested. The second phase scores and ranks these nodes to pick the highest one.

The controller pattern is a well-known design pattern used in Kubernetes. The controller tracks at least one resource type and reconciles the system until it reaches the desired state defined in the object specification. The following sections will dive deep into these object types. For now, it is enough to understand that the **Controller Manager** is another component that embeds the core loops from Kubernetes objects. A few examples of these objects are the Deployment, Namespace, and Endpoint controllers.

The last component is the **Cloud Controller Manager,** a cloud-specific controller implementation containing specific control logic. It usually handles controllers like Node, Route, and Service. A better analysis of the vSphere Cloud Provider comes at the end of this post.

### Workload Components

{% <devlab.diagram id="worker-node" label="Worker node" description="Kubelet drives containerd through the CRI, and kube-proxy writes the local Service rules"> %}
flowchart LR
  api[API Server]
  subgraph node[Node]
    kubelet[Kubelet<br/>Pod node agent] -->|CRI gRPC| ctrd[containerd<br/>high-level runtime]
    kp[kube-proxy<br/>Service proxy] -->|iptables / nftables rules| rules[(local NAT rules)]
    ctrd --> c1[containers]
  end
  api -->|Pod specs| kubelet
  api -->|Services, EndpointSlices| kp
{% </devlab.diagram> %}

**Kubelet** is the primary node component. After the pod schedules into a node, the node manages the workload lifecycle locally using a pre-configured container runtime. Kubelet serves as the bridge between the API Server Pod object status and the high-level container runtime. When using Kubeadm, the control-plane nodes start the control-plane components using static pods and run a Kubelet instance. Setting a default taint in the node creation avoids the undesired workload schedule in the node.

**Kube-Proxy** is the Service proxy and runs on each node. The components keep track of endpoints and services on the cluster and create local forwarding and NAT rules that allow users to access the Pods throughout a Virtual IP. The most recent backend for creating rules is the *nftables.* The [kube-proxy series](@/blog/kube-proxy-clusterip/index.md) covers it in detail.

**Containerd** is the container runtime. It runs the containers locally and communicates with Kubelet via the Container Runtime Interface (CRI). The [first post](@/blog/what-happens-when-a-pod-starts/index.md) in this series covers the runtime interface in detail.

Most of the time, the Kubelet's connection to the API Server is unidirectional, with the Kubelet always connecting to the endpoint via the authentication configuration file used. A few Kubectl commands are connection direction exceptions: *exec* and *logs*. In addition to using the deprecated SPDY protocol for an extended period, the  SIG API Machinery has approved a Kubernetes Enhancement Proposal 4006 to permit the transition from SPDY to WebSockets.

## The API Server

The API server is the core of Kubernetes' control plane. It exposes an HTTP/2 RESTful API and permits end users to access it using Kubectl as the default CLI or different internal components to connect with the service. The API Server is the central management entity storing the data on *etcd*, the only component communicating with this datastore. It’s possible to increase the verbosity of Kubectl and observe the actual HTTP request:

```bash
$ kubectl get pods -n kube-system -v=6
…
Round_trippers.go:553] GET https://10.1.1.1:6443/api/v1/namespaces/kube-system/pods?limit=500 200 OK in 14 milliseconds
NAME                            READY   STATUS    RESTARTS      AGE
antrea-agent-pw56x              2/2     Running   0             4d15h
coredns-7469df8d48-kzsvw        1/1     Running   0             4d15h
etcd-control-plane              1/1     Running   0             4d15h
```

The API Server allows operations against custom and core API objects on Kubernetes; these operations are regular HTTP verbs like (POST, PUT, DELETE, and GET), preferentially accepted and return JSON-encoded payloads. In this context, *Kind* is the name of a persistent object in the system with different properties; the *resource* represents a system entity grouped by collections (lists of) or elements of individual resources. The example above shows a list of pods in a specific namespace. An API *Group* is an exposed set of resources that can be versioned in a format like *group/version*. These identifiers group themselves into a unique HTTP path called Group Version Resource (GVR).

Another concept in the following sections is the Group Version Kind (GVK). The translation between a GVR (URL path) and a Kind is called REST Mapping and is used by client libraries like the client-go. Versioning is another essential part of the API construct starting with *Alpha (i.e., v1alpha1);* this version is off by default for system types and must be explicitly enabled in the API server since it lacks maturity and may introduce incompatibility. *Beta (i.e. v1beta1)* is also turned off by default in the API Server. However, the component is tested enough to be graduated soon and still needs to be graduated for production usage. New releases can introduce incompatibility across versions. The last graduation level is *stable (i.e., v1),* with the final version kept across the different Kubernetes releases.

Let's look at a few examples of GVRs:

- Kubernetes defined the ConfigMap resource in the API group on *v1* version in the following HTTP path: */api/v1/namespaces/default/configmaps*.
- New resources are under /apis/\<group\>/\<version\>/\<resource-name-plural\> like the Deployment resource, in the Apps group and v1 version: */apis/apps/v1/namespaces/default/deployments.*

### Documentation

Two Kubectl commands will help you start exploring the resources in the documentation. First is the *api-resources*, which allows you to search for the existent resources installed in the cluster:

```bash
$ kubectl api-resources --api-group apps
NAME                  SHORTNAMES   APIVERSION   NAMESPACED   KIND
daemonsets            ds           apps/v1      true         DaemonSet
deployments           deploy       apps/v1      true         Deployment
replicasets           rs           apps/v1      true         ReplicaSet
statefulsets          sts          apps/v1      true         StatefulSet
```

Second is the *explain* subcommand. It allows us to get details about a specific resource:

```bash
$ kubectl explain deployment.spec
GROUP:      apps
KIND:       Deployment
VERSION:    v1
FIELD: spec <DeploymentSpec>
DESCRIPTION:
    Specification of the desired behavior of the Deployment.
    DeploymentSpec is the specification of the desired behavior of the
    Deployment.
FIELDS:
  minReadySeconds <integer>
```

There are two Kubernetes mechanisms for publishing these API specifications. Both are useful for enabling automatic interoperability. The *kubectl* tool fetches and caches the API specification to enable command-line completion and other features. The Kubernetes API is documented officially with the standard OpenAPI v3 in the Kubernetes source code under:

`kubernetes/kubernetes/api/openapi-spec/swagger.json`

The swagger.json file in this version has 3.1 MB and 82k lines of JSON. The specification can be found under any API Server on /openapi/\[v2-v3\] endpoint. A final version of the rendered API for easy access is available on the official website (https://kubernetes.io/docs/reference/kubernetes-api/). The categories defined here are not mirrored on Kubernetes and are only a matter of visual organization. Fetching all the operations and HTTP status related to an object with the actual specification is possible.

The Discovery API has a list of all GVR supported, easing the way to learn and discover the APIs for later usage. This new summarization uses the *APIGroupDiscoveryList* struct and is used in the *api-resources* subcommand. A regular request is called unaggregated discovery, and the APIs are published at all levels, like the aggregate method. Aggregated APIs can be accessed by passing the HTTP *Accept* header in the request:

`application/json;g=apidiscovery.k8s.io;v=v2beta1;as=APIGroupDiscoveryList,application/json`

### The HTTP request workflow

{% <devlab.diagram id="request-flow" label="Request path" description="An HTTP request through the handler chain, mux, admission, schema validation, registry and etcd"> %}
flowchart LR
  req([HTTP request]) --> chain[Handler chain<br/>WithAuthentication, WithAuthorization,<br/>WithAudit, WithMaxInFlightLimit]
  chain --> mux[HTTP mux<br/>route to handler]
  mux --> mut[Mutating admission<br/>incl. webhooks]
  mut --> schema[Object schema<br/>validation]
  schema --> val[Validating admission<br/>incl. webhooks]
  val --> reg[Object registry<br/>strategy and storage]
  reg <--> etcd[(etcd)]
  reg --> ser[SerializeObject<br/>JSON / protobuf] --> resp([HTTP response])
{% </devlab.diagram> %}

The APIServerHandler struct holds the different *http.Handlers* used by the API server. This structure stores a request “handler” chain of calls hardcoded in the *DefaultBuildHandlerChain* function. All HTTP requests to the API Server must pass through a chain of checks compared to a web server middleware. They include, but are not limited to, *WithAuthorization* and *WithAuthentication* for permission checks. *WithAudit* is for logging audits if enabled, WithCORS gives Cross-Origin Resource Sharing capabilities, and WithMaxInFlightLimit is for request limiting.

HTTP request multiplexer (MUX) is a router that matches the URL for each request against a list of registered regex patterns and calls the handler for that path matching the URL requested. The mux library used since the beginning of the API Server is from the *emicklei/go-restful*. The default API group handlers are started on each release throughout the API Server's bootstrap.

Admission controllers are special controllers built into the request's path to limit the operations in an object they used for validation or mutation. Cluster operators can enable or turn off these admission controllers via the flag `--[enable|disable]-admission-plugins`. You should check the release documentation to understand the default plugins in the API Server. Here are a few examples: *NamespaceExists* checks the existence of the namespace for a resource operation, rejecting the request if the namespace does not exist. TaintNodesByCondition taint newly created nodes as NotReady and NoSchedule to avoid pods arriving on nodes starting.

The request uses the handler bound to the endpoint and defines the logic for the resource. This is done via a mechanism called Strategy after the GVR is registered. The object extracted from the request implements the REST CRUD interfaces, applying the object's default, conversion, and required processing besides interacting with the storage (*etcd*) to manipulate the object.

The screenshot below shows a request to the API Server (from Kubectl). The first span marks the Authentication phase; this “middleware” is quickly verified. After that, the method Create (a POST) is called, and in the last span, the SerializeObject returns the marshaled JSON as part of the output. Another important observation is the Create etcd3 span with the child span executing the persistent request to the storage via gRPC.

{{ <site.figure src="images/trace-apiserver.png" alt="Jaeger trace of a POST to the API server: authentication, Create, the etcd transaction and SerializeObject" /> }}

In the example, the workload Kubelet created an event and made a POST request in the *events* resource GVR using the default namespace; the event publication in the Create API verb saves the data into *etcd,* and the entire process took 4.53 milliseconds.

<!-- TODO(Amim): span detail screenshot of this trace, taken on kind. -->

Enabling tracing in the Kubernetes components is a topic of its own, covered later in this series.

### Extension Patterns

Kubernetes allows for the extension of functionality in multiple entry points. It provides interfaces that enable vendors to develop out-of-tree controllers and operators that can integrate with the cluster and external systems. From the API server standpoint, the most commonly used extension is the Custom Resource (CR), which is the base for building new APIs and custom controllers. Other mechanisms include Dynamic Admission Controller Webhooks and the capability to create a custom API server from scratch.

The official Golang client lives on *k8s.io/client-go*; the library is heavily used across the Kubernetes ecosystem and is one of the many programming languages available. The client-go is a regular HTTP client library and contains the API verbs already defined in the section above. The package *kubernetes* contains the clientset to access Kubernetes groups, *discovery* is used to tackle API discovery, this library is released at the same pace as Kubernetes. Behind the scenes, this library accesses *k8s.io/api*. Another essential library is the *k8s.io/apimachinery* defining schemes, typing, encoding/decoding generic packages; the library provides generic structures like ObjectMeta, TypeMeta, and Options operations for managing Kubernetes-like API objects.

The API library generates the actual Kubernetes API structs and group definitions. The mapping of a GVK to a GVR is known as REST Mapping. A complete example of this layer of abstraction for getting Deployments in the kube-system namespace is below; use the *kubeconfig* flag to pass the Kubernetes configuration file:

```go
// main.go
// Start a new ClientSet from the kubeconfig passed by flag
config, err := clientcmd.BuildConfigFromFlags("", *kubeconfig)
if err != nil {
    panic(err)
}
clientset, err := kubernetes.NewForConfig(config)
if err != nil {
    panic(err)
}

// Request the deployments from the kube-system namespace
client := clientset.AppsV1().Deployments("kube-system")
deploys, err := client.List(context.TODO(), metav1.ListOptions{})
if err != nil {
    panic(err)
}

// List the deployment items
for _, deploy := range deploys.Items {
    fmt.Println(deploy.GetName())
}
```

```bash
# Run the Go client to list the Deployments from the cluster
$ cd client; go run main.go --kubeconfig ~/.kube/config
```

The Custom Resource is under the apiextensions.k8s.io/v1 group. The v1 version is used to extend Kubernetes and is not necessarily initialized at the start of the cluster. A custom controller can work with these structured and typed custom data, providing a declarative API surface; when the CRD is created, a component called *apiextensions-apiserver* is used to deal with the request. Installing a CustomResourceDefinition with a specific schema used by the custom resource is required before making the actual resource object.

Custom controllers are made with a well-known SDK called Kubebuilder. This framework for building custom Kubernetes APIs (the operator-sdk uses it behind the scenes) provides essential functionalities for controller development, such as Kubernetes API version conversion, finalizer helpers, etc. The entire toolkit also has custom API resource creation tools and Webhook development. Kubebuilder is developed on top of the *controller-runtime* and *controller-tools*. In the following example, we start a controller project for Corp Beer.

```bash
$ kubebuilder init --domain corp.beer --repo corp.beer/controller
INFO Writing kustomize manifests for you to edit...
INFO Writing scaffold for you to edit...
INFO Get controller runtime:
$ go get sigs.k8s.io/controller-runtime@v0.17.2
INFO Update dependencies:
$ go mod tidy
Next: define a resource with:
$ kubebuilder create api
```

Create an API defining the group, version, and Kind of the object using the CLI tooling:

```bash
$ kubebuilder create api --group brewery --version v1 --kind Batch
INFO Create Resource [y/n]
y
INFO Create Controller [y/n]
y
INFO Writing kustomize manifests for you to edit...
INFO Writing scaffold for you to edit...
INFO api/v1/batch_types.go
INFO api/v1/groupversion_info.go
INFO internal/controller/suite_test.go
INFO internal/controller/batch_controller.go
INFO internal/controller/batch_controller_test.go
INFO Update dependencies:
$ go mod tidy
INFO Running make:
$ make generate
Next: implement your new API and generate the manifests (e.g. CRDs,CRs) with:
$ make manifests
```

The final custom resource Batch, exists in the *brewery.corp.beer* group and v1 version. The generated BatchSpec contains empty values under the spec by default, so new fields must be added to this object. The sample below shows two new string fields (*category* and *color*) and an integer (*liters*) that can be filled with the creation of the Custom Resource with *kubectl*:

```bash
cat <<EOF | kubectl apply -f -
apiVersion: brewery.corp.beer/v1
kind: Batch
metadata:
  name: batch-sample
spec:
  category: IPA
  color: dark
  liters: 500
EOF
```

## Kubernetes vSphere Cloud Provider

In the past, cloud providers were typically integrated within the controller manager. However, since version 1.11, Kubernetes has enabled out-of-tree development by introducing a custom cloud-controller-manager process for seamless integration with a cloud. Cloud providers facilitate using cloud-specific tools such as load balancers and virtual machines (VMs). It’s possible to run clusters on a specific provider without a cloud controller manager. However, the provided infrastructure won’t be fully integrated into Kubernetes.

The first implementation of the in-tree vSphere Cloud provider was on Kubernetes release v1.3.0. The govmomi library was endorsed in the core source code in this version. Implementing the Volume Plugin and the Cloud provider was added inside the same in-tree package: *pkg/cloudprovider/provider/vsphere*. This allowed the cluster to connect with the vSphere infrastructure to map information about VMs, disks, and so on back to Kubernetes APIs. The core components were modified to be natively aware of the vCenter server connection.

With all other cloud provider source code in the Kubernetes mono repo, waiting for the Kubernetes release lifecycle to introduce new changes or fix bugs significantly delayed these providers' custom development and evolution. The SIG Cloud Provider started a new *KEP 2395* called Removing in-tree cloud providers in December 2018, with the Cloud Provider Interface (CPI) implementation being released in September of the same year. Allowing the development of a new Cloud Controller Manager per Cloud Provider with a total decoupling of the interoperability logic between Kubernetes and the infrastructure, besides adding the freedom of a different release cycle per provider. For quite a while, the plugins were moved to the legacy-cloud-providers staging folder, and it was possible to choose between both implementations until the final migration. The entire package and in-tree implementation are removed in the Kubernetes release v1.31.

The Cloud Provider Interface (CPI) runs the specific control loops related to the underlying platform, reconciling both Kubernetes API objects and the state of the infrastructure. The effort to create a new Cloud Controller Manager (C-C-M) is tracked on KEP 2392, giving the structure to develop this new core controller manager library, helping to standardize the behavior of the C-C-Ms produced by each cloud provider. This *cloudprovider.Interface* resides in the *k8s.io/cloud-provider* repository and is implemented as follows:

```go
type Interface interface {
 // Initialize provides the cloud with a kubernetes client
 // builder and may spawn goroutines to perform housekeeping or run
 // custom controllers specific to the cloud provider. Any tasks started
 // here should be cleaned up when the stop channel closes.
 Initialize(clientBuilder ControllerClientBuilder, stop <-chan struct{})
 // LoadBalancer returns a balancer interface.
 // Also returns true if the interface is supported, false otherwise.
 LoadBalancer() (LoadBalancer, bool)
 // Instances returns an instances interface.
 // Also returns true if the interface is supported, false otherwise.
 Instances() (Instances, bool)
 // InstancesV2 is an implementation for instances and should only
 // be implemented by external cloud providers. Implementing InstancesV2
 // is behaviorally identical to Instances but is optimized to significantly
 // reduce API calls to the cloud provider when registering and syncing nodes.
 // Implementation of this interface will disable calls to the
 // Zones interface. Also returns true if the interface is supported,
 // false otherwise.
 InstancesV2() (InstancesV2, bool)
 // DEPRECATED: Zones returns a zones interface.
 // Also returns true if the interface is supported, false otherwise.
 // This interface will not be called if InstancesV2 is enabled.
 Zones() (Zones, bool)
 // Clusters returns a clusters interface.
 // Also returns true if the interface is supported, false otherwise.
 Clusters() (Clusters, bool)
 // Routes returns a routes interface along with whether the
 // interface is supported.
 Routes() (Routes, bool)
 // ProviderName returns the cloud provider ID.
 ProviderName() string
 // HasClusterID returns true if a ClusterID is required and set
 HasClusterID() bool
}
```

The Cloud Provider vSphere keeps two implementations, one for paravirtualization support and another non-para-virtualized. This post covers the second use case, and the procedures documented here are meant to run on vSphere *without* the Supervisor; CPI requires vSphere version 6.7U3 or later.

These are the specific control loops moved out of the Kubernetes controller manager:

- *Node controller* - responsible for updating the Node object with the cloud infrastructure information, fetching data from the host running in the cloud, and providing the content of the server's unique identifier, annotations, and labels with specific locations like zones and regions besides hostname and IP address. In the cloud Provider vSphere, the nodes are cached in the *vsphere.NodeManager* data struct.
- *Service controller* - integrates with the infrastructure to manage components like load balancers, IP addresses, and network packet filters. Since vSphere does not have a load balancer mechanism, it can be integrated with VMware NSX-T for load balancer support.
- *Route controller* - this controller is responsible for creating and deleting static routes, and an integration with VMware NSX-T is available.

You must enable the external Cloud Controller Manager to set up the Cloud Provider. The API Server, Controller manager, and Kubelet must have the flag `--cloud-provider=external`. Set a configMap with the configuration file and mount it as a volume for the vsphere-cloud-controller deployment. Configure flag in the deployment `--cloud-config=/etc/cloud/vsphere.conf` to  use the file mounted; follows an example of configuration, the path depends on the operator and can vary from setups:

```yaml
apiVersion: v1
data:
  vsphere.conf: |
    [Global]
    secret-name = "cloud-provider-vsphere-credentials"
    secret-namespace = "kube-system"
    thumbprint = "88:6C:59:AB…"
    [VirtualCenter "10.10.0.1"]
    datacenters = "/dc0"
    thumbprint = "88:6C:59:AB…"
    [Nodes]
    exclude-internal-network-subnet-cidr = "10.10.0.1/32"
    exclude-external-network-subnet-cidr = "10.10.0.1/32"
    [Labels]
    region = k8s-region
    zone = k8s-zone
kind: ConfigMap
metadata:
  name: vsphere-cloud-config
  namespace: kube-system
```

The Container Storage Interface is another crucial component decoupled in this procedure and connects to the vSphere datastore via the Cloud Native Storage (CNS) API. 

### CPI with Multi-Availability Zones

To finish, let’s review a deployment using CPI with Multi-Availability Zones. Multi-AZ is a well-known concept in public clouds that ensures high availability and fault isolation boundaries for services and VMs. On AWS, multi-AZ refers to distinct locations within an AWS region designed to be isolated from failures in other Availability Zones. In vSphere and on-premises environments, the data center can exist on buildings or even in the same room, and the “AZ” can be defined by server racks, for example.

The CPI can spread nodes in “zones” and “regions.” Although vSphere doesn't natively support the concept of regions or zones, the vSphere cloud provider enables you to configure these "zones" and "regions" topologies on your clusters as needed by tagging VMs on vSphere with desired labels. Use *govc* to define tags in the data center for the region and the zones on each cluster, enabling this topology spread. The CPI labels were already set in the configuration file, and this example shows one region with three availability zones:

```bash
$ govc tags.attach -c k8s-region us-east-1 /dc0
$ govc tags.attach -c k8s-zone us-east-1a /dc0/host/cluster0
$ govc tags.attach -c k8s-zone us-east-1b /dc0/host/cluster1
$ govc tags.attach -c k8s-zone us-east-1c /dc0/host/cluster2
```

As soon as you have zones enabled and tagged on vSphere, you can define the preferred topology on your cluster, setting both labels  *failure-domain.beta.kubernetes.io/zone* and *failure-domain.beta.kubernetes.io/region* on your Node object. This needs to be set when creating the Node object; the Cluster API vSphere Provider allows this setup automatically via the *failureDomain* field of the machine deployment (MD) object list; besides the labels and tagging CAPV requires the abstraction of two more objects, the *VSphereFailureDomain* and the *VSphereDeploymentZone* from *infrastructure.cluster.x-k8s.io* group. The diagram below shows the final spread of control plane and worker machines across the three zones.

{% <devlab.diagram id="multi-az" label="Zones on vSphere" description="One region tag on the datacenter and one zone tag per vSphere cluster, with machines spread across the zones"> %}
flowchart TB
  subgraph dc0["Datacenter dc0 · region us-east-1"]
    subgraph c0["cluster0 · zone us-east-1a"]
      cp0[control plane]
      md0[md-0 workers]
    end
    subgraph c1["cluster1 · zone us-east-1b"]
      cp1[control plane]
      md1[md-1 workers]
    end
    subgraph c2["cluster2 · zone us-east-1c"]
      cp2[control plane]
      md2[md-2 workers]
    end
  end
{% </devlab.diagram> %}

## Summary

- Kubernetes splits into a control plane (API server, etcd, scheduler, controller managers) and a data plane (kubelet, container runtime, kube-proxy).
- Every request to kube-apiserver goes through a handler chain (authentication, authorization, audit, rate limits), the mux, admission, validation and the object registry before reaching etcd.
- Custom resources, admission webhooks and aggregated API servers extend the API; client-go and Kubebuilder are the usual tools for building on it.
- Cloud providers moved out of tree: the vSphere cloud controller manager implements the cloud provider interface and supports zones and regions through vSphere tags.

## Further reading

- [Kubernetes API reference](https://kubernetes.io/docs/reference/kubernetes-api/)
- [Kubebuilder documentation](https://book.kubebuilder.io/)
- [Cloud Provider vSphere](https://github.com/kubernetes/cloud-provider-vsphere)
- [The C4 model](https://c4model.com/)
