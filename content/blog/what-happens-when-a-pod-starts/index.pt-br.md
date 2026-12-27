+++
title = "O que realmente acontece quando um Pod inicia"
description = "Como um node do Kubernetes roda um container: namespaces, cgroups, a CRI e o caminho do kubelet ao runc."
date = 2024-05-30

[taxonomies]
series = ["Kubernetes Under the Hood"]   # tags come from the English version, index.md
+++

Em termos simples, o container runtime é o software responsável por rodar containers no host. Cada node do Kubernetes é responsável por executar os workloads e é composto por um container runtime, um Kubelet (que gerencia o runtime pela interface CRI) e, na maioria dos casos, um proxy de Services, sendo o padrão o *kube-proxy*. O container runtime segue a especificação de runtime da OCI, que define a configuração, o ambiente de execução e o ciclo de vida de um container. A implementação do runtime é específica de cada plataforma e sistema operacional, e a especificação descreve as diferenças entre eles.

Resumindo os cinco princípios dos Standard Containers, o objetivo é encapsular um componente de software e todas as suas dependências em um formato portável e autodescritivo, para que qualquer runtime compatível consiga executá-lo sem dependências extras:

1. **Operações padronizadas:** containers podem ser criados, iniciados e parados com ferramentas padrão de containers.
2. **Independência de conteúdo:** todas as operações padrão têm o mesmo efeito, seja qual for o conteúdo.
3. **Independência de infraestrutura:** um container roda em qualquer infraestrutura com suporte à OCI; ele pode ser empacotado em um laptop e enviado depois para uma instância de produção.
4. **Feitos para automação:** por oferecerem as mesmas operações padrão, independentemente do conteúdo e da infraestrutura, os containers se prestam muito bem à automação.
5. **Entrega em escala industrial:** ao aproveitar todas as propriedades acima, os containers permitem que empresas grandes e pequenas simplifiquem e automatizem seus pipelines de entrega de software.

Existem algumas implementações conhecidas baseadas na especificação. O *gVisor*, por exemplo, é um sandbox de containers desenvolvido pelo Google que coloca um kernel de aplicação entre o container e o host. A mais usada é o *runc* (em nodes Windows, o fork *runhcs*). Essa ferramenta de linha de comando cria e executa containers em baixo nível; por isso, implementações desse tipo são conhecidas como container runtimes de baixo nível. Elas são os blocos básicos de construção e não foram feitas para o usuário final. No lugar delas, usa-se um container runtime de alto nível, como o *containerd* ou o *CRI-O*. O restante deste post acompanha essa integração.

## Mecanismos de isolamento

No Linux, um "container" não é uma funcionalidade específica do kernel, e sim um conjunto de funcionalidades que, juntas, permitem isolar a aplicação. A primeira delas é o namespace. Esse mecanismo lógico é aplicado aos processos e define os limites dos recursos que um processo pode acessar e gerenciar. Existem diferentes namespaces (*cgroup*, *ipc*, *mnt*, *net*, *pid*, *time*, *user*, *uts*), cada um responsável por delimitar uma parte específica do sistema.

Para o experimento abaixo, você precisa do docker e do kind instalados na máquina, com um cluster rodando. O apiserver do Kubernetes roda com *hostNetwork*, usando o mesmo endereço IP do node em que está; dá para confirmar isso entrando no network namespace do container e conferindo o endereço IP.

```bash
# Find the container apiserver PID
CONTAINER_NAME="kube-apiserver"
kind$ CTR_ID=`crictl ps --name $CONTAINER_NAME -o json | \
    jq ".containers[0].id" -r`
kind$ CTR_PID=`crictl inspect $CTR_ID | jq ".info.pid"`

# Enter the container Network namespace and list the IP address
kind$ nsenter -t $CTR_PID -n ip addr
12: veth8ab19dbb@if2: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP group default
    link/ether 46:47:d3:8f:e7:22 brd ff:ff:ff:ff:ff:ff link-netns cni-296b8360-9779-fb51-d800-632a2ced0718
    inet 10.244.0.1/32 scope global veth8ab19dbb
       valid_lft forever preferred_lft forever
    inet6 fe80::4447:d3ff:fe8f:e722/64 scope link
       valid_lft forever preferred_lft forever
143: eth0@if144: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP group default
    link/ether 02:42:ac:12:00:02 brd ff:ff:ff:ff:ff:ff link-netnsid 0
    inet 172.18.0.2/16 brd 172.18.255.255 scope global eth0
       valid_lft forever preferred_lft forever
    inet6 fc00:f853:ccd:e793::2/64 scope global nodad
       valid_lft forever preferred_lft forever
    inet6 fe80::42:acff:fe12:2/64 scope link
       valid_lft forever preferred_lft forever
…
```

