+++
title = "Como o Cluster API cria clusters Kubernetes em um provider de infraestrutura"
description = "O que acontece dentro do provider de infraestrutura quando você cria um cluster."
date = 2024-06-03

[taxonomies]
series = ["Kubernetes Under the Hood"]   # tags come from the English version, index.md
+++

O cloud provider do vSphere informa ao Kubernetes sobre os nodes em que ele roda, mas alguém ainda precisa criar, atualizar e remover esses nodes. O Cluster API faz isso com uma API declarativa, no estilo do Kubernetes. Neste post, passo pela arquitetura do projeto e seus providers, construo um template de node com o image-builder, crio um cluster de workload com o clusterctl, exploro os contratos que o provider do vSphere (CAPV) implementa, monto um ciclo de desenvolvimento com Tilt e Delve e termino com ClusterResourceSet e ClusterClass.

## O projeto Cluster API

O Cluster API é um subprojeto do SIG Cluster Lifecycle. Como diz o seu charter, o objetivo é simplificar a criação, a configuração, o upgrade, o downgrade e a remoção de clusters Kubernetes e seus componentes. O operador consegue tudo isso usando as ferramentas desenvolvidas pelo projeto, apoiando-se em APIs portáveis e aproveitando a experiência de administração de clusters. Em termos simples, o subprojeto se concentra em oferecer uma API declarativa baseada no Kubernetes, com ferramentas, controllers e padrões para gerenciar com facilidade o ciclo de vida de vários clusters na infraestrutura. Com seus providers, o projeto reconcilia componentes como máquinas virtuais, redes virtuais e load balancers na API de abstração, gerenciando-os como objetos do Kubernetes e automatizando por completo muitas das peças necessárias para montar o cluster na nuvem.

O projeto busca simplificar a configuração de vários clusters Kubernetes na nuvem, padronizando a instalação e resolvendo questões de configuração. Dada a complexidade e as muitas opções disponíveis hoje para os componentes do Kubernetes, os objetivos do projeto incluem funcionar tanto on-premises quanto em nuvens públicas, reutilizar e integrar o ecossistema de nuvem do Kubernetes em vez de duplicar funcionalidades entre os projetos e, o mais importante, usar a API do Kubernetes para gerenciar clusters na infraestrutura de forma declarativa. O lema do projeto, destacado no manifesto da documentação, explica a expressão "Kubernetes all the way down": o estado desejado do cluster é definido com APIs declarativas do Kubernetes, e controllers garantem que o estado desejado e o atual continuem consistentes durante todo o ciclo de vida desses clusters.

O Cluster API depende de outro projeto, o Kubeadm, que usa boas práticas e configurações padrão sensatas para fazer o bootstrap de um cluster Kubernetes do zero. O Kubeadm é uma ferramenta que outros sistemas podem usar para inicializar um control plane (instalando todos os seus componentes) em um node e juntar workers a esse control plane. É a ferramenta de bootstrap padrão do CAPI e de outros projetos, como *Minikube* e *kind*.

### Arquitetura e conceitos

O projeto Cluster API trabalha com dois tipos principais de clusters. O primeiro é o *cluster de gerenciamento* (management cluster), responsável por gerenciar o ciclo de vida do segundo, os *clusters de workload* (workload clusters). O cluster de gerenciamento contém os controllers de todos os providers e os Custom Resources necessários para criar os novos clusters. Os *clusters de workload* rodam em um cloud provider definido previamente, especificado na criação do cluster, e são gerenciados por um único *cluster de gerenciamento*. Desenvolvedores e outros times devem usar diretamente os clusters de workload quando precisarem de um cluster Kubernetes. Vale notar que os dois tipos têm nodes de control plane e de workload, definidos como custom resources flexíveis no contexto do Cluster API.

{% <devlab.diagram id="capi-providers" label="Providers do Cluster API" description="Um cluster de gerenciamento roda os providers core, de infraestrutura, de bootstrap e de control plane, que criam clusters de workload no vSphere, no Azure ou na AWS"> %}
flowchart LR
  subgraph mgmt[Cluster de gerenciamento]
    core[Core provider do Cluster API]
    infra[Provider de infraestrutura]
    boot[Provider de bootstrap]
    cpp[Provider de control plane]
  end
  subgraph wl[Clusters criados]
    vs[vSphere]
    az[Azure]
    aws[AWS]
  end
  infra -->|1 : n| vs
  infra --> az
  infra --> aws
{% </devlab.diagram> %}

