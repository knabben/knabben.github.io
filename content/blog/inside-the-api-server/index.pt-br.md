+++
title = "Uma requisição, de ponta a ponta: por dentro do API server do Kubernetes"
description = "O que acontece com uma requisição no kube-apiserver, como estender a API e onde entra o provider do vSphere."
date = 2024-06-01

[taxonomies]
series = ["Kubernetes Under the Hood"]   # tags come from the English version, index.md
+++

Todo comando `kubectl`, todo controller e todo kubelet acaba falando com o mesmo componente: o API server. Neste post, começo pela arquitetura geral de um cluster, depois acompanho uma única requisição HTTP pelo kube-apiserver, passo pelas formas de estender a API e fecho com o cloud provider out-of-tree do vSphere, o controller que conecta um cluster à infraestrutura que está por baixo dele.

## Arquitetura do Kubernetes

O Kubernetes é composto por um orquestrador no control plane, o sistema central onde todos os workloads e data planes se conectam e trocam informações para definir seu estado interno, e, no data plane, por um runtime, componentes de gerenciamento do ciclo de vida dos containers e um proxy local de Services. O usuário interage diretamente com o API Server, que só existe no control plane, usando o cliente kubectl.

Os diagramas abaixo seguem o modelo C4, uma abordagem de diagramas de arquitetura que parte das abstrações, com notação enxuta e diferentes níveis de detalhe.

### Componentes do control plane

{% <devlab.diagram id="control-plane" label="Control plane" description="O API server no centro, com o etcd, o scheduler, o controller manager e o cloud controller manager"> %}
flowchart LR
  user([kubectl]) -->|HTTPS REST| api[API Server<br/>valida e configura objetos da API]
  api <-->|grava e busca| etcd[(etcd<br/>banco chave-valor)]
  sched[Scheduler<br/>associa Pods a Nodes] -->|watch e bind| api
  cm[Controller Manager<br/>loops de controle do core] -->|reconcilia| api
  ccm[Cloud Controller Manager<br/>loops específicos da nuvem] -->|reconcilia| api
  ccm -->|gerencia nodes, rotas, LBs| cloud[(Nuvem pública ou privada)]
{% </devlab.diagram> %}

O componente principal aqui é o **API Server**, consumido por todos os outros clientes e componentes para CREATE, UPDATE, DELETE, GET e LIST de objetos no cluster. Como detalho a seguir, o API Server executa muitas operações, tratamentos e validações na requisição antes de processá-la por completo, o que dá ao operador uma forma fácil de estender suas funcionalidades. Esse componente expõe uma fachada RESTful e é o front end do estado compartilhado do cluster. Quando o usuário interage com o *kubectl*, a ferramenta de linha de comando executa uma requisição HTTP para o control plane (API Server), seguindo um schema e caminhos definidos de acordo com os recursos buscados.

O **etcd** é um banco chave-valor distribuído e fortemente consistente, que oferece uma forma de armazenar dados em um sistema distribuído. O Kubernetes o usa nos bastidores, e ele permite ao administrador do cluster ter um control plane de alta disponibilidade em cenários de produção. Uma funcionalidade muito interessante é a operação de watch: graças a ela, o Kubernetes oferece notificações eficientes de mudanças na API. O etcd tem outros recursos úteis, como snapshot/backup e criptografia em repouso. Os dados do Kubernetes podem ser lidos diretamente por um cliente (com os certificados e a validação adequados); no exemplo, um objeto ConfigMap chamado kube-proxy é lido de uma instância do etcd que roda no control plane. Esse ConfigMap contém a configuração do componente kube-proxy:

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

O **scheduler** encontra um node disponível para alocar o Pod. A escolha do melhor node se baseia em duas operações: filtragem e pontuação. A filtragem encontra os nodes viáveis para o Pod, ou seja, os que têm os recursos disponíveis de acordo com os requests do Pod. A segunda fase pontua e ordena esses nodes para escolher o de maior nota.