Se você preferir rodar da sua máquina, e não de dentro do node do kind, os mesmos passos funcionam com `docker exec`:

```bash
# Usage: CLUSTER_NAME=kind ./nsenter.sh
CLUSTER_NAME=${CLUSTER_NAME:-kind}
CONTAINER_NAME="kube-apiserver"

function run_docker() {
    docker exec ${CLUSTER_NAME}-control-plane $@
}

CTR_ID=`run_docker crictl ps --name $CONTAINER_NAME -o json | jq ".containers[0].id" -r`
CTR_PID=`run_docker crictl inspect $CTR_ID | jq ".info.pid"`

run_docker nsenter -t $CTR_PID -n ip addr
```

Os control groups (*cgroups*), com suporte estável à v2 desde o Kubernetes v1.25, aplicam o gerenciamento de recursos de Pods e containers, incluindo os requests e limits de CPU e memória dos workloads de um determinado grupo (Pod) de processos isolados.

O kindnet é o CNI padrão do kind. Na especificação do Pod, ele tem um limite de CPU de *100m*. Você pode conferir esse valor no *cgroup*, direto de dentro do container. A primeira coluna é a cota de tempo que os processos desse container podem usar durante o período indicado na segunda coluna, e todas as medidas estão em μs:

```bash
# Using the Container PID function, now for the kindnet container
kind$ nsenter -t $CTR_PID -a cat /sys/fs/cgroup/cpu.max
10000 100000
```

Em nodes Windows, há dois modos de isolamento de containers: *process* e *hyper-v*. Do ponto de vista do usuário e do gerenciamento externo, os dois modos rodam containers de forma idêntica; a diferença está no kernel e no nível de isolamento entre os containers. No isolamento *hyper-v*, cada container roda dentro de uma máquina virtual altamente otimizada e, na prática, tem o seu próprio kernel. O isolamento *process* usa *namespaces* (server silos), controle de recursos (job objects) e outras técnicas; nesse modo, o kernel do host é compartilhado entre os containers. No momento em que escrevo, só o isolamento *process* é suportado em nodes Windows do Kubernetes.

## A Container Runtime Interface

Historicamente, o *Kubernetes* começou com suporte apenas ao *Docker*, mais tarde por meio de uma camada de comunicação conhecida como *dockershim*. Essa camada foi removida na versão v1.24, e o meio de comunicação padrão e recomendado passou a ser uma interface chamada Container Runtime Interface (CRI). Essa interface de plugins permite que o Kubelet use uma grande variedade de container runtimes sem precisar recompilar os componentes do cluster. Como vimos, o node é composto por um Kubelet e um container runtime (neste post, o *containerd*), e a CRI reúne as definições de protocol buffers, uma API gRPC e suas bibliotecas. O Kubelet é apenas um cliente e se comunica com o container runtime (o servidor da API gRPC) por um socket Unix (local).

{{ <site.figure src="images/cri-call-path.svg" alt="o kubelet chama o plugin CRI no containerd via gRPC; o containerd repassa para o containerd-shim-runc-v2 via ttRPC, que chama o runc para iniciar o container" caption="O caminho das chamadas, do kubelet até um container em execução" /> }}

Vale destacar os dois serviços principais disponíveis. O *ImageService* é responsável por baixar, remover e inspecionar imagens de um repositório OCI. O *RuntimeService* é responsável por gerenciar o ciclo de vida de containers e Pods, além de interagir diretamente com os containers por meio de exec, port-forward e attach. Na versão mais recente, a definição *Protobuf* *api.proto* fica em */staging/src/k8s.io/cri-api/pkg/apis/runtime/v1*, no código-fonte do Kubernetes. Alguns dos métodos *RPC* disponíveis em cada serviço (lista reduzida):

```protobuf
service ImageService {
 // ImageStatus returns the status of the image. If the image is not
 // present, returns a response with ImageStatusResponse.
 rpc ImageStatus(ImageStatusRequest)

 // ImageFSInfo returns information of the filesystem that is used to
 // store images.
 rpc ImageFsInfo(ImageFsInfoRequest)

 // ListImages lists existing images.
 rpc ListImages(ListImagesRequest)

 // PullImage pulls an image with authentication config.
 rpc PullImage(PullImageRequest)

 // RemoveImage removes the image.
 rpc RemoveImage(RemoveImageRequest)
}
```