No início, os providers do Cluster API eram pensados apenas como providers de infraestrutura; hoje, provider é qualquer controller que ofereça funcionalidades ao cluster de gerenciamento. O diagrama acima dá uma visão geral da integração entre os componentes e da arquitetura; a seguir, detalho cada um desses providers.

O **Provider Cluster API (cluster-api)**, ou **Core Provider**, implementa os controllers principais. O controller do CAPI gerencia os recursos Cluster, ClusterClass, ClusterResourceSet, Machine, MachineDeployment e MachineSet. Um resumo rápido dos objetos: o *Cluster* representa o estado dos clusters de workload e de gerenciamento; ele tem definições essenciais da topologia (variáveis, ClusterClass usada, workers etc.) e as relações com os objetos de infraestrutura. A ClusterClass é o template usado para criar essas topologias gerenciadas, que depois são reutilizadas pelo objeto Cluster. Ela define patches e mudanças aplicados aos objetos principais no bootstrap de um novo cluster. Esse controller gerencia as definições de Machine, como a configuração do Kubeadm e a relação com a máquina do provider de infraestrutura. O MachineSet é dono dos objetos Machine e mantém uma quantidade estável deles, com base no estado inicial definido; ele é parecido com um ReplicaSet. Mais adiante, trago mais informações sobre os objetos principais.

O **Provider de bootstrap (bootstrap-kubeadm)** é o controller responsável por converter um servidor comum (Windows ou Linux) em um node do Kubernetes. Normalmente, isso envolve fornecer todos os metadados e executar uma única vez a configuração inicial do node, via cloud-init. No vSphere, o Cluster API bootstrap provider Kubeadm (CABPK) converte a máquina em um node de control plane ou de workload. Esse controller gerencia os objetos KubeadmConfig e KubeadmConfigTemplate.

O **Provider de control plane (control-plane-kubeadm)** é responsável por criar e inicializar os nodes do control plane e gerenciar os objetos KubeadmControlPlane e KubeadmControlPlaneTemplate. Como esses nodes rodam os componentes críticos do cluster, evite rodar workloads no control plane, para que não haja disputa de recursos com os workloads comuns. O provider de control plane também gerencia os upgrades das máquinas do control plane, seus objetos *Machine* e o kubeconfig de admin usado pelo operador do cluster.

Os **Providers de infraestrutura (infrastructure-vsphere)** interagem diretamente com a infraestrutura da nuvem (AWS, Google, VMware, Azure) para fornecer os recursos computacionais necessários para rodar um cluster Kubernetes naquela nuvem. O Cluster API define as especificações dos providers de infraestrutura para Cluster, Machine e Bootstrap. O provider de infraestrutura é responsável por seguir essas diretrizes de integração e fornecer os pré-requisitos para rodar as máquinas, de forma ortogonal aos outros providers do CAPI. A seção sobre o CAPV, mais adiante neste post, mostra a implementação do provider do vSphere.

O objeto *VSphereCluster* representa a infraestrutura do cluster e pertence ao Cluster API Provider vSphere. Em termos de objetos do Kubernetes, seu dono é o Cluster do Cluster API. Um objeto Cluster do CAPI usa uma ClusterClass. Trato da customização e dessa relação na seção de funcionalidades experimentais, no fim deste post. Um Cluster também se relaciona com o objeto KubeadmControlPlane, criado a partir de um template, e vários MachineDeployments são usados para gerar os nodes de workload. O objeto Machine representa cada máquina: o KubeadmConfig guarda a configuração do node, e o *VSphereMachine* guarda o estado da infraestrutura no vSphere.

{% <devlab.diagram id="capi-objects" label="Objetos do Cluster API" description="Como Cluster, MachineDeployment, MachineSet, Machine e os objetos do vSphere e do kubeadm se relacionam"> %}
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

### Template de node do Kubernetes

O projeto *kubernetes-sigs/image-builder* é o conjunto oficial de ferramentas do Cluster API para construir nodes do Kubernetes para diferentes providers. Cada cloud provider tem o seu formato de imagem, e o Hashicorp Packer é o que torna isso possível. O vSphere usa o padrão aberto Open Virtual Appliance (OVA), que contém vários arquivos empacotados juntos (.vmdk, o disco da máquina virtual; .ovf, os metadados do pacote em XML; .nvram, o estado da BIOS/EFI da VM) e define um template de VM pré-configurado e pronto para uso. Esses arquivos podem ser usados em outros ambientes vSphere (ou exportados para eles). Os metadados OVF contêm um elemento XML específico em ProductSection, chamado Property, que depois é traduzido para um campo vApp Property e usado pelo CAPI para encontrar o template.

