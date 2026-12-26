+++
title = "Who are you? Kubernetes authentication with OIDC, Active Directory and Pinniped"
description = "Client certificates, OIDC with kubelogin, Pinniped with Active Directory, then RBAC and audit logs."
date = 2024-06-05

[taxonomies]
tags = ["kubernetes", "security", "authentication", "oidc", "pinniped"]
series = ["Kubernetes Under the Hood"]
+++

Kubernetes has no User object. It trusts whoever can prove an identity through one of its authenticators, and then asks RBAC what that identity may do. In this post, I go through how the API server authenticates a request, compare client certificates with OIDC tokens, federate clusters with Pinniped on top of Microsoft Active Directory, and close with RBAC and audit logs on both the Kubernetes and the Windows side. The examples use a lab domain, corp.beer.

## Authentication

Authentication is verifying a subject's identity (user, service, etc.) based on something you know, are, or have and can prove. Kubernetes clusters have two categories of subjects: human users who access the cluster typically via *kubectl*, Service Accounts used by machines, and Pods. One of the most challenging aspects of understanding Kubernetes authentication is that the project needs to provide a direct API to add a User object. Instead, users can present (when accessing any API-server resource) a certificate authenticated by the cluster *Certificate Authority*. Kubernetes reads the subject from the cert (*CN* field) and uses the RBAC system to analyze its permission aspects. The use of X.509 certificates, as stated in this scenario, is the most common authentication strategy.