Um Pod é um grupo de containers (que compartilham o mesmo network namespace) com restrições de recursos. O ambiente de isolamento da CRI se chama *PodSandbox*; no caso do *containerd*, o sandbox representa os namespaces Linux compartilhados do Pod. Com a definição *Protobuf* em mãos, vamos ver o caminho completo das chamadas, começando pelo Kubelet como cliente gRPC da interface CRI até o servidor gRPC do *containerd*. O RuntimeService é definido assim:

```protobuf
service RuntimeService {
 // RunPodSandbox creates and starts a pod-level sandbox.
 rpc RunPodSandbox(RunPodSandboxRequest)

 // This call is idempotent, and must not return an
 // error if all relevant resources have already
 // been reclaimed. kubelet will call StopPodSandbox
 // at least once before calling RemovePodSandbox.
 rpc StopPodSandbox(StopPodSandboxRequest)

 // RemovePodSandbox removes the sandbox.
 rpc RemovePodSandbox(RemovePodSandboxRequest)

 // ListPodSandbox returns a list of PodSandboxes.
 rpc ListPodSandbox(ListPodSandboxRequest)

 // RemoveContainer removes the container. If the container
 // is running, the container must be forcibly removed.
 rpc RemoveContainer(RemoveContainerRequest)

 // CreateContainer creates a new container in specified PodSandbox
 rpc CreateContainer(CreateContainerRequest)
    …
}
```

## Kubelet e containerd

O Kubelet gerencia o ciclo de vida do Pod chamando os stubs RPC do *RuntimeService*. Por exemplo, ele cria um novo ambiente de sandbox para o Pod com o método *RunPodSandbox*. Com o sandbox ativo, os containers do Pod podem ser gerenciados dentro dele. Na remoção, o *RemovePodSandbox* limpa os containers antes de, por fim, remover o sandbox do Pod. O mesmo acontece em todo o ciclo de vida, do Kubelet ao plugin CRI do containerd, por chamadas gRPC.

Quando instalado via kubeadm, o Kubelet usa a flag `--container-runtime-endpoint=unix:///run/containerd/containerd.sock` para se conectar diretamente ao endpoint do containerd. O runtime é instalado como um serviço do systemd, e sua configuração fica, por padrão, em */etc/containerd/config.toml*. A configuração do plugin CRI fica na seção `"io.containerd.grpc.v1.cri"`; além da configuração global abaixo, é possível configurar os submódulos *runc*, *cni* e *registry*:

```toml
  [plugins."io.containerd.grpc.v1.cri"]
    disable_apparmor = false
    disable_cgroup = false
    disable_hugetlb_controller = true
    disable_proc_mount = false
    disable_tcp_service = true
    enable_selinux = false
    enable_tls_streaming = false
    restrict_oom_score_adj = false
    sandbox_image = "registry.k8s.io/pause:3.7"
    systemd_cgroup = false
    tolerate_missing_hugetlb_controller = true
    …
```

O plugin CRI vive dentro do containerd e atende todas as requisições de serviço do Kubelet, usando os componentes internos do runtime para gerenciar as imagens e os containers em si. Ele também inicia e para o plugin CNI e inicializa a rede do Pod.

É importante entender que o containerd não inicia containers. Ele atua como um gerenciador de nível mais alto, um hub que coordena as atividades e as requisições. Os programas de nível mais baixo são chamados de "runtimes" (neste exemplo, o *runc*) e são responsáveis por iniciar, parar e gerenciar os containers localmente; isso acontece depois que o containerd prepara o sistema de arquivos do container e cria toda a configuração necessária.

A comunicação com o runc também não parte diretamente do runtime de alto nível. Em vez disso, o *containerd* invoca um executável "shim" chamado *containerd-shim-runc-v2*, que escuta em um socket e se comunica via *ttRPC*. Quem finalmente chama o *runc* é o shim: ele recebe os comandos do runtime de alto nível e existe um para cada Pod, cuidando de todos os containers daquele Pod. O caminho completo para um novo Pod, então, é:

1. O **Kubelet** chama `RunPodSandbox`, `CreateContainer` e depois `StartContainer` via gRPC no socket do containerd.
2. O **plugin CRI**, dentro do containerd, trata a chamada e prepara a imagem, o sistema de arquivos e, por meio do CNI, a rede do Pod.
3. O **containerd-shim-runc-v2** recebe a requisição do containerd via ttRPC.
4. O **runc** cria os namespaces e cgroups a partir da especificação OCI e inicia o processo.

A última peça entre os componentes do node é o kube-proxy, que cuida dos Services; esse é assunto para outro post.

## Leitura complementar

- [Documentação do Containerd Runtime V2](https://github.com/containerd/containerd/blob/main/core/runtime/v2/README.md)
- [Firecracker MicroVM](https://firecracker-microvm.github.io/)