A ferramenta nasceu de um fork de um projeto da Heptio chamado Wardroom, que foi estendido. Ela conecta dois softwares externos para construir golden images. O *HashiCorp Packer* permite criar imagens de VM idempotentes e multi-cloud a partir de uma única fonte de configuração; no image-builder, cada provider tem as próprias etapas configuradas. O *Ansible* é um software de gerenciamento de configuração da *RedHat* que permite ao operador instalar software de terceiros e customizar configurações no sistema operacional implantado. O image-builder usa o Goss para validar e testar todas as tarefas antes de exportar a VM para o provider final.

O Makefile em images/capi/Makefile mostra que o projeto depende bastante de Python. Como há um *Dockerfile* disponível, o preferível é rodar o ambiente em um container OCI. O projeto é muito customizável, mas lidar com as várias opções e camadas de JSON é um trade-off complexo. Alguns arquivos são comuns a todas as versões, e na pasta packer/config você encontra os arquivos de configuração padrão do Kubernetes, do containerd, dos plugins CNI etc. Essas opções podem ser sobrescritas no Packer com flags específicas em *PACKER\_FLAGS* ou com arquivos inteiros em *PACKER\_VAR\_FILES*.

Alguns exemplos de customização:

- Se o Ansible precisar de um proxy HTTP para baixar arquivos da internet ou acessar algum recurso externo, use as opções "http\_proxy" e "https\_proxy" com o endereço do servidor de proxy.
- É possível rodar uma role customizada do Ansible antes e depois das roles *firstboot* e *node*, com "*firstboot\_custom\_roles\_\[pre|post\]*" e "*node\_custom\_roles\_\[pre|post\]*".
- Para adicionar pacotes Debian/Ubuntu, use o campo "extra\_debs", com os nomes separados por espaço.

Neste exemplo, construímos um template de VM com o Photon 5 para os nodes do Kubernetes. O target do Makefile do image-builder é *make build-node-ova-vsphere-photon-5*. Comece pelo arquivo de configuração de acesso ao hypervisor: crie um arquivo chamado *vsphere.json* com as credenciais do vSphere e os dados de infraestrutura necessários para construir o arquivo OVA. Um exemplo do schema JSON:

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

A construção do node é feita em uma máquina intermediária (jump box) com um daemon do Docker, que também precisa ter acesso a um hypervisor vSphere \>= 6.5. O Packer roda um servidor HTTP dentro do Docker para transferir dados para a VM guest antes de habilitar o SSH. Por isso, use a opção `--network=host` no Docker, para evitar que o servidor HTTP use o IP do container. Para construir o container e o node, clone o repositório e rode este comando do Docker:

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

O Packer tem o conceito de provisioners: softwares nativos ou de terceiros que instalam e configuram a imagem da máquina. O image-builder usa o Ansible como provisioner e roda sete roles por padrão. Cada uma é responsável por uma parte da instalação: no Photon, a role setup faz todas as atualizações e a limpeza dos repositórios, instala os RPMs extras da configuração e reseta as regras do iptables. A role providers inicializa o cloud-init, para a integração com o provider do Kubeadm, além do chrony (NTP) e do cliente DHCP. As roles *containerd* e *kubernetes* instalam os pacotes e binários no node. Por último, a role *sysprep* limpa o que sobrou e ajusta os detalhes finais do sistema, como remover as chaves de host do SSH e os usuários autorizados da instalação, rotacionar o *journalctl* para arquivar os logs etc.

A última etapa importante é usar o OVA exportado em *output/photon-5-kube-v1.28.9/photon-5-kube-v1.28.9.ova* e, no fim, remover do datastore do vCenter a VM usada para criar esse arquivo.

Você pode usar uma ISO customizada do Photon e uma versão específica do VMware Tools com os campos "os\_iso\_path" e "*vmtools\_iso\_path*", respectivamente, apontando para a ISO no datastore. Para enviar o arquivo local ao vCenter, verifique se o *govc* está instalado, importe o OVA e converta-o em um template; esse método é preferível a usar o template existente, porque inclui as vApp Properties necessárias mencionadas antes:

```bash
$ govc import.ova photon-5-kube-v1.28.9.ova
$ govc vm.markastemplate photon-5-kube-v1.28.9
```