O padrão controller é um design pattern bem conhecido e usado no Kubernetes. O controller acompanha pelo menos um tipo de recurso e reconcilia o sistema até que ele atinja o estado desejado, definido na especificação do objeto. As próximas seções se aprofundam nesses tipos de objeto. Por enquanto, basta entender que o **Controller Manager** é outro componente, que embute os loops principais dos objetos do Kubernetes. Alguns exemplos são os controllers de Deployment, Namespace e Endpoint.

O último componente é o **Cloud Controller Manager**, uma implementação de controllers específica para cada nuvem, com lógica de controle própria. Ele costuma cuidar de controllers como os de Node, Route e Service. Uma análise mais detalhada do vSphere Cloud Provider aparece no fim deste post.

### Componentes de workload

{% <devlab.diagram id="worker-node" label="Worker node" description="O Kubelet comanda o containerd pela CRI, e o kube-proxy escreve as regras locais dos Services"> %}
flowchart LR
  api[API Server]
  subgraph node[Node]
    kubelet[Kubelet<br/>agente de Pods do node] -->|CRI gRPC| ctrd[containerd<br/>runtime de alto nível]
    kp[kube-proxy<br/>proxy de Services] -->|regras iptables / nftables| rules[(regras locais de NAT)]
    ctrd --> c1[containers]
  end
  api -->|specs de Pods| kubelet
  api -->|Services, EndpointSlices| kp
{% </devlab.diagram> %}

O **Kubelet** é o principal componente do node. Depois que o Pod é agendado em um node, o node gerencia o ciclo de vida do workload localmente, usando um container runtime já configurado. O Kubelet faz a ponte entre o status do objeto Pod no API Server e o container runtime de alto nível. Com o Kubeadm, os nodes do control plane iniciam seus componentes usando static Pods e também rodam uma instância do Kubelet. Um taint padrão, definido na criação do node, evita que workloads indesejados sejam agendados ali.

O **kube-proxy** é o proxy de Services e roda em cada node. Ele acompanha os endpoints e Services do cluster e cria regras locais de encaminhamento e NAT que permitem acessar os Pods por meio de um IP virtual. O backend mais recente para a criação das regras é o *nftables*. A [série sobre o kube-proxy](@/blog/kube-proxy-clusterip/index.md) trata disso em detalhes.

O **containerd** é o container runtime. Ele roda os containers localmente e se comunica com o Kubelet pela Container Runtime Interface (CRI). O [primeiro post](@/blog/what-happens-when-a-pod-starts/index.pt-br.md) desta série trata dessa interface em detalhes.

Na maior parte do tempo, a conexão entre o Kubelet e o API Server é unidirecional: é sempre o Kubelet que se conecta ao endpoint, usando o arquivo de configuração de autenticação. Alguns comandos do kubectl são exceções a essa direção: *exec* e *logs*. Além disso, depois de um longo período usando o protocolo SPDY, já obsoleto, o SIG API Machinery aprovou a Kubernetes Enhancement Proposal 4006, que permite a transição do SPDY para WebSockets.

## O API Server

O API server é o núcleo do control plane do Kubernetes. Ele expõe uma API RESTful sobre HTTP/2 e permite que usuários finais a acessem com o kubectl, a CLI padrão, e que diferentes componentes internos se conectem ao serviço. O API Server é a entidade central de gerenciamento que armazena os dados no *etcd*, e é o único componente que se comunica com esse banco. É possível aumentar a verbosidade do kubectl e observar a requisição HTTP em si:

```bash
$ kubectl get pods -n kube-system -v=6
…
Round_trippers.go:553] GET https://10.1.1.1:6443/api/v1/namespaces/kube-system/pods?limit=500 200 OK in 14 milliseconds
NAME                            READY   STATUS    RESTARTS      AGE
antrea-agent-pw56x              2/2     Running   0             4d15h
coredns-7469df8d48-kzsvw        1/1     Running   0             4d15h
etcd-control-plane              1/1     Running   0             4d15h
```