All Kubernetes requests to the API server are processed by a chain of filters registered in the *DefaultBuildHandlerChain()* from [k8s.io/apiserver/pkg/server/config.go](http://k8s.io/apiserver/pkg/server/config.go) Kubernetes source code, focusing the Authentication steps these are the following filters:

```go
failedHandler = genericapifilters.WithFailedAuthenticationAudit(failedHandler, c.AuditBackend, c.AuditPolicyChecker)
handler = genericapifilters.WithAuthentication(handler, c.Authentication.Authenticator, failedHandler, c.Authentication.APIAudiences)
return handler
```

The Authenticator filter creates an HTTP handler that tries to authenticate the given request as a user and stores any such user found in the provided context for the request. On success, the "Authorization" header is removed from the request, and the *handler* is invoked to serve the request.  If authentication fails or returns an error, the *failedHandler* is used, and a 401 HTTP status response will be set. If the user does not authenticate himself, he is considered *anonymous* on Kubernetes and receives the username *system:anonymous* into the *system:unauthenticated* group. On newer clusters, this access is enabled by default. Kubernetes allows several other mechanisms of identity management and authentication strategies to be used in the API server:

- X.509 Client Certificates
- Bootstrap tokens
- Service account tokens
- OpenID Connect tokens
- Webhook Token Authentication
- Authentication Proxy

In the following subsections, we will examine these authentication alternatives, providing practical examples and a proper explanation of the most used ones.

### X.509 Client Certificates

To enable this option, you need to pass the file path of the client CA certificate as an argument to the API server configuration. The correct syntax for passing this file is *"--client-ca-file=/etc/kubernetes/pki/ca.crt"*. Usually, this can be found and changed in the control plane machine; the setting comes with a generated CA file in installations using *kubeadm*. The X.509 client certificate uses a well-known certificate format, allowing the API server to detect and validate the user's identity through a chain of trust; if a client certificate is presented and verified, the subject's common name (CN field) is used as the user name for the request. It is necessary to create a Certificate Signature Request (CSR) and have it accepted with manual validation by the cluster operator. From Kubernetes v1.22 the field *spec.signerName,* is required; in the example, *kubernetes.io/kube-apiserver-client*, signs a certificate honored as a client by the API Server. The example shows how the user *alice* is requesting a certificate signing from the cluster admin:

```bash
# Generate a 2048 bit private key
$ openssl genrsa -out alice.key 2048
$ openssl req -new -key alice.key -out alice.csr -subj "/CN=alice"
# Create the Certificate Signing Request
$ CSR=`base64 alice.csr | tr -d "\n"`; kubectl apply -f - <<EOF
apiVersion: certificates.k8s.io/v1
kind: CertificateSigningRequest
metadata:
  name: alice
spec:
  request: $CSR
  signerName: kubernetes.io/kube-apiserver-client
  expirationSeconds: 86400  # one day
  usages:
  - client auth
EOF
# Let the administrator approve it
$ kubectl certificate approve alice
# Extract and save the new certificate
$ kubectl get csr alice -o jsonpath='{.status.certificate}' \
 | base64 -d > alice.crt
# Alice can connect to the cluster
$ kubectl config set-credentials alice    \
 --client-key=alice.key            \
 --client-certificate=alice.crt   \
 --embed-certs=true
$ kubectl config set-context alice --cluster=<cluster> --user=alice
$ kubectl config use-context alice
```

As observed in the steps below, adding and managing multiple users and groups is arduous. Let's examine another more accessible option for a centralized idP with OIDC tokens.

### OpenID Connect Tokens

OAuth 2.0 is a delegation protocol that generates tokens instead of giving the user credentials directly to the third-party application or managing certificates directly. Well-known companies and their products widely use this authentication method as a more secure way of authentication. The OpenID Connect specification is another interoperable authentication protocol based on the OAuth 2.0 framework. It simplifies the way to verify the identity of users based on the Authentication performed by an Authorization Server to obtain the user profile in a RESTFul manner; due to this simplification, it became prevalent and is one of the authentication strategies available on Kubernetes.

The truth is that the OpenID Connect (OIDC) is a framework (for Authentication) built to exist on top of the OAuth 2.0 framework (for Authorization). Kubernetes allows you to use the OIDC as an Identity framework; this layer gives back a JSON Web Token (JWT), specifically an ID Token called *id\_token,* with well-known fields, such as the user’s email, for identification known as *claims*. This JWT token is sent via *kubectl* to the API server, which authenticates and authorizes the user.

The API server is a JWT authenticator; it does not know how to execute the OIDC authentication flow in the provider and expects the token to be already generated. In the example, the *int128/kubelogin* kubectl plugin is used, as detailed in the diagram below. This setup is using the OIDC Authorization Code Flow. The public discovery endpoint */.well-known/openid-configuration* in the OIDC issuers contains all the information required for the plugin to start the OIDC flow. This setup presumes the user already has a native OIDC application setup and won’t go into details on how to do this on Okta. The only requirement is to set the Sign-in redirect URIs and Sign-out redirect URIs to  *http://localhost:8000*, for the complete authentication flow of the plugin.

{% <devlab.diagram id="oidc-flow" label="OIDC login with kubelogin" description="kubectl calls kubelogin, which runs the authorization code flow and passes the ID token to the API server"> %}
sequenceDiagram
  participant K as kubectl
  participant L as kubelogin
  participant P as OIDC provider
  participant A as API server
  K->>L: call the oidc-login plugin
  L->>P: authorization code flow (browser)
  P-->>L: id_token, access_token
  L-->>K: token
  K->>A: request with the JWT bearer token
  A->>A: verify JWT claims, then authorize
  A-->>K: response
{% </devlab.diagram> %}

Set up the OIDC authentication workflow with the email extra scope:

```bash
$ kubectl oidc-login setup       \
 --oidc-extra-scope=email       \
 --oidc-issuer-url=https://<your-okta-domain>.okta.com  \
 --oidc-client-id=<oidc-client-id>
```

The browser opens an Okta session for user authentication. The last step is configuring the API server to handle the JWT token under the  */etc/kubernetes/manifests/kube-apiserver.yaml* manifest appends these values:

```
--oidc-issuer-url=https://<your-okta-domain>.okta.com
--oidc-client-id=<oidc-client-id>
--oidc-username-claim=email
--oidc-groups-claim=groups
```

Set the *kubeconfig* always to use the Okta user credentials, and run the following command (observe the user is authenticated and the error is related to lack of permission; more on this in a later topic):

```bash
$ kubectl config set-credentials okta       \
 --exec-api-version=client.authentication.k8s.io/v1beta1   \
     --exec-command=kubectl         \
     --exec-arg=oidc-login         \
     --exec-arg=get-token         \
     --exec-arg=--oidc-issuer-url=https://<your-okta-domain>.okta.com \
     --exec-arg=--oidc-client-id=<oidc-client-id>
$ kubectl config set-context --current --user=okta
$ kubectl get nodes
```

Error from server (Forbidden): pods is forbidden: User "alice@corp.beer" cannot list resource "pods" in API group "" in the namespace "default"

A claim is an attribute assertion made by someone who asserts a particular person possesses particular attributes. From the most important, *iss*: Is the issuer of the ID Token, passed via a URL, *email*: Extra scope, used later by Kubernetes as the user identifier, *aud:* Client ID of the OIDC provider, *exp:* An expiration date of this JWT token, *iat*: A date this token was issued, *sub*: In this case a globally unique id. In the JWT *id\_token,* we do have the following:

```json
{
  "sub": "<user-id>",
  "email": "alice@corp.beer",
  "ver": 1,
  "iss": "https://<your-okta-domain>.okta.com",
  "aud": "<oidc-client-id>",
  "iat": 1714044383,
  "exp": 1714047983,
  "jti": "ID.<token-id>",
  "amr": [
    "pwd"
  ],
  "idp": "<idp-id>",
  "nonce": "<nonce>",
  "auth_time": 1714042850,
  "at_hash": "<hash>"
}
```

Kubernetes lacks built-in OpenID Identity Providers. Therefore, it’s possible to integrate external and public OIDC Identity Providers or use your idP in air-gapped environments. This setup works fine most of the time, but what happens if you need to connect to multiple idPs or want to reuse the configured idP schema in another Kubernetes cluster?

## Federated authenticated clusters

As already explained, access management is crucial in various parts of the infrastructure to ensure security and verify the identities of system users. Modern access management, often called Identity and Access Management (IdM), uses the concept of identity to solve computer and user management problems. Cluster administrators can assign identities to services or individuals within an organization. These identities are later used for authentication, confirming that the service is as it claims. They are also used for authorization, determining if the service has permission to access the requested resource.

The system implementing these concepts needs the following:

- Store the identity information for users and services in a directory
- Tools to manage these identities
- Management of privileged services with proper policies and workflows
- A subsystem for auditing

Another important concept for modern IdM systems is the single sign-on capability. This centralized access control method allows a subject to be authenticated only once in the system and reuse the same access multiple times across the project. This brings us to Federated authentication; at this point, the user is not only signed with SSO but has access to other organizations' resources under the same federated domain. Being the federation defined in X.1250 as “an association compromising any number of service providers and identity providers.”

The Pinniped project is a powerful solution for federated authentication and identity recognition across Kubernetes clusters and even allows multiple identity providers to be sources. It is a crucial functionality because Kubernetes only supports a single identity provider in its configuration options; by acting as an OIDC aggregator, Pinniped offers unparalleled flexibility and control over authentication in Kubernetes. With Pinniped, it is possible to configure a Federated domain on an on-premise setup using Active Directory, effectively emulating sites in different locations. The following sections will deep dive into the setup of such a scenario.

### Active Directory

Microsoft Active Directory is a well-known centralized implementation solution for Identity Management, enabling system administrators to manage enterprise resources from a central directory service with support for multiple sites and distributed architectures. Developed by Microsoft for Windows domain networks, it has been around for about 24 years, first released in the Windows 2000 Server Edition. Although Active Directory is not a complete Identity Access Management (IAM) system, it has strong IAM characteristics. Azure has led the delivery of Identity as a Service (IDaaS) so far; check the cloud-provider resources for more information. This section only focuses on the local installation of the on-premises service known as Active Directory Domain Services.

A directory service is a hierarchical structure that holds information about objects (containers and non-containers, also known as leaf nodes) on a tree data structure. With their structured relationships, these objects build a *domain* with unique characteristics, boundaries, and allocated resources; they can apply specific policies to the objects inside.  If the company has subdomains or other separations by sites or regions, it’s possible to create a *domain tree* to adapt them; a domain tree is a collection of domains that reflects the organization’s structure. The child domain is also called a subdomain. The last grouping on Active Directory has “forests,” which comprise one or more domains and domain trees. The creation of the first domain initiates a forest, known as the forest root domain. Organizational Units (OU) are subgroups or sub-organizations within a domain, similar to a business unit. They allow an extensive hierarchy of containers and objects, as the domain can apply specific policy groups to objects in the OU.

For each new object created, globally unique identifiers such as GUID and security identifiers such as SID are set. The Distinguished names (DN) define a unique path for an object and are easier to remember than GUIDs.

The AD schema implements the Lightweight Directory Access Protocol (LDAP) v3, where many attributes are allowed to exist as part of the distinguished name; as a few examples, we have *commonName* (CN), *domainComponent* (DC), *userid* (UID). Another essential concept is the domain controller, a server that responds to security authentication requests within the Windows domain. Deploying a domain controller creates a default OU structure to segment the most common object types, such as users, computers, and domain controllers. Verifying and copying the group policies from the default OU before deleting and replacing them with a custom OU is recommended.

The Active Directory server has multiple roles available. The one we are using is the Domain Services. The Federation Services can be used for SSO and federated authentication using SAML across different AD controllers. Still, at this time, neither Kubernetes nor any open-source identity provider supports them. These are the roles available:

- Active Directory Domain Services
- Active Directory Federation Services
- Active Directory Lightweight Directory Services
- Active Directory Rights Management Services
- Active Directory Certificate Service

The first step is to install the ADDS role and promote the server to a domain controller. This can be done via the graphical interface (GUI) configuration wizard or the *Install-ADDSForest* Powershell cmdlet, as follows:

```powershell
Install-WindowsFeature -Name AD-Domain-Services -IncludeManagementTools
Import-Module ADDSDeployment
Install-ADDSForest `
-DomainName "corp.beer" `
-DomainNetbiosName "windows" `
-ForestMode "7" `
-DomainMode "7" `
-CreateDnsDelegation:$false `
-NoRebootOnCompletion:$true `
-InstallDns:$true `
-Force:$true
```

There won't be another domain controller in this scenario, so ensure you have a dedicated IP address for the virtual machine. To check everything is working after the installation, run via Powershell:

```powershell
PS C:\Users\Administrator> Get-Service adws,kdc,netlogon,dns,certsvc
Status   Name               DisplayName
------   ----               -----------
Running  adws               Active Directory Web Services
Running  CertSvc            Active Directory Certificate Services
Running  dns                DNS Server
Running  kdc                Kerberos Key Distribution Center
Running  Netlogon           netlogon
```

Now, check the AD domain controller configuration:

```powershell
PS C:\Users\Administrator> Get-ADDomainController
ComputerObjectDN           : CN=WINDOWS,OU=Domain Controllers,DC=corp,DC=beer
DefaultPartition           : DC=corp,DC=beer
Domain                     : corp.beer
Enabled                    : True
Forest                     : corp.beer
HostName                   : windows.corp.beer
InvocationId               : 5e7b83d1-032a-4c8e-8a20-5f485ba80b46
IPv4Address                : 192.0.2.10
```

Use the Windows Directory Administrative Center to start setting up the structure of Users, groups, and Organizational Units. The entire procedure will not be covered here; in this example, the DN used is *CN=Bob Pale,OU=Users,OU=Developers,DC=corp,DC=beer*. The diagram below shows the structure for the corp.beer domain.

{% <devlab.diagram id="ad-tree" label="Directory tree" description="The corp.beer domain with Sales and Developers organizational units and one user in each"> %}
flowchart TB
  root["DC=corp,DC=beer"] --> sales["OU=Sales"]
  root --> dev["OU=Developers"]
  sales --> su["OU=Users"] --> alice["CN=Alice IPA"]
  dev --> du["OU=Users"] --> bob["CN=Bob Pale"]
{% </devlab.diagram> %}

A few essential points about security: utilize the Active Directory Certificate Services roles and ensure your Windows Server is serving TLS \>=1.2. Only connect via Secure LDAP on port TCP 636. Windows will send an RST packet without further details if the certificate service is not installed. To test it, use the command ldp.exe in the host. If you have a self-signed certificate, it is essential to export the Root CA, and this is used for client trust in the next section; this step is required. To execute the operation on the Windows 2022 Server, go into *Console Root \> Certificate Authority (Local) -\> \<Domain\> -\> Issued Certificates*; in the right panel, open the existent CA and copy to a file exporting to Base-64 encoded X.509.

{{ <site.figure src="images/ad-ca-export.png" alt="Exporting the domain controller certificate from the Certification Authority console as Base-64 encoded X.509" /> }}

User expiration is only allowed via Active Directory, and external client logout is not supported. To overcome this, a few Group Policies can be created. The first is to decrease the lifetime of the Kerberos Ticket-Granting-Ticket, clean up the session using the New-ADAuthenticationPolicy cmdlet with the -UserTGTLifetimeMins option, and apply it to the objects later. Creating another policy enforcing the minimum password age is essential, forcing users to renew it after a specific period. This can be done with the *New-ADFineGrainedPasswordPolicy* cmdlet.

### User authentication with Pinniped

At this point, the Active Directory is running, and to glue it on Kubernetes requires a 3rd party project. As can be seen, Kubernetes does not offer a built-in iDP. Pinniped is a VMware project that allows users to access multiple clusters from a centralized controller; it is composed mainly of three components:

1.  Pinniped Supervisor is an OIDC server that allows users to authenticate with external IDPs (in this example, Active Directory). Based on the user information from the iDP, it issues its federation ID token to be passed to other clusters.

2.  Pinniped Concierge is a credential exchange API that takes a credential from an identity source (Pinniped Supervisor) as input and authenticates the user via that credential.

3.  Pinniped is a command line tool for managing credentials and *kubeconfig*; this is a replacement for the oidc-login plugin)