O Cluster API bootstrap provider Kubeadm (CABPK) gera o script do cloud-init para o node do Kubernetes; o controller converte o objeto de bootstrap KubeadmConfig nesse script, que é consumido pelo objeto Machine quando o Kubeadm é a ferramenta de bootstrap. O Kubeadm executa o subcomando *init* no control plane e o subcomando *join* nos nodes de workload. A configuração dessas etapas fica nos campos *InitConfiguration* e *JoinConfiguration* do objeto KubeadmConfig, respectivamente. O CABPK salva o cloud-init renderizado como um Secret, e o provider do vSphere usa esse valor depois na criação do novo node, passando-o como user-data da máquina, que fica salvo localmente no arquivo */var/lib/cloud/instance/user-data.txt*.

### Operações do Cluster API


{% <devlab.diagram id="capi-bootstrap" label="Do zero a um cluster de workload" description="O operador cria um cluster de gerenciamento no kind, constrói o template de node com o image-builder e depois cria o cluster de workload no vSphere"> %}
sequenceDiagram
  participant Op as Operador
  participant Kind as kind
  participant Mgmt as Cluster de gerenciamento
  participant IB as image-builder
  participant VS as vSphere
  participant WL as Cluster de workload
  par Cluster de gerenciamento
    Op->>Kind: kind create cluster
    Kind-->>Op: kubeconfig
    Op->>Mgmt: clusterctl init --infrastructure vsphere
  and Imagem do node
    Op->>IB: build-node-ova-vsphere-photon-5
    IB->>VS: constrói e guarda o template OVA
  end
  Op->>Mgmt: clusterctl generate cluster, depois kubectl apply
  Mgmt->>VS: clona VMs a partir do template
  VS-->>WL: nodes entram no cluster com kubeadm
{% </devlab.diagram> %}

Para criar um cluster de gerenciamento, você pode usar a mesma jump box (se ela for persistente). O Docker já está instalado, então, para desenvolvimento e testes, o cluster de gerenciamento pode ficar em um cluster local criado com o kind \>= v0.23.0. Os objetos Cluster também podem ser movidos para outro cluster em execução na nuvem ou instalados do zero em um cluster existente; esse é o procedimento mais recomendado para produção. A máquina também precisa do kubectl e do clusterctl, a principal forma de interagir com os providers do Cluster API. Essa ferramenta de linha de comando ajuda em todas as tarefas do cluster do ponto de vista do operador. A segunda forma de instalar o CAPI é pelo Cluster API Operator: Custom Resources substituem a CLI, e a reconciliação do operator cria os novos controllers dos providers com base nos CRs de entrada. Neste post, uso a CLI clusterctl.

```bash
$ curl -L -o clusterctl \
https://github.com/kubernetes-sigs/cluster-api/releases/download/v1.7.2/clusterctl-linux-amd64
$ sudo install clusterctl /usr/local/bin
$ kind create cluster
```

Usamos o clusterctl para instalar os providers e controllers do cluster. O primeiro passo é habilitar as feature flags necessárias para acessar as funcionalidades experimentais, explicadas em mais detalhes em uma seção mais adiante. O comando "init" inicializa o cluster de gerenciamento, e o comando "generate cluster" gera a especificação para montar um novo cluster de workload, depois de definidas as variáveis de ambiente do provider. Para o cluster de gerenciamento, só o usuário e a senha são obrigatórios.

```bash
$ export CLUSTER_TOPOLOGY=true
$ export EXP_RUNTIME_SDK=true
$ export VSPHERE_USERNAME="username@vsphere.local"
$ export VSPHERE_PASSWORD="<vcenter-password>"
```

O subcomando init baixa as especificações dos providers e do cert-manager do repositório do Cluster API para criar o *cluster de gerenciamento*. A flag `--infrastructure` define um provider de infraestrutura específico, neste caso para baixar a especificação do controller do provider do vSphere:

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

Antes de inicializar um cluster de workload, na seção sobre o Cluster API vSphere Provider, vamos analisar algumas funcionalidades importantes disponíveis para clusters criados com o Cluster API.

Novos certificados são gerados como parte do gerenciamento do cluster. Rotacionar certificados de CA no Kubernetes não é um procedimento trivial, mas os outros certificados podem ser rotacionados com certa facilidade. Isso pode ser feito manualmente, com *kubeadm certs renew all* direto no node, ou automaticamente pelo Cluster API, um determinado número de dias antes da expiração. Para habilitar essa opção no *KubeadmControlPlane*, defina o campo *spec.rolloutBefore.certificatesExpiryDays = \<days\>*. Os certificados de cliente criados pelo Kubeadm expiram em um ano; esse valor não pode ser alterado. Eles ficam na pasta /etc/kubernetes/pki do control plane.

