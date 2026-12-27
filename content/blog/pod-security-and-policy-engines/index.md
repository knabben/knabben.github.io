+++
title = "Locking down Pods: security context, Pod Security Admission and OPA Gatekeeper"
description = "The securityContext fields that matter, Pod Security Admission, and a CIS control as a Gatekeeper policy."
date = 2024-05-31

[taxonomies]
tags = ["kubernetes", "security", "opa", "gatekeeper", "linux"]
series = ["Kubernetes Under the Hood"]
+++

Running containers is only half of the story; the other half is making sure they run with the least privilege they need. In this post, I go through the Pod fields that control that privilege, the built-in admission controller that enforces a baseline across namespaces, and how an external policy engine like Open Policy Agent can express rules the built-ins can't, ending with a CIS benchmark control turned into a working Gatekeeper policy.

## The Pod Security Context field

An essential field for pod security settings is the spec.securityContext. It holds all the security attributes on a Pod level and is common for the containers inside the Pod. A few of these settings can be added per container as well. Starting with an initial example, the *spec.securityContext.windowsOptions* can be used only for Windows nodes. The *hostProcess* field determines if the container should be run as a “Host Process” container in the operating system. *runAsUserName* forces the container's entry point to run as a specific user, and other fields as *gmsaCredentials\** enable the usage of gMSA service accounts inside a domain.

Linux has multiple configurations and kernel module settings. The administrator can configure rootless privileges and Discretionary Access Control for the Pod to access an object with the fields fsGroup, fsGroupChangePolicy (this configuration defines the behavior for changing permissions for volumes), runAsGroup, runAsNonRoot, and *runAsUser*.

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: pod-secctx
spec:
  securityContext:
    runAsUser: 1000
    runAsGroup: 1000
    fsGroup: 1000
 …
```

Another interesting field is the seLinuxOptions, which sets the SELinux context to be applied to all containers. SELinux is an old (December 2000) mechanism that provides a flexible Mandatory Access Control architecture into significant kernel subsystems. In Kubernetes, the *SELinux* configuration in Pods limits privileges to the minimum needed for workloads to run, reducing the program's ability to harm the system. *Containerd* needs to have the enable\_selinux flag set to true.

In rough terms, the operating system abstracts the hardware interaction into an API layer, which is exposed to the programs and users and is known as system calls (syscalls). From a user-space program perspective, system calls are entry points used everywhere. Linux has around three hundred of them; besides system calls being hidden behind the higher-level programs (Go, Python) libraries and language runtimes, they are still the final point of interaction.

To protect against undesired syscall requests from the container, Kubernetes supports the *seccomp* feature; it is another sandbox layer that can restrict calls from userspace to the kernel through the *spec.securityContext.seccompProfile* field. This way, it is possible to define the profile used by a particular pod. You can set a profile from the options as *Localhost*, using a local file, *RuntimeDefault*, which uses the default container runtime *seccomp* profile and provides a robust set of security defaults while preserving all the functionalities of the workload; this option is enabled on kubelet using the `--seccomp-default` flag, or the last option for the field *Unconfined,* without the default *seccomp* profile.

When performing permission checks, Linux implementations distinguish two categories of processes: privileged processes (effective user ID is 0) and unprivileged processes; the last ones are subject to permission checks. In Kernel v2.2., new system *capabilities* provide more precise and granular control over the privileges of individual processes; these capabilities are assigned to a process thread to add a particular capability for your container through the *securityContext.capabilities.add* list object. The Linux kernel has around 30 different capabilities. To allow the container to use raw packets (ping, for example), set the capabilities as follows:

```yaml
spec:
  containers:
  - name: secctx
    image: nicolaka/netshoot:latest
    command: [ "sh", "-c", "sleep 1h" ]
    securityContext:
      capabilities:
        add: ["NET_RAW"]
```

The Kubernetes Security Profiles Operator (SPO) is a good starting point for managing these security systems. The project makes it easy for users to use SELinux, Seccomp, and AppArmor in Kubernetes clusters. In addition to the protection fields, a few others can increase the attack surface if misused. The following sections will analyze several methods to block these Pod specification changes by default mechanisms and decrease the attack surface.

## Cluster Policies

Organizations have information systems and data that need to be protected; one method of achieving this is by creating security policies and standards that clearly state the protection mechanisms on top of a specific target (assets). The creation of policies prevents adverse outcomes. When running a cluster, you can view Kubernetes policies as custom resources, allowing you to control the container runtime and user behavior through specific object configurations. It's possible to establish various levels of policies in areas such as network, runtime, and storage, but it's important to remember that Kubernetes does not have any default policies. Therefore, creating a plan and familiarizing yourself with the available tools and mechanisms that will allow you to build and secure your cluster effectively is crucial.

Multi-level Security policy uses levels of clearance and access; users and processes are called *subjects,* and the sensitivity level is clearance. MLS has a hierarchical classification of data conforming to the *Bell-La Padula (BLP)* model from lowest as Unclassified (s0) to highest classified (s15); SELinux is a way to implement it, the level is formatted by the sensitivity (one of the levels already defined) separated by a “:” and followed by the category, this is an optional field defining an unordered and unrelated list of “compartments”:

```yaml
spec:
  securityContext:
    seLinuxOptions:
      level: "s0:c123,c456"