In the following diagram, it is possible to perceive users will authenticate with the Supervisor's help in the Active Directory and confirm their identity; this process will issue internal tokens shared with the Concierge component via the OIDC, as we are going to see in the configurations the Concierge has the Supervisor as the OIDC issuer.

{% <devlab.diagram id="pinniped-flow" label="Pinniped login" description="The Pinniped CLI logs in through the Supervisor, which binds the user against Active Directory over LDAPS and returns a cluster-specific token the Concierge accepts"> %}
sequenceDiagram
  participant C as pinniped CLI (kubectl)
  participant S as Supervisor
  participant AD as Active Directory (LDAPS)
  participant Co as Concierge
  C->>S: start a federated login
  S->>S: find the FederationDomain for the issuer
  S->>AD: search and bind the user
  alt invalid credentials
    AD-->>S: bind fails
    S-->>C: auth failed
  else valid
    AD-->>S: user and groups
    S-->>C: cluster-specific ID token
    C->>Co: TokenCredentialRequest (cluster ID token)
    Co-->>C: cluster credential
    C->>Co: kubectl get pods
  end
{% </devlab.diagram> %}

This post uses Pinniped v0.29.0. The first step is to install the pinniped Concierge and the Supervisor using *kapp*. It’s possible to change values like the number of replicas per deployment and log level for debugging:

```bash
$ kapp deploy --app pinniped-concierge --file \
 https://get.pinniped.dev/v0.29.0/install-pinniped-concierge.yaml
$ kapp deploy --app pinniped-supervisor --file \
 https://get.pinniped.dev/v0.29.0/install-pinniped-supervisor.yaml
```

Having both components running in the CAPV cluster, configure the Supervisor as an OIDC issuer; this requires a Load Balancer (with TLS) or an Ingress. When using a self-signed certificate in the Supervisor, it is necessary to save the root CA.

The external load balancer is used as a DNS register *issuer.corp.beer*, which will be the CN of the certificate and the subjectAltName via the addtext parameter of the OpenSSL command. Next, create the secret used by the Supervisor.

```bash
$ openssl req -x509 -newkey rsa:4096 -sha256 -days 365 \
  -nodes -keyout server.key -out server.crt \
  -subj "/CN=issuer.corp.beer" \
  -addext "subjectAltName=DNS:issuer.corp.beer" \
  -CA ca-cert.pem -CAkey ca-key.pem
$ kubectl create secret -n pinniped-supervisor \
 tls credentials --key server.key --cert server.crt
```

The certificate is used under the FederationDomain object to access a set of clusters for users under specific identity providers. Users can authenticate into clusters by trusting the FederationDomain, which provides authentication isolation and segmentation. A unique issuer string can maintain multiple Federation Domains in a single Supervisor, and transformation pipelines and policies can be applied to these cases. When configuring the first FederationDomain, there will only be idP, the Active Directory one.