Ao trabalhar com MachineDeployments, é fundamental considerar a saúde das máquinas. O *MachineHealthCheck (MHC)* é essencial para monitorar a saúde das máquinas e recuperá-las automaticamente. Essa funcionalidade vem habilitada por padrão para clusters de gerenciamento e de workload, mas o objeto só é criado no cluster de gerenciamento. Na criação, os usuários podem definir timeouts para condições específicas do node. O *nodeStartupTimeout* determina quanto tempo o MHC espera o node entrar no cluster antes de marcar a máquina como não saudável; o valor padrão é 10 minutos. O *maxUnhealthy* impede novas remediações quando esse limite (em porcentagem) é atingido. O *unhealthyConditions* define uma lista de condições da máquina: se alguma delas for verdadeira, o node não está saudável. É possível definir uma *remediationStrategy* para o *KubeadmControlPlane*. Isso ajuda a evitar carga desnecessária no provider de infraestrutura e dá tempo para esses nodes críticos se estabilizarem. O operador pode configurar o número máximo de tentativas ou o intervalo entre elas para gerenciar melhor o KubeadmControlPlane. Se algum objeto (cluster ou machine) estiver pausado com a annotation *cluster.x-k8s.io/paused*, o MHC não age sobre ele.

A última funcionalidade detalhada nesta seção é a capacidade de escalar o cluster de acordo com a demanda por recursos. O cluster pode reagir a mudanças na demanda, o que aumenta sua elasticidade. O escalonamento horizontal e o vertical podem ser feitos manualmente. No horizontal, a quantidade de réplicas varia com a carga. Para aplicações, isso é feito com o subcomando scale do *kubectl* sobre um objeto Deployment. A mesma operação existe para *MachineDeployments* e nodes: o mesmo subcomando aumenta ou diminui as réplicas de nodes em um determinado pool de máquinas. Se uma máquina for removida, o controller garante o número definido de réplicas na infraestrutura. Um procedimento parecido vale para o escalonamento vertical, dos recursos consumidos no mesmo node: a aplicação pode mudar os limites de recursos na especificação e passar por um novo deploy. Desde o Kubernetes v1.27, existe uma feature flag, *InPlacePodVerticalScaling* (ainda alpha no momento em que escrevo), que permite mudar requests e limits de workloads em execução, em determinadas classes de Quality of Service, sem interrupção. O objeto *VSphereMachineTemplate* no cluster de gerenciamento pode ser modificado para refletir mudanças de CPU, memória e disco na máquina virtual.

Conhecer as opções manuais ajuda o operador a fazer ajustes e correções pontuais. Já o escalonamento automático é uma abordagem mais interessante, porque elimina a intervenção e traz mais confiabilidade, sem erro humano. O Kubernetes oferece, por padrão, alguns mecanismos para workloads, como o HorizontalPodAutoscaler (HPA). Esse objeto pode ser criado com *kubectl autoscale* e ajusta o número de réplicas de um Deployment ou ReplicaSet com base em uma meta de uso médio de CPU.

Outro subprojeto interessante é o *Cluster Autoscaler* (CA), do SIG Autoscaling. Quando as réplicas dos Pods aumentam e consomem todos os recursos dos nodes, é preciso adicionar nodes ao cluster. O Cluster Autoscaler se integra ao Cluster API, que gerencia o provisionamento e o desprovisionamento dos nodes. Há duas condições para o CA ajustar o tamanho do cluster: Pods que não conseguem ser agendados por falta de recursos, ou nodes subutilizados por um período prolongado cujos Pods cabem em outros nodes. Para habilitar o Cluster Autoscaler, o operador precisa rodar o binário `cluster-autoscaler --cloud-provider=clusterapi`, que pode ficar em um Deployment e usar a configuração in-cluster. Para habilitar o escalonamento automático, um *MachineDeployment* ou *MachineSet* pode ter duas annotations:

- *cluster.x-k8s.io/cluster-api-autoscaler-node-group-min-size*: o número mínimo de nodes desse grupo.
- *cluster.x-k8s.io/cluster-api-autoscaler-node-group-max-size*: o número máximo de nodes.