```

Kubernetes, by default, allows different types of policy implementations using internal and external mechanisms. It’s possible to apply policies on a cluster using admission controllers. They run in the API Server, validating and mutating requests, and can act to apply policies. Another object is a powerful mechanism called ValidatingAdmissionPolicy, which allows configurable validation checks inside the API server using the Common Expression Language. The last form of policy application is through dynamic admission controllers, which would enable flexible integration with external policy engines.

Before discussing a more complex example using OPA Gatekeeper later in this post, let’s first examine a built-in admission controller mechanism used for setting default policies on Kubernetes.

### Pod Security Admission Controller

The PodSecurity Admission Controller checks newly created Pods before applying the specification to the cluster. It analyzes the Pod's security context and verifies whether it complies with the allowed Pod Security Standards for the intended deployed namespace. Based on this evaluation, the controller either approves or rejects the Pod. The Pod Security Policy (PSP) was the previous mechanism removed on Kubernetes v1.25. It presented a few problems that justified the replacement, like inconsistent and unbounded API, a dual model of authorization policy, and issues with rollout procedures.

There are three definitions for the security levels: *privileged*, an unrestricted policy allowing for known privilege escalations; *baseline*, a minimally restrictive policy aimed at easing adoption for typical containerized workloads; and *restricted,* a heavily restricted policy to enforce Pod hardening best practices and having a clear hardening linear progression from most and least secure profiles of choice.

The admission controller to enforce the security standard is built-in, and the application of resource restrictions exists at the namespace level for any pods created. The only required action to enable the functionality is to add a label to the namespace, and all pods from this namespace will be under the declared standards. The label is a hardcoded prefix *pod-security.kubernetes.io/enforce* with a few possible values: *enforce*, violations are going to reject the Pod, *audit,* pod will be created but appended in the audit log, *warn,* the pod is deployed warning the user via the CLI.

This example presents a restricted setting in the default namespace and a compliant Pod specification.

```bash
# Set a label restricted enforcement in the default namespace
$ kubectl label namespace default \
    "pod-security.kubernetes.io/enforce=restricted"

# Try to create a new pod with default settings
$ kubectl run nginx --image=nginx

Error from server (Forbidden): pods "nginx" is forbidden: violates PodSecurity "restricted:v1.24": allowPrivilegeEscalation != false (container "nginx" must set securityContext.allowPrivilegeEscalation=false), unrestricted capabilities (container "nginx" must set securityContext.capabilities.drop=["ALL"]), runAsNonRoot != true (pod or container "nginx" must set securityContext.runAsNonRoot=true), seccompProfile (pod or container "nginx" must set securityContext.seccompProfile.type to "RuntimeDefault" or "Localhost")

# Define the required fields for RuntimeDefault seccomp, non-root and no privilege escalation, and create a PSA-compliant pod
$ cat << EOF | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata:
  labels:
    run: nginx
  name: nginx
spec:
  containers:
  - image: nginx
    name: nginx
    securityContext:
      runAsUser: 1000
      runAsGroup: 1000
      runAsNonRoot: true
      allowPrivilegeEscalation: false
      capabilities:
        drop: ["ALL"]
      seccompProfile:
        type: RuntimeDefault