```yaml
apiVersion: config.supervisor.pinniped.dev/v1alpha1
kind: FederationDomain
metadata:
  name: corpbeerdomain
  namespace: pinniped-supervisor
spec:
  identityProviders:
  - displayName: AD
    objectRef:
      apiGroup: idp.supervisor.pinniped.dev
      kind: ActiveDirectoryIdentityProvider
      name: ad-idp
  issuer: https://issuer.corp.beer
  tls:
    secretName: credentials
```

The secrets are a TLS type created from the certificates generated before, and the issuer is a resolvable DNS (can be internal) pointing to the LoadBalancer or Ingress, now create the *ActiveDirectoryIdentityProvider* in the *pinniped-supervisor* namespace and the secret with the AD credentials:

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: active-directory-bind-account
  namespace: pinniped-supervisor
type: kubernetes.io/basic-auth
stringData:
  username: "cn=Administrator,cn=Users,DC=corp,DC=beer"
  password: "<bind-account-password>"
---
apiVersion: idp.supervisor.pinniped.dev/v1alpha1
kind: ActiveDirectoryIdentityProvider
metadata:
  name: ad-idp
  namespace: pinniped-supervisor
spec:
  bind:
    secretName: active-directory-bind-account
  host: windows.corp.beer:636
  tls:
    certificateAuthorityData: LS0t…Qo=
  userSearch:
    attributes:
      uid: objectGUID
      username: givenName
    base: OU=Users,OU=Developers,DC=corp,DC=beer