O API Server permite operações sobre objetos customizados e do core do Kubernetes; essas operações são verbos HTTP comuns (POST, PUT, DELETE e GET), que aceitam e retornam, de preferência, payloads em JSON. Nesse contexto, *Kind* é o nome de um objeto persistente do sistema, com suas propriedades; já o *resource* representa uma entidade do sistema agrupada em coleções (listas) ou elementos individuais. O exemplo acima mostra uma lista de Pods em um namespace específico. Um *Group* da API é um conjunto exposto de recursos que pode ser versionado em um formato como *group/version*. Esses identificadores formam, juntos, um caminho HTTP único chamado Group Version Resource (GVR).

Outro conceito usado nas próximas seções é o Group Version Kind (GVK). A tradução entre um GVR (caminho da URL) e um Kind se chama REST Mapping e é usada por bibliotecas cliente como o client-go. O versionamento é outra parte essencial da API. Ele começa em *Alpha (ex.: v1alpha1)*; essa versão vem desativada por padrão para os tipos do sistema e precisa ser habilitada explicitamente no API server, já que ainda não tem maturidade e pode introduzir incompatibilidades. A versão *Beta (ex.: v1beta1)* também vem desativada por padrão no API Server. O componente já foi testado o suficiente para ser promovido em breve, mas ainda precisa dessa promoção para uso em produção, e novas versões podem introduzir incompatibilidades. O último nível é o *stable (ex.: v1)*, em que a versão final é mantida ao longo das diferentes versões do Kubernetes.

Vamos ver alguns exemplos de GVRs:

- O Kubernetes define o recurso ConfigMap no grupo core da API, na versão *v1*, no seguinte caminho HTTP: */api/v1/namespaces/default/configmaps*.
- Os recursos mais novos ficam em /apis/\<group\>/\<version\>/\<resource-name-plural\>, como o Deployment, no grupo Apps e na versão v1: */apis/apps/v1/namespaces/default/deployments*.

### Documentação

Dois comandos do kubectl ajudam a começar a explorar os recursos na documentação. O primeiro é o *api-resources*, que permite procurar os recursos existentes no cluster:

```bash
$ kubectl api-resources --api-group apps
NAME                  SHORTNAMES   APIVERSION   NAMESPACED   KIND
daemonsets            ds           apps/v1      true         DaemonSet
deployments           deploy       apps/v1      true         Deployment
replicasets           rs           apps/v1      true         ReplicaSet
statefulsets          sts          apps/v1      true         StatefulSet
```

O segundo é o subcomando *explain*, que mostra os detalhes de um recurso específico:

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

O Kubernetes tem dois mecanismos para publicar essas especificações da API, e ambos são úteis para a interoperabilidade automática. A ferramenta *kubectl* busca a especificação da API e a guarda em cache para habilitar o autocompletar da linha de comando e outros recursos. A API do Kubernetes é documentada oficialmente no padrão OpenAPI v3, no código-fonte do Kubernetes, em:

`kubernetes/kubernetes/api/openapi-spec/swagger.json`