MachinePools também são suportados. O Vertical Pod Autoscaler é outro subprojeto do SIG Autoscaling, que ajusta automaticamente os recursos de CPU e memória dos Pods do cluster. Até o momento, ele funciona reagendando o Pod, com os valores modificados, em um node adequado; à medida que amadurecer, o In-Place Pod Vertical Scaling pode trazer possibilidades interessantes para projetos como esse.

## ClusterAPI vSphere Provider (CAPV)

A VMware oferece um controller que implementa os contratos definidos no projeto CAPI, com integração completa ao vSphere do ponto de vista do Cluster API e uma API declarativa, no estilo do Kubernetes, para gerenciar o ciclo de vida dos clusters nesse provider. Entre as funcionalidades do Cluster API vSphere Provider (CAPV) estão o gerenciamento e o bootstrap de VMs no vSphere, a construção de nodes a partir de imagens predefinidas e customizáveis, exportadas como templates OVA, e a implantação e o gerenciamento de control planes completos do Kubernetes, com cloud-init e Kubeadm no bootstrap.

Esta seção destrincha o controller e apresenta alguns detalhes internos da implementação, para dar uma visão melhor dos fluxos de reconciliação do CAPV e da integração com o Cluster API. Comece criando um novo cluster de workload no vSphere. O template do cluster é baixado do repositório. Mais adiante, exploro formas de customizar os objetos Cluster e ClusterClass. É possível passar uma definição YAML própria de ClusterClass na criação do cluster, em vez de usar o template padrão do CAPV. Comece definindo as variáveis de ambiente usadas nos campos do template:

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

O thumbprint TLS pode ser obtido com o subcomando *govc about.cert*. Os componentes CSI e CPI são instalados no cluster de workload por outra funcionalidade, o ClusterResourceSet, que explico mais adiante. O próximo passo crucial para deixar os nodes dos clusters de workload em estado ready é instalar o CNI, junto com os outros componentes de rede.

### Contratos do Cluster API

O projeto Cluster API define contratos que exigem dos providers um mínimo de padrões, campos e procedimentos específicos para cada um dos objetos principais do lado da infraestrutura. Ao listar os recursos do CAPV instalados no grupo *infrastructure.cluster.x-k8s.io*, versão *v1beta1*, vemos os seguintes tipos de objetos:

- *VSphereClusterIdentity* define a conta usada para reconciliar os clusters. Um objeto Secret guarda as credenciais do vSphere, e a referência ao ClusterIdentity ou ao Secret fica diretamente no VSphereCluster, no campo *identityRef*.
- *VSphereCluster* é a infraestrutura concreta do cluster, que fornece tudo o que é necessário para rodar as máquinas (rede, armazenamento etc.).
- *VSphereClusterTemplate* é o template de cluster usado apenas pela *ClusterClass*, como referência da especificação de infraestrutura.
- *VSphereMachine* representa a instância de VM na infraestrutura do vSphere.
- *VSphereVM* é a representação de mais baixo nível da VM no vCenter, criada para desacoplar a relação com o Kubernetes.
- *VSphereDeploymentZone* e *VSphereFailureDomain* são usados em topologias com múltiplas zonas de disponibilidade.

A CLI *clusterctl* precisa seguir contratos definidos para funcionar corretamente com o CAPV. O repositório do provider precisa conter o YAML *metadata*, com o mapeamento entre as versões do CAPV e do CAPI, e o YAML *Infrastructure Components*, com os RBACs, os Deployments do CAPV e os Custom Resource Definitions do provider. Opcionalmente, o provider pode oferecer templates de cluster de workload e de ClusterClass, usados pelo subcomando *clusterctl generate cluster*; o CAPV já os fornece por padrão. O provider do vSphere mantém uma ferramenta chamada *flavorgen* (que pode ser executada com *make generate-flavors* no repositório do código), que gera todos esses templates a partir de definições em Golang embutidas no binário. Os providers também precisam ser compatíveis com o comando *clusterctl move* e implementar um mecanismo de descoberta para suportá-lo.

O contrato de Cluster reconcilia o ciclo de vida do objeto *VSphereCluster*. Para o VSphereClusterTemplate, existe apenas um webhook, que garante que o template seja imutável e não possa ser atualizado. No controller, o CAPV se divide em dois caminhos principais: paravirtualizado, suportado pelo vSphere Supervisor, e não paravirtualizado, com a definição de API v1beta1. O controller do VSphereCluster observa objetos externos. O primeiro watch é o de VSphereMachines: ele procura máquinas que pertencem ao control plane e depois reconcilia a infraestrutura do cluster para definir o IP do endpoint do control plane. Na reconciliação com o Supervisor, o NSX-T pode ser detectado automaticamente como load balancer para esse IP. O outro watch é o de VSphereDeploymentZone, que enfileira o VSphereCluster relacionado quando há correspondência. Por fim, a infraestrutura dos clusters pode ser gerenciada externamente, e os controllers devem ignorar todos os VSphereClusters com a annotation *cluster.x-k8s.io/managed-by*.