EOF
pod/nginx created
```

It is essential to choose the best profile to prevent unforeseen problems with creating Pods. Equally important is determining the enforcement level for a namespace and planned workloads. This standard outlines the requirements for the security context and offers an initial policy level that users must adhere to. In the following sections, we will analyze some more complex and dynamic policy engine solutions with examples.

### Kubernetes Policy Engines

Open Policy Agent (OPA) is an open-source, general-purpose policy engine that decouples policy decisions from the application and business logic. This component will enable users to query policies, which can constrain the behavior of this agent. These policy engines typically have three parameters for decision-making: a *policy* (in our case, consumed as a Custom Resource Definition), an *input* to evaluate against this policy, and a *query* to be used and assessed against the policy. In particular, OPA is generic enough to enforce policies against microservices, Kubernetes, CI/CD pipelines, API Gateways, etc.

The policy is written in a language called Rego and was inspired by Datalog. The validation logic written with this language is used to create a query and define the policies for an object and its possible violation of the rules. Rego is an easy declarative language with support for nested documents and the creation of robust queries. The easier way to try the Rego is by using the Rego Playground, a free web application; here, we use the CLI to facilitate the representation. To install, run the following:

```bash
# Install the Open Policy Agent client
$ wget -L \
https://github.com/open-policy-agent/opa/releases/download/v0.64.1/opa_linux_amd64
$ sudo install opa_linux_amd64 /usr/local/bin/opa
```

Use the `opa capabilities --current` command to fetch all language functionalities on a specific version and understand what’s available; for this demo, v0.64.1 is used. Another interesting command is the OPA read-eval-print Loop (REPL), which gives you an interactive console to debug the schema and data at runtime. The command is used in the *opa eval*; this example shows a group of users listed by their role in the company.

```rego
# test.rego
package play
import rego.v1
users_by_role[role][id] := true if {
  some user in input.users
  id := user.id
  role := user.role
}
```

```json
// input.json
{
    "users": [
        {
            "id": "alice",
            "role": "employee",
            "country": "USA"
        },
        {
            "id": "bob",
            "role": "employee",
            "country": "Brazil"
        },
        {
            "id": "eve",
            "role": "admin",
            "country": "Sweden"
        }
    ]
}
```

```bash
# Evaluate the OPA rule
$ opa eval -i input.json --data test.rego 'data.play.users_by_role'
{
  "result": [
    {
      "expressions": [
        {
          "value": {
            "admin": {
              "eve": true
            },
            "employee": {
              "alice": true,
              "bob": true
            }
          },
          "text": "data.play.users_by_role",
          "location": {
            "row": 1,
            "col": 1
          }
        }
      ]
    }
  ]
}
```

OPA Gatekeeper is an admission controller webhook (in the dynamic admission category) executed every time a resource is created, updated, or deleted. The OPA policies can be created on Kubernetes using Custom Resource Definition objects parsed by the webhook to make decisions. You can install the OPA Gatekeeper:

```bash
$ kubectl apply -f \
https://raw.githubusercontent.com/open-policy-agent/gatekeeper/v3.16.0/deploy/gatekeeper.yaml
```

The OPA Gatekeeper uses the OPA Constraint Framework; in this context, a constraint is a declaration of the system's intent to meet a set of requirements. They are bound with targets using the *ConstraintTemplate* object. Parameters can be set into the template via the *spec.crd.spec.validation.openAPIV3Schema* field, the value is passed in the *Constraint* object and can be used in the Rego as part of the policy assessment. It’s possible to set *matches* for the constraints, filtering by object’s kind or namespaces.

The CIS Kubernetes Benchmark on v1.10.0 has a section for policy control called 5.7 *General Policies* and a control on it called 5.7.1 *Create administrative boundaries between resources using namespaces.* From the control definition, the description says:

> Limiting the scope of user permissions can reduce the impact of mistakes or malicious activities. A Kubernetes namespace allows you to partition created resources into logically named groups. Resources created in one namespace can be hidden from other namespaces. By default, each resource created by a user in a Kubernetes cluster runs in a default namespace, called default. You can create additional namespaces and attach resources and users to them. You can use Kubernetes Authorization plugins to create policies that segregate access to namespace resources between different users.

The impact statement stated that the user needs to switch between namespaces for administration; the remediation is to follow the documentation and create namespaces for objects in your deployment as you need them. Based on this control, let’s make a policy DENYing users the ability to create pods and workloads in the default namespace.

```yaml
apiVersion: templates.gatekeeper.sh/v1beta1
kind: ConstraintTemplate
metadata:
  name: denynamespace
spec:
  crd:
    spec:
      names:
        kind: DenyNamespace
      validation:
        openAPIV3Schema:
          properties:
            namespaces:
              type: array
              items:
                type: string
  targets:
    - target: admission.k8s.gatekeeper.sh
      rego: |
        package k8srequiredlabels
        inarray(namespaces, ns) {
          namespaces[_] = ns
        }
        violation[{"msg": msg}] {
          ns := input.review.object.metadata.namespace
          inarray(input.parameters.namespaces, ns)
          msg := sprintf("you can't use the namespace: %v", [ns])
        }
---
apiVersion: constraints.gatekeeper.sh/v1beta1
kind: DenyNamespace
metadata:
  name: denynamespace
spec:
  match:
    namespaces:
    - default
    - kube-system
  parameters:
    namespaces: ["default", "kube-system"]
```

```bash
# Creating a new workload in these namespaces is denied
$ kubectl create -f pod-secctx.yaml

Error from server (Forbidden): error when creating "pod-secctx.yaml": admission webhook "validation.gatekeeper.sh" denied the request: [k8sdenynamespace] you can't use the namespace: default
```


For a policy that validates OCI image signatures before admission, see the post on the [Sigstore policy controller](@/blog/sigstore-policy-controller-validation/index.md).

## Summary

- The `securityContext` field holds the Pod and container security attributes: users and groups, SELinux, seccomp and Linux capabilities.
- Pod Security Admission is built in and enforced per namespace with a label, using the *privileged*, *baseline* and *restricted* levels.
- Open Policy Agent decouples policy decisions from the application, and Gatekeeper brings it to Kubernetes as a dynamic admission webhook with Rego policies.
- CIS benchmark controls can be translated into policies and enforced at admission time.

## Further reading

- [Kubernetes Security Context](https://kubernetes.io/docs/tasks/configure-pod-container/security-context/)
- [Pod Security Standards](https://kubernetes.io/docs/concepts/security/pod-security-standards/)
- [OPA Gatekeeper](https://open-policy-agent.github.io/gatekeeper/website/)