Nesta versão, o arquivo swagger.json tem 3,1 MB e 82 mil linhas de JSON. A especificação pode ser encontrada em qualquer API Server, no endpoint /openapi/\[v2-v3\]. Uma versão renderizada da API, mais fácil de consultar, está disponível no site oficial (https://kubernetes.io/docs/reference/kubernetes-api/). As categorias definidas ali não existem no Kubernetes; são só uma questão de organização visual. Com a especificação em si, é possível obter todas as operações e códigos de status HTTP relacionados a um objeto.

A Discovery API tem uma lista de todos os GVRs suportados, o que facilita descobrir e aprender as APIs para uso posterior. Esse novo resumo usa a struct *APIGroupDiscoveryList* e é utilizado pelo subcomando *api-resources*. Uma requisição comum é chamada de unaggregated discovery, e as APIs são publicadas em todos os níveis, como no método agregado. As APIs agregadas podem ser acessadas passando o header HTTP *Accept* na requisição:

`application/json;g=apidiscovery.k8s.io;v=v2beta1;as=APIGroupDiscoveryList,application/json`

### O fluxo da requisição HTTP

{% <devlab.diagram id="request-flow" label="Caminho da requisição" description="Uma requisição HTTP pela cadeia de handlers, mux, admission, validação de schema, registry e etcd"> %}
flowchart LR
  req([Requisição HTTP]) --> chain[Cadeia de handlers<br/>WithAuthentication, WithAuthorization,<br/>WithAudit, WithMaxInFlightLimit]
  chain --> mux[HTTP mux<br/>rota para o handler]
  mux --> mut[Mutating admission<br/>inclui webhooks]
  mut --> schema[Validação do schema<br/>do objeto]
  schema --> val[Validating admission<br/>inclui webhooks]
  val --> reg[Object registry<br/>strategy e storage]
  reg <--> etcd[(etcd)]
  reg --> ser[SerializeObject<br/>JSON / protobuf] --> resp([Resposta HTTP])
{% </devlab.diagram> %}

A struct APIServerHandler guarda os diferentes *http.Handlers* usados pelo API server. Ela armazena uma cadeia de chamadas de "handlers" da requisição, definida diretamente no código da função *DefaultBuildHandlerChain*. Toda requisição HTTP ao API Server precisa passar por essa cadeia de verificações, comparável ao middleware de um servidor web. Entre elas estão *WithAuthorization* e *WithAuthentication*, para verificação de permissões; *WithAudit*, que registra logs de auditoria, se habilitado; WithCORS, que oferece Cross-Origin Resource Sharing; e WithMaxInFlightLimit, que limita o número de requisições.

O multiplexador de requisições HTTP (MUX) é um roteador que compara a URL de cada requisição com uma lista de padrões regex registrados e chama o handler do caminho correspondente. A biblioteca de mux usada desde o início do API Server é a *emicklei/go-restful*. Os handlers dos grupos padrão da API são iniciados em cada versão durante o bootstrap do API Server.

Admission controllers são controllers especiais embutidos no caminho da requisição para limitar as operações em um objeto, por validação ou mutação. Os operadores do cluster podem habilitar ou desabilitar esses admission controllers com a flag `--[enable|disable]-admission-plugins`. Consulte a documentação da sua versão para saber quais plugins vêm habilitados por padrão no API Server. Alguns exemplos: o *NamespaceExists* verifica se o namespace de uma operação existe e rejeita a requisição caso não exista. O TaintNodesByCondition aplica os taints NotReady e NoSchedule aos nodes recém-criados, para evitar que Pods cheguem a nodes que ainda estão iniciando.

A requisição usa o handler associado ao endpoint, que define a lógica do recurso. Isso é feito por um mecanismo chamado Strategy, depois que o GVR é registrado. O objeto extraído da requisição implementa as interfaces REST de CRUD, aplicando os valores padrão, a conversão e o processamento necessários ao objeto, além de interagir com o storage (*etcd*) para manipulá-lo.

A captura de tela abaixo mostra uma requisição ao API Server (feita pelo kubectl). O primeiro span marca a fase de autenticação; esse "middleware" é verificado rapidamente. Depois disso, o método Create (um POST) é chamado e, no último span, o SerializeObject devolve o JSON serializado como parte da saída. Outra observação importante é o span Create etcd3, com o span filho que executa a requisição de persistência no storage via gRPC.

{{ <site.figure src="images/trace-apiserver.png" alt="Trace no Jaeger de um POST ao API server: autenticação, Create, a transação no etcd e SerializeObject" /> }}

No exemplo, o Kubelet do node de workload criou um evento e fez uma requisição POST no GVR do recurso *events*, usando o namespace default; a publicação do evento com o verbo Create da API salva os dados no *etcd*, e o processo inteiro levou 4,53 milissegundos.

Habilitar tracing nos componentes do Kubernetes é um assunto à parte, tratado mais adiante nesta série.

### Padrões de extensão

O Kubernetes permite estender suas funcionalidades em vários pontos de entrada. Ele oferece interfaces para que fornecedores desenvolvam controllers e operators out-of-tree que se integram ao cluster e a sistemas externos. Do ponto de vista do API server, a extensão mais usada é o Custom Resource (CR), que é a base para construir novas APIs e controllers customizados. Outros mecanismos incluem os Dynamic Admission Controller Webhooks e a possibilidade de criar um API server customizado do zero.

O cliente oficial em Golang fica em *k8s.io/client-go*; a biblioteca é muito usada em todo o ecossistema do Kubernetes, e há clientes para várias outras linguagens de programação. O client-go é uma biblioteca de cliente HTTP comum e contém os verbos da API já definidos na seção acima. O pacote *kubernetes* contém o clientset para acessar os grupos do Kubernetes, e o *discovery* cuida da descoberta de APIs; a biblioteca é lançada no mesmo ritmo do Kubernetes. Nos bastidores, ela acessa *k8s.io/api*. Outra biblioteca essencial é a *k8s.io/apimachinery*, que define schemes, tipagem e pacotes genéricos de encode/decode; ela oferece estruturas genéricas como ObjectMeta e TypeMeta e operações de Options para gerenciar objetos de API no estilo do Kubernetes.

A biblioteca de API gera as structs e as definições de grupo da API do Kubernetes. O mapeamento de um GVK para um GVR é conhecido como REST Mapping. Veja abaixo um exemplo completo dessa camada de abstração, que busca os Deployments do namespace kube-system; use a flag *kubeconfig* para passar o arquivo de configuração do Kubernetes:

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

O Custom Resource fica no grupo apiextensions.k8s.io/v1. A versão v1 é usada para estender o Kubernetes e não é necessariamente inicializada junto com o cluster. Um controller customizado pode trabalhar com esses dados estruturados e tipados, oferecendo uma API declarativa; quando o CRD é criado, um componente chamado *apiextensions-apiserver* passa a tratar a requisição. Antes de criar o objeto em si, é preciso instalar um CustomResourceDefinition com o schema usado pelo custom resource.

Controllers customizados são feitos com um SDK bem conhecido, o Kubebuilder. Esse framework para construir APIs customizadas do Kubernetes (o operator-sdk o usa por baixo dos panos) oferece funcionalidades essenciais para o desenvolvimento de controllers, como conversão entre versões da API do Kubernetes, helpers de finalizers etc. O kit completo também traz ferramentas para criar recursos customizados da API e desenvolver webhooks. O Kubebuilder é construído sobre o *controller-runtime* e o *controller-tools*. No exemplo a seguir, começamos um projeto de controller para a Corp Beer.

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

Crie uma API definindo o group, a version e o Kind do objeto com a ferramenta de linha de comando:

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

O custom resource final, Batch, existe no grupo *brewery.corp.beer*, na versão v1. O BatchSpec gerado vem com valores vazios em spec por padrão, então é preciso adicionar novos campos a esse objeto. O exemplo abaixo mostra dois novos campos string (*category* e *color*) e um inteiro (*liters*), que podem ser preenchidos na criação do Custom Resource com o *kubectl*:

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

No passado, os cloud providers costumavam ficar integrados ao controller manager. Desde a versão 1.11, porém, o Kubernetes permite o desenvolvimento out-of-tree, com um processo cloud-controller-manager próprio para uma integração transparente com a nuvem. Os cloud providers facilitam o uso de ferramentas específicas da nuvem, como load balancers e máquinas virtuais (VMs). É possível rodar clusters em um determinado provider sem um cloud controller manager, mas a infraestrutura fornecida não fica totalmente integrada ao Kubernetes.

A primeira implementação do vSphere Cloud Provider in-tree foi na versão v1.3.0 do Kubernetes. Nessa versão, a biblioteca govmomi foi incorporada ao código-fonte principal. As implementações do Volume Plugin e do cloud provider foram adicionadas no mesmo pacote in-tree: *pkg/cloudprovider/provider/vsphere*. Isso permitiu que o cluster se conectasse à infraestrutura do vSphere para mapear informações sobre VMs, discos etc. de volta para as APIs do Kubernetes. Os componentes principais foram modificados para conhecer nativamente a conexão com o vCenter Server.

Com o código de todos os outros cloud providers no monorepo do Kubernetes, esperar o ciclo de lançamentos do Kubernetes para introduzir mudanças ou corrigir bugs atrasava bastante o desenvolvimento e a evolução desses providers. O SIG Cloud Provider iniciou, em dezembro de 2018, a *KEP 2395*, chamada Removing in-tree cloud providers, com a implementação da Cloud Provider Interface (CPI) lançada em setembro do mesmo ano. Ela permite desenvolver um novo Cloud Controller Manager para cada cloud provider, com total desacoplamento da lógica de interoperabilidade entre o Kubernetes e a infraestrutura, além da liberdade de um ciclo de lançamentos diferente para cada provider. Por um bom tempo, os plugins ficaram na pasta de staging legacy-cloud-providers, e era possível escolher entre as duas implementações até a migração final. O pacote inteiro e a implementação in-tree foram removidos na versão v1.31 do Kubernetes.

A Cloud Provider Interface (CPI) roda os loops de controle específicos da plataforma, reconciliando tanto os objetos da API do Kubernetes quanto o estado da infraestrutura. O trabalho para criar um novo Cloud Controller Manager (C-C-M) é acompanhado na KEP 2392, que dá a estrutura para desenvolver essa nova biblioteca de controller manager e ajuda a padronizar o comportamento dos C-C-Ms produzidos por cada cloud provider. A *cloudprovider.Interface* fica no repositório *k8s.io/cloud-provider* e é implementada assim:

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

O Cloud Provider vSphere mantém duas implementações, uma com suporte a paravirtualização e outra sem. Este post trata do segundo caso, e os procedimentos documentados aqui foram feitos para rodar no vSphere *sem* o Supervisor; a CPI exige o vSphere versão 6.7U3 ou posterior.

Estes são os loops de controle específicos que saíram do controller manager do Kubernetes:

- *Node controller* - responsável por atualizar o objeto Node com as informações da infraestrutura de nuvem. Ele busca os dados do host que roda na nuvem e fornece o identificador único do servidor, annotations e labels de localização, como zonas e regiões, além do hostname e do endereço IP. No Cloud Provider vSphere, os nodes ficam em cache na struct *vsphere.NodeManager*.
- *Service controller* - integra-se à infraestrutura para gerenciar componentes como load balancers, endereços IP e filtros de pacotes de rede. Como o vSphere não tem um mecanismo de load balancer, é possível integrá-lo ao VMware NSX-T para ter esse suporte.
- *Route controller* - responsável por criar e remover rotas estáticas; há uma integração disponível com o VMware NSX-T.

Para configurar o Cloud Provider, é preciso habilitar o Cloud Controller Manager externo. O API Server, o Controller Manager e o Kubelet precisam ter a flag `--cloud-provider=external`. Crie um ConfigMap com o arquivo de configuração e monte-o como volume no deployment vsphere-cloud-controller. No deployment, configure a flag `--cloud-config=/etc/cloud/vsphere.conf` para usar o arquivo montado. Veja a seguir um exemplo de configuração; o caminho depende do operador e pode variar entre instalações:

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

A Container Storage Interface é outro componente crucial desacoplado nesse processo e se conecta ao datastore do vSphere pela API do Cloud Native Storage (CNS).

### CPI com múltiplas zonas de disponibilidade

Para terminar, vamos ver uma implantação que usa a CPI com múltiplas zonas de disponibilidade. Multi-AZ é um conceito bem conhecido nas nuvens públicas, que garante alta disponibilidade e limites de isolamento de falhas para serviços e VMs. Na AWS, multi-AZ se refere a locais distintos dentro de uma região, projetados para ficarem isolados de falhas em outras zonas de disponibilidade. No vSphere e em ambientes on-premises, o data center pode ocupar vários prédios ou até uma única sala, e a "AZ" pode ser definida por racks de servidores, por exemplo.

A CPI pode distribuir os nodes em "zonas" e "regiões". Embora o vSphere não suporte nativamente o conceito de regiões ou zonas, o vSphere Cloud Provider permite configurar essas topologias nos seus clusters, conforme a necessidade, marcando as VMs no vSphere com as tags desejadas. Use o *govc* para definir as tags de região no data center e de zona em cada cluster, habilitando essa distribuição de topologia. Os labels da CPI já foram definidos no arquivo de configuração, e este exemplo mostra uma região com três zonas de disponibilidade:

```bash
$ govc tags.attach -c k8s-region us-east-1 /dc0
$ govc tags.attach -c k8s-zone us-east-1a /dc0/host/cluster0
$ govc tags.attach -c k8s-zone us-east-1b /dc0/host/cluster1
$ govc tags.attach -c k8s-zone us-east-1c /dc0/host/cluster2
```

Com as zonas habilitadas e marcadas com tags no vSphere, você pode definir a topologia preferida no seu cluster, configurando os labels *failure-domain.beta.kubernetes.io/zone* e *failure-domain.beta.kubernetes.io/region* no objeto Node. Isso precisa ser definido na criação do objeto Node; o Cluster API vSphere Provider faz essa configuração automaticamente pelo campo *failureDomain* da lista de objetos machine deployment (MD). Além dos labels e das tags, o CAPV exige a abstração de mais dois objetos, o *VSphereFailureDomain* e o *VSphereDeploymentZone*, do grupo *infrastructure.cluster.x-k8s.io*. O diagrama abaixo mostra a distribuição final das máquinas de control plane e worker nas três zonas.

{% <devlab.diagram id="multi-az" label="Zonas no vSphere" description="Uma tag de região no datacenter e uma tag de zona por cluster do vSphere, com as máquinas distribuídas entre as zonas"> %}
flowchart TB
  subgraph dc0["Datacenter dc0 · região us-east-1"]
    subgraph c0["cluster0 · zona us-east-1a"]
      cp0[control plane]
      md0[workers md-0]
    end
    subgraph c1["cluster1 · zona us-east-1b"]
      cp1[control plane]
      md1[workers md-1]
    end
    subgraph c2["cluster2 · zona us-east-1c"]
      cp2[control plane]
      md2[workers md-2]
    end
  end
{% </devlab.diagram> %}

## Resumo

- O Kubernetes se divide em um control plane (API server, etcd, scheduler, controller managers) e um data plane (kubelet, container runtime, kube-proxy).
- Toda requisição ao kube-apiserver passa por uma cadeia de handlers (autenticação, autorização, auditoria, limites de requisições), pelo mux, por admission, validação e object registry antes de chegar ao etcd.
- Custom resources, admission webhooks e API servers agregados estendem a API; client-go e Kubebuilder são as ferramentas mais comuns para construir sobre ela.
- Os cloud providers saíram do código principal: o cloud controller manager do vSphere implementa a cloud provider interface e suporta zonas e regiões por meio de tags do vSphere.

## Leitura complementar

- [Referência da API do Kubernetes](https://kubernetes.io/docs/reference/kubernetes-api/)
- [Documentação do Kubebuilder](https://book.kubebuilder.io/)
- [Cloud Provider vSphere](https://github.com/kubernetes/cloud-provider-vsphere)
- [O modelo C4](https://c4model.com/)