O controller da infraestrutura de máquinas é responsável por gerenciar as máquinas virtuais do vSphere. Ele cuida das instâncias por meio do objeto *VSphereMachine*, com o qual o controller do Kubernetes lida diretamente. Um objeto "espelhado", chamado VSphereVM, é usado para operações de mais baixo nível com a biblioteca govmomi e costuma ser gerenciado no módulo pkg/services. O único campo obrigatório no objeto VSphereMachine é o *providerID*, um UUID que identifica a VM no vSphere. O objeto *VSphereVM* é criado no fim da reconciliação de criação do *VSphereMachine*; isso aciona o controller responsável por clonar o template em uma VM no vSphere. Um procedimento parecido acontece na remoção de uma máquina.

O contrato do provider de bootstrap é implementado no projeto CAPI e usado no CAPV. O controller do Kubeadm desse provider gera a configuração do cloud-init com base no papel da máquina (worker ou control plane). Os dados de bootstrap são salvos em um Secret, e a condition DataSecretAvailable é definida no KubeadmConfig que pertence à máquina. Outros controllers cuidam das demais funcionalidades do CAPV, como NodeIPAM e Deployment Zones.

### Desenvolvendo o Cluster API vSphere Provider

Novas funcionalidades e correções de bugs podem ser testadas no prático ambiente de desenvolvimento do Cluster API com o Tilt. O Tilt (hoje parte da Docker) é um kit de ferramentas para o desenvolvimento de microsserviços e controllers do Kubernetes. Ele é necessário para este experimento e oferece uma forma simples e eficiente de montar esses ambientes localmente.

Antes de entrar na configuração, saiba que os providers de infraestrutura do Cluster API costumam ser criados com o Kubebuilder, apresentado no [post sobre o API server](@/blog/inside-the-api-server/index.pt-br.md). Os providers precisam seguir um formato de nome específico, cluster-api-provider-${infra}, em que infra é o nome curto do ambiente (vSphere, no caso do CAPV). Quanto à API, enquanto o CAPI usa o grupo *cluster.x-k8s.io*, os recursos do provider de infraestrutura precisam estar no grupo infrastructure.cluster.x-k8s.io.

Para usar o Tilt, um arquivo inicial de configurações do Tiltfile precisa apontar para a pasta do provider CAPV e habilitá-lo, com o arquivo *tilt-provider.yaml* que o CAPV já fornece. O CAPI tem um target próprio no Makefile, *make tilt-up*, que ajuda a subir o ambiente com o kind e um registry local, para iterações rápidas:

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

O CAPV também expõe endpoints de profiling e de métricas, que um post mais adiante nesta série usa para fazer o troubleshooting do controller.

## Funcionalidades experimentais