```

The bind configuration is made using the secret credentials from the fields. The Active Directory node holds the *windows.corp.beer* hostname; only TLS and SLDAP are available. *tls.certificateAuthorityData* holds the Root CA extracted from the Windows AD before, paste the file and encode with ***cat server.crt | base64 -w0*****.** The last field is userSearch, where we define the username as the givenName CN attribute and the base DN as only the Users under the Developers Organization Unit. It’s possible to create much more complex queries using the *filters* field. After applying the objects, we have a running OIDC server backed by an Active Directory idP. The missing piece of this puzzle is to use Concierge on a new cluster (or even the one with the Supervisor if necessary) to run the authentication.

Let’s say the Supervisor is installed in the CAPI management cluster, and users will authenticate under the Workload Cluster; it’s required to install only the Concierge piece in the workload cluster, apply the following *JWTAuthenticator,*  and make sure the audience is unique for each cluster.

```yaml
apiVersion: authentication.concierge.pinniped.dev/v1alpha1
kind: JWTAuthenticator
metadata:
  name: jwt-authenticator
spec:
  audience: audwl1cluster
  issuer: https://issuer.corp.beer
  tls:
    certificateAuthorityData: LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS
```

In the workload cluster context, run *pinniped get kubeconfig* to generate a new *Kubeconfig* file that can be used and shared with the developers. The tokens expire daily, and developers will be asked to log in the first time a request happens or when the access expires. In this example, Bob tries to access the cluster.

```bash
$ kubectl get pods
Log in to AD
Username: Bob
Password:
Error from server (Forbidden): pods is forbidden: User "Bob" cannot list resource "pods" in API group "" in the namespace "default"
```

To force a client-side log-out, clean up the `${HOME}/.config/pinniped` folder.

## Authorization

The other important aspect of securing identity is authorizing the user to access specific resources. This is something internally for Kubernetes. The idP, in this case, will provide only the authentication aspects. In this section, we are covering only the Kubernetes authorization in terms of existing APIs and resources. External policy engines are covered in the [Pod security post](@/blog/pod-security-and-policy-engines/index.md).

On Kubernetes, the API evaluates all the request attributes on a set of pre-defined authorization objects, allowing or denying the request; as observed in the previous examples, Bob does not have access to List Pods in the current namespace. How can we give him this permission?

### RBAC Permissions

Role base access Permissions exist as a built-in mechanism of Kubernetes,  and are defined as a group of objects as follows:

- A Role sets permissions within a specific namespace, and its namespace must be specified.
- ClusterRole is a non-namespaced resource with broader actions. These differences should be considered when using either.
- RoleBinding and ClusterRoleBinding grant the permissions defined in the role to a user or group of users.

Let's see in practice how to add this permission:

```bash
# Create a role allowing Pods to be read in a namespace (default)
$ kubectl create role podsreader --verb=get,list --resource=pods
# Create the Rolebinding between the Role and Bob
$ kubectl create rolebinding readerbinding \
 --role podsreader \
 --user Bob
# Check the Permission exists for the ServiceAccount
$ kubectl who-can get pods
ROLEBINDING     NAMESPACE  SUBJECT  TYPE  SA-NAMESPACE
readerbinding   default    Bob      User
# Check using the default auth subcommand
$ kubectl auth can-i get pods --as Bob
yes
```

These subjects can be users, groups, or service accounts. Additionally, each role can hold one or more subjects; the Roles are set by HTTP Verbs (POST, GET, PATCH, etc). This is based on the action the user is trying to achieve. In our example, we allow GET (get for individual resources, list for collections of objects) and the resource pods in the default namespace.

## Auditing

Auditing chronological events for critical parts of the system is a good practice in the long term; this helps understand the scenarios and the components affected in case of threats. A security event audit aims to detect and respond to security incidents as quickly as possible to minimize damage or loss. The audit helps organizations maintain the security of their information systems and data by providing insights into potential security breaches and allowing them to take appropriate action to address these issues.

### Kubernetes Events

Kubernetes has a mechanism to log events in the cluster with details of who and when they were triggered. It has four stages:

1.  RequestReceived - The stage for events generated when the audit handler receives the request

2.  ResponseStarted - Once the response headers are sent, but before the response body is sent.

3.  ResponseComplete - The response body has been completed, and no more bytes will be sent.

4.  Panic - Events generated when a panic occurs.

And four levels:

1.  None - don’t log events that match this rule.

2.  Metadata - log request metadata (requesting user, timestamp, resource, verb, etc.) but not request or response body.

3.  Request - log event metadata and request body but no response body.

4.  RequestResponse - log event metadata, request, and response bodies.

It’s possible to start the API server with the following parameters and enable the Log Backend; all content is dumped as a JSON record in the file, and webhooks can be configured to offload the logs. Don’t forget to mount the volumes in the API server specification for both folders:

```yaml
# kube-apiserver flags
  - --audit-policy-file=/etc/kubernetes/audit-policy.yaml
  - --audit-log-path=/var/log/kubernetes/audit/audit.log
```

The audit policy file below logs every request at the Metadata level:

```yaml
apiVersion: audit.k8s.io/v1
kind: Policy
rules:
- level: Metadata
```

And GET the audit event of the user trying to fetch a not allowed resource, in this case, list the pods in the *kube-system* namespace:

```json
{
  "kind": "Event",
  "apiVersion": "audit.k8s.io/v1",
  "level": "Metadata",
  "auditID": "e86175fc-2eee-4600-9aab-4e20e97b88b9",
  "requestURI": "/api/v1/namespaces/kube-system/pods?limit=500",
  "verb": "list",
  "user": {
    "username": "Bob",
    "groups": [
      "developers@corp.beer",
      "system:authenticated"
    ]
  },
  "responseStatus": {
    "metadata": {},
    "status": "Failure",
    "message": "pods is forbidden: User \"Bob\" cannot list resource \"pods\" in API group \"\" in the namespace \"kube-system\"",
    "reason": "Forbidden",
    "code": 403
  }
}
```

Unfortunately, failures to authenticate users are more complicated using this mechanism since there’s no concept of a user, and logs related to requests exist under the resource with an already identified user. This means the layer must exist on Pinniped. The proposal has already accepted *1141 Audit Logging* but has not yet been implemented in this version.

One way to log in is to enable the DEBUG level and offload the logs from the server, and offloading logs is covered in the observability post in this series. It will present a failure log like:

```json
{
  "level": "debug",
  "timestamp": "2024-04-27T21:28:52.755974Z",
  "caller": "upstreamldap.go:634$upstreamldap.(*Provider).searchAndBindUser",
 "message": "error binding for user (if this is not the expected dn for this username, please check the user search configuration)",
 "error": "LDAP Result Code 49 \"Invalid Credentials\": 80090308: LdapErr: DSID-0C09050E, comment: AcceptSecurityContext error, data 52e, v4f7c\u0000",
  "upstreamName": "ad-idp",
  "username": "bob",
  "dn": "CN=Bob Pale,OU=Users,OU=Developers,DC=corp,DC=beer"
}
```

### Windows Events

All events (including user login failures and successes) can be followed on the Windows side and in the Active Directory in *Event Views -\> Windows Logs -\> Security*. Audit Failures have Event ID 4625. The Further Reading section contains necessary resources worth reading if you manage Active Directory in production.

{{ <site.figure src="images/windows-events.png" alt="Windows Event Viewer showing a failed logon, event 4625, for the user bob in the CORP domain" /> }}

## Summary

- Kubernetes authenticates every request in the API server handler chain; there is no User object, only identities proven by an authenticator.
- Client certificates work, but they are hard to manage at scale; OIDC moves identity to a central provider and gives the API server a JWT to verify.
- Pinniped federates authentication across clusters and can use Active Directory over LDAPS as its identity source.
- RBAC decides what an authenticated user can do, and audit logs on both Kubernetes and Windows record who did what.

## Further reading

- [Kubernetes authentication](https://kubernetes.io/docs/reference/access-authn-authz/authentication/)
- [kubelogin](https://github.com/int128/kubelogin)
- [Pinniped documentation](https://pinniped.dev/docs/)
- [Kubernetes auditing](https://kubernetes.io/docs/tasks/debug/debug-cluster/audit/)