Esta seção trata dos módulos do Cluster API considerados experimentais e mantidos na pasta *exp/*. Eles ficam ali até estarem prontos para a promoção. Vamos analisar algumas funcionalidades fundamentais, que devem ser promovidas em breve, já que melhoram muito a experiência do operador e são excelentes para gerenciar e customizar o ciclo de vida do cluster. Antes da criação do cluster de gerenciamento, essas funcionalidades precisam ser habilitadas, definindo suas feature flags em uma variável de ambiente.

### ClusterResourceSet

A primeira funcionalidade é o ClusterResourceSet (CRS), habilitado pela feature flag EXP\_CLUSTER\_RESOURCE\_SET. Ele oferece uma forma de aplicar automaticamente recursos definidos pelo operador em clusters novos ou existentes. Isso é importante para instalar sistemas críticos, como CNI/CSI e a CPI, sem intervenção do operador. No template fornecido pelo CAPV, os manifestos do CSI e da CPI são criados como CRS por padrão. Os recursos referenciados no objeto *ClusterResourceSet* precisam existir no cluster de gerenciamento, e o ConfigMap contém todas as especificações (Deployments, RBAC, ServiceAccounts etc.) para implantar o componente no novo cluster:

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

O campo strategy do CRS define como esses recursos são aplicados no cluster. Esse campo é imutável, e qualquer mudança exige que o operador recrie o objeto. Há dois valores disponíveis: *ApplyOnce*, a estratégia padrão, e *Reconcile*, que reaplica o recurso se o seu hash normalizado mudar.

### ClusterClass

{% <devlab.diagram id="capi-clusterclass" label="Templates da ClusterClass" description="Os templates que uma ClusterClass referencia para a infraestrutura, o control plane e os machine deployments"> %}
flowchart LR
  cc[ClusterClass] -->|infrastructure.ref| vct[VSphereClusterTemplate]
  cc -->|controlPlane.ref| kcpt[KubeadmControlPlaneTemplate]
  cc -->|controlPlane.machineInfrastructure.ref| vmt1[VSphereMachineTemplate]
  cc --> mdc[MachineDeploymentClass]
  mdc -->|bootstrap.ref| kct[KubeadmConfigTemplate]
  mdc -->|infrastructure.ref| vmt2[VSphereMachineTemplate]
{% </devlab.diagram> %}

A ClusterClass foi uma funcionalidade muito esperada, porque resolve muitos problemas que o modelo antigo não tratava bem, reduz o boilerplate e permite reutilizar objetos relacionados. Ela é habilitada pela feature flag *CLUSTER\_TOPOLOGY*. Nesta seção, vamos analisar o conjunto de templates que define a topologia do cluster.

O objeto *ClusterClass* define um *VSphereClusterTemplate*, usado como base quando um novo Cluster adota a topologia dessa ClusterClass. O spec.controlPlane contém as informações do control plane do cluster, incluindo o VSphereMachineTemplate para o VSphereMachine e uma base de control plane do Kubeadm. Vários objetos *MachineDeployment* são definidos para os nodes de workload, para gerenciar com eficiência a implantação e o escalonamento de várias máquinas no cluster. A funcionalidade também permite definir node pools separados e ter nodes com sistemas operacionais diferentes (incluindo Windows e Linux) no mesmo cluster.

Do lado do Cluster, é preciso definir a topologia, referenciando uma das ClusterClasses existentes, a versão do Kubernetes e, opcionalmente, uma lista de *machineDeploymentClasses* e as réplicas de cada classe. Depois da criação, o objeto Cluster é preenchido com o *controlPlaneRef*, que guarda a referência da instância do KubeadmControlPlane, e o campo *infrastructureRef* aponta para o objeto *VSphereCluster* final relacionado a esse Cluster. Este exemplo define a especificação de um objeto Cluster com sistemas operacionais mistos e várias *machineDeploymentClasses*:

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

JSON Patches fazem parte da especificação da *ClusterClass*. Eles são definidos no campo *patches*, como uma lista de objetos com as definições dos JSON patches. As definições também recebem um seletor, para aplicar as mudanças a objetos específicos. Embora venha habilitada por padrão com a ClusterClass, essa abordagem deixa a desejar em escala: a especificação YAML da ClusterClass pode chegar a milhares de linhas, o que cria um fardo enorme de manutenção. Por isso, meu método preferido para aplicar patches ao objeto Cluster antes da criação é usar as Runtime Extensions e os Runtime Hooks, que dão ao desenvolvedor meios e bibliotecas práticos para implementar os patches em Golang, com a possibilidade de escrever testes unitários que validam as mudanças antes de entregar o código.

## Resumo

- O Cluster API dá ao Kubernetes uma API declarativa para o ciclo de vida de clusters inteiros, com um cluster de gerenciamento que cria e opera os clusters de workload.
- O image-builder constrói os templates de node (OVA no vSphere) que o CAPV clona em máquinas.
- O provider do vSphere implementa os contratos do Cluster API com objetos próprios, como VSphereCluster, VSphereMachine e VSphereVM.
- Tilt e Delve tornam rápido o ciclo de desenvolvimento do controller, e a ClusterClass, com patches ou runtime extensions, elimina a maior parte do boilerplate dos templates de cluster.

## Leitura complementar

- [Kubernetes Image Builder](https://image-builder.sigs.k8s.io/)
- [A documentação do Cluster API](https://cluster-api.sigs.k8s.io/)
- [ClusterClass e topologias gerenciadas](https://kubernetes.io/blog/2021/10/08/capi-clusterclass-and-managed-topologies/)
- [Escrevendo uma ClusterClass](https://cluster-api.sigs.k8s.io/user/guide/configuration/cluster-class/write-clusterclass.html)
- [Implementando runtime extensions](https://cluster-api.sigs.k8s.io/developer/runtime-extensions/implement-extensions.html)
