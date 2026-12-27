+++
title = "Quando clusters quebram: recuperando um cluster de gerenciamento do Cluster API com Velero"
description = "Por que os certificados do cluster de gerenciamento são o estado crítico, e como restaurá-los com o Velero."
date = 2026-07-02

[taxonomies]
series = ["Kubernetes Under the Hood"]   # tags come from the English version, index.md
+++

O Cluster API gerencia o ciclo de vida dos seus clusters a partir de um cluster de gerenciamento, e esse cluster pode falhar como qualquer outro. Este post acompanha a minha palestra "When Clusters Break". Ele explica por que sistemas distribuídos falham, quais partes do cluster de gerenciamento você não pode perder, como recuperá-las com o Velero, e apresenta um servidor MCP que confere os backups em relação às metas de RPO. Tudo roda localmente com o provider Docker, e cada passo é um script no repositório [knabben/velero-mcp](https://github.com/knabben/velero-mcp).

{{ <site.youtube id="Cw_gez2_YO4" title="When Clusters Break: recuperação de desastres no Kubernetes com Cluster API e Velero" /> }}

## Por que sistemas distribuídos falham

O Kubernetes é um sistema distribuído, e o Cluster API acrescenta mais uma camada de coordenação distribuída para cuidar do ciclo de vida dos clusters. Antes de entrar nas falhas específicas do CAPI, vale entender o que torna os sistemas distribuídos difíceis por natureza.

Toda interação entre componentes de um cluster Kubernetes (entre o API server e o etcd, entre um controller e o provider de infraestrutura, entre o cluster de gerenciamento e um cluster de workload) é uma chamada de rede que pode falhar de todas as formas em que sistemas distribuídos falham.

- Pacotes se perdem ou atrasam.
- Respostas somem. Nodes ficam em silêncio.
- Relógios saem de sincronia.
- Um processo pausa para o garbage collection e os outros nodes o declaram morto, mas ele volta a rodar sem saber que algo aconteceu.

Esses não são casos raros: são as condições normais de operação de qualquer sistema distribuído, durante as operações de Day 2.

A característica que define esses sistemas é a *falha parcial*: alguns componentes funcionam e outros não, e nem sempre é fácil saber qual é qual. Um timeout não diz se o node remoto caiu, se a rede descartou o pacote ou se a resposta só está lenta.

O Kubernetes lida com muitos desses problemas com o seu modelo de reconciliação e a sua maturidade: os controllers comparam continuamente o estado desejado com o estado real e tentam fazer os dois convergirem. Mas os próprios controllers rodam em uma infraestrutura sujeita aos mesmos modos de falha.

Essa é a tensão central do Cluster API: o sistema que gerencia o ciclo de vida dos seus clusters também roda em um cluster de máquinas, sujeito aos mesmos problemas de sistemas distribuídos que ele foi projetado para gerenciar nos outros.

## Arquitetura do Cluster API

### O modelo de dois clusters

O Cluster API introduz um cluster de gerenciamento que administra, de forma declarativa, um ou mais clusters de workload. O cluster de gerenciamento roda os controllers do CAPI e os providers de infraestrutura, de bootstrap e de control plane. Ele guarda todo o estado desejado (objetos Cluster, MachineDeployment, MachineSet e Machine) como custom resources no seu próprio etcd.

Os clusters de workload são clusters Kubernetes independentes. Eles têm o seu próprio API server, o seu próprio etcd e o seu próprio control plane. Depois de provisionados, rodam de forma independente do cluster de gerenciamento.

Se o **cluster de gerenciamento** cair, os clusters de workload continuam atendendo tráfego. O que se perde é o gerenciamento do ciclo de vida: ninguém consegue escalar, atualizar, substituir nodes com falha ou rotacionar certificados.

Essa separação é, ao mesmo tempo, a força e a vulnerabilidade da arquitetura. Independência significa resiliência: uma falha no cluster de gerenciamento não se propaga para os workloads. Mas também significa que o cluster de gerenciamento é um ponto único de falha para todas as operações de ciclo de vida, possivelmente de dezenas de clusters de workload, e precisa de uma estratégia de recuperação para as falhas possíveis.

### O modelo de objetos

Toda operação de ciclo de vida no Cluster API é expressa como uma mudança em objetos Kubernetes no cluster de gerenciamento.

Um objeto **Cluster** é o recurso de nível mais alto. Ele define a configuração de rede do cluster de destino e referencia os recursos específicos de infraestrutura (como um DockerCluster ou um VSphereCluster) e o provider de control plane.

Um **MachineDeployment** gerencia um conjunto de Machines da mesma forma que um Deployment do Kubernetes gerencia Pods. Para escalar workers ou fazer o rollout de uma nova versão do Kubernetes, você modifica o spec do MachineDeployment e o controller cuida do rollout.

Um **MachineSet** garante que exista um número específico de Machines. Ele cria ou remove objetos Machine para atingir o número desejado de réplicas, parecido com a forma como um ReplicaSet gerencia Pods.

Uma **Machine** representa um único node. Ela aponta para um recurso específico de infraestrutura (que representa a VM ou o container de verdade) e para um recurso de bootstrap (que fornece a configuração de cloud-init ou ignition que transforma uma máquina vazia em um node Kubernetes).

O fluxo de reconciliação é direto: você muda o estado desejado → os controllers detectam a diferença → os controllers ajustam a infraestrutura. Criar um Cluster → os controllers provisionam a infraestrutura. Escalar um MachineDeployment → o MachineSet cria novos objetos Machine → o provider de infraestrutura cria novas VMs → o provider de bootstrap as configura como nodes Kubernetes. Remover uma Machine → o provider de infraestrutura destrói a VM.

### Configurando localmente com o provider Docker

O provider de infraestrutura Docker (CAPD) permite rodar todo o ciclo de vida do CAPI em um laptop, usando containers Docker como "máquinas". É a forma mais rápida de experimentar o CAPI sem credenciais de nuvem.

O setup precisa do kind (para criar o cluster de gerenciamento), do clusterctl (para inicializar o CAPI) e do Docker. O cluster de gerenciamento roda dentro de um cluster kind, e os nodes do cluster de workload são containers Docker gerenciados pelo CAPD. O repositório da demo automatiza todo esse setup: o `01-bootstrap.sh` cria o cluster kind e roda `clusterctl init --infrastructure docker`, que instala os controllers principais do CAPI, o provider de bootstrap kubeadm, o provider de control plane kubeadm e o CAPD.

Depois da inicialização, você pode verificar se os controllers estão rodando olhando os deployments nos namespaces do CAPI: `capi-system`, `capd-system`, `capi-kubeadm-bootstrap-system` e `capi-kubeadm-control-plane-system`. Cada namespace tem um deployment controller-manager que roda os loops de reconciliação do seu domínio.

## Operações de Day 2 e debugging

### O estado crítico escondido: certificados e Secrets

Quando o CAPI cria um cluster de workload, ele gera um conjunto de certificados e Secrets que ficam armazenados no cluster de gerenciamento. Eles não são metadados secundários: são a base criptográfica da identidade e da segurança do cluster de workload.

**Certificado e chave da CA do cluster** (`<cluster>-ca`): é a autoridade certificadora raiz de todo o cluster de workload. O certificado de cada componente (kubelet, API server, controller-manager) é assinado por essa CA. Se você perder a chave da CA, não consegue emitir novos certificados. Não consegue adicionar nodes. Não consegue rotacionar os certificados existentes quando eles expiram. O cluster fica congelado.

**Certificado e chave da CA do etcd** (`<cluster>-etcd`): separada da CA do cluster, ela assina todos os certificados de peer e de cliente do etcd. Os membros do etcd se autenticam entre si com certificados assinados por essa CA. Sem ela, você não consegue adicionar novos membros ao etcd nem se recuperar da falha de um deles.

**CA do front proxy** (`<cluster>-proxy`): usada pela camada de agregação do API server. É menos comentada, mas também é crítica para o funcionamento da agregação de APIs (metrics-server, API servers customizados).

**Chave de assinatura das Service Accounts** (`<cluster>-sa`): todo token de ServiceAccount no cluster de workload é assinado por essa chave. Se ela for perdida, nenhum token novo pode ser emitido e a autenticação dentro do cluster quebra: os Pods não conseguem falar com o API server usando as credenciais da sua service account.

**Kubeconfig de admin** (`<cluster>-kubeconfig`): a sua credencial de acesso ao cluster de workload. Contém o certificado da CA do cluster e um certificado de cliente de admin. Sem ele, você precisa reconstruir o acesso manualmente a partir do certificado da CA (se ainda o tiver).

Todos eles são armazenados como Secrets do Kubernetes no cluster de gerenciamento, com o label `cluster.x-k8s.io/cluster-name`. É por isso que fazer backup do cluster de gerenciamento não é só fazer backup dos objetos do CAPI: os Secrets são igualmente críticos.

### Endpoints de diagnóstico e monitoramento

Os controllers do CAPI expõem endpoints de diagnóstico essenciais para as operações de Day 2.

**Endpoint de métricas**: todos os controllers do CAPI servem métricas do Prometheus em `/metrics`, via HTTPS com autenticação. Com elas, você acompanha latência de reconciliação, profundidade das filas, contagem de erros e métricas específicas de cada controller. Para acessá-las, crie um ClusterRole que permita GET na URL `/metrics` (que não é um recurso), associe-o a uma ServiceAccount, faça um port-forward para o controller e colete as métricas com um bearer token. A documentação de diagnóstico do CAPI cobre esse setup em detalhes.

**Endpoint de nível de log**: os controllers permitem ajustar o nível de log dinamicamente em `/debug/flags/v`, com requisições PUT. Isso ajuda muito durante o debugging: você aumenta a verbosidade para o nível 6 ou mais sem reiniciar o controller, observa os logs detalhados da reconciliação e depois volta ao normal. É preciso um RBAC parecido, com acesso de PUT à URL `/debug/flags/v`.

**Endpoint de profiling**: quando habilitado, os endpoints do pprof ficam disponíveis para profiling de CPU e memória. São úteis para diagnosticar problemas de desempenho ou vazamentos de memória nos controllers.

Para monitorar em escala, a recomendação é instalar um Prometheus no cluster de gerenciamento que colete as métricas de todos os controllers do CAPI, configurar alertas para falhas de reconciliação e saturação das filas, e levar os dados para dashboards no Grafana. As principais métricas a acompanhar são a duração da reconciliação, a profundidade e o número de retries das filas de trabalho, e a taxa de erros por controller.

### Debugging sistemático do Cluster API

Quando algo dá errado no CAPI (uma Machine presa no provisionamento, um cluster que não escala, um upgrade que trava), o debugging deve ser feito em camadas, do estado dos objetos de alto nível até os recursos do provider e os logs dos controllers.

**Camada 1: clusterctl describe**. Comece aqui. `clusterctl describe cluster <name> --show-conditions all` mostra a árvore completa de objetos com as suas conditions. Ele foi feito para expor problemas: se uma Machine está presa, a condition diz o motivo (por exemplo, `WaitingForBootstrapData`, `WaitingForInfrastructure`, `WaitingForNodeRef`). A ferramenta esconde os detalhes de propósito quando está tudo saudável e os mostra quando não está.

**Camada 2: fases das Machines**. `kubectl get machines -A -o wide` mostra a fase de cada Machine: Pending, Provisioning, Provisioned, Running, Deleting, Failed. Uma Machine presa em Provisioning geralmente significa que o provider de infraestrutura não consegue criar a VM. Uma Machine presa em Provisioned, sem chegar a Running, geralmente significa que o bootstrap falhou: a VM existe, mas o kubeadm não terminou.

**Camada 3: recursos do provider**. Toda Machine tem um objeto de infraestrutura correspondente (por exemplo, DockerMachine, VSphereMachine, AWSMachine). `kubectl describe <provider-machine> -n <namespace>` mostra as conditions e os eventos específicos do provider: erros na criação da VM, problemas de rede, problemas de storage. É aqui que aparecem as falhas específicas da plataforma.

**Camada 4: logs dos controllers**. `kubectl logs -n capi-system deploy/capi-controller-manager` mostra os loops de reconciliação em ação. Procure mensagens de erro, falhas repetidas de reconciliação e objetos presos. Se precisar, aumente a verbosidade dos logs pelo endpoint de debug. Não se esqueça de olhar os logs dos controllers específicos do provider (por exemplo, `capd-controller-manager` em `capd-system`).

**Camada 5: debugging no node**. Para falhas de bootstrap, você precisa entrar no próprio node. Com o CAPD, isso significa `docker logs <machine-name>`. Com providers baseados em VM, significa entrar via SSH e olhar os logs do cloud-init (`/var/log/cloud-init-output.log`), do kubelet (`journalctl -u kubelet`) e do containerd.

### Problemas comuns de Day 2

**Expiração de certificados**: por padrão, os certificados gerados pelo CAPI valem um ano. Se você perder a rotação, o kubelet nos nodes do cluster de workload não consegue mais se autenticar no API server, e os nodes passam para NotReady. Monitore a expiração dos certificados de forma proativa. O cluster de gerenciamento guarda as chaves da CA necessárias para a rotação, mais um motivo para o backup dele ser crítico.

**Rolling updates travados**: o upgrade de um MachineDeployment cria um novo MachineSet com o spec atualizado e reduz o antigo. Se a nova Machine for provisionada com sucesso mas a antiga não terminar o drain (porque um PodDisruptionBudget bloqueia o eviction, ou um finalizer está preso), o rollout trava. Verifique as conditions do MachineDeployment, o estado de cordon dos nodes e a configuração dos PDBs.

**Diferença de versão entre CRDs e provider**: atualizar os CRDs sem reiniciar o controller (ou o contrário) deixa os objetos em um estado inconsistente. O controller pode não reconhecer campos novos, ou o API server pode rejeitar atualizações porque a versão armazenada não corresponde ao que o controller espera. Sempre atualize CRDs e controllers juntos, e confira com `clusterctl upgrade plan` antes de continuar.

**Drift de infraestrutura**: alguém modifica uma VM, a rede ou o storage por fora do CAPI, pelo console da nuvem, pelo vCenter ou por chamadas diretas de API. O controller do CAPI vê uma diferença entre o spec da Machine e a infraestrutura real, mas pode não conseguir reconciliá-la. A solução é organizacional: a infraestrutura gerenciada pelo CAPI não deve ser modificada por fora dele.

## Modos de falha

### Entendendo a falha parcial no CAPI

Os modos de falha do Cluster API correspondem diretamente aos desafios de sistemas distribuídos descritos antes. O ponto principal é que as falhas são *graduais*: elas sobem por níveis de severidade, e cada nível pede uma resposta diferente.

### Nível 1: falha de um node de workload

Um worker node de um cluster de workload falha: a VM cai, o kubelet para de responder ou o container runtime trava. É a falha mais comum, e a que o CAPI trata melhor.

Se o MachineHealthCheck estiver configurado (e deveria estar), ele monitora a condition do node pelo API server do cluster de workload. Quando um node fica em NotReady por mais tempo que o timeout configurado, o MachineHealthCheck marca a Machine correspondente como não saudável. O controller de Machine então remove o objeto Machine, o que faz o provider de infraestrutura destruir a VM. O controller do MachineSet percebe que o número de réplicas está abaixo do desejado e cria uma nova Machine, que passa pelo ciclo completo de provisionamento.

É um processo de autorrecuperação por design, sem intervenção humana. O cluster de workload fica temporariamente com menos capacidade, mas o scheduler do Kubernetes reagenda os Pods em nodes saudáveis.

**O que pode dar errado**: o MachineHealthCheck tem um limite `maxUnhealthy` para evitar remoções em cascata. Se muitos nodes estiverem não saudáveis ao mesmo tempo (o que pode indicar uma partição de rede, e não falha dos nodes), ele não remove nenhum. É um mecanismo de segurança, mas significa que você precisa investigar manualmente quando o limite é ultrapassado.

### Nível 2: queda do controller do provider

Um controller de provider de infraestrutura (por exemplo, CAPD, CAPV, CAPA) cai ou reinicia. O Pod do controller normalmente é gerenciado por um Deployment do Kubernetes, então ele é reiniciado automaticamente. Durante essa janela, a reconciliação daquele provider fica parada: qualquer criação, remoção ou atualização de Machine pendente trava.

Geralmente é algo passageiro. Quando o controller se recupera, ele volta a processar a sua fila de trabalho. Machines que estavam no meio do provisionamento podem precisar recomeçar, dependendo de até onde o provider chegou antes de cair.

**O que pode dar errado**: se a queda for causada por um bug disparado pelo estado de um objeto específico (por exemplo, um nil pointer no spec de uma determinada Machine), o controller entra em crash loop. A correção é aplicar um patch no objeto que causa a queda ou atualizar o provider. É um caso em que os logs do controller são essenciais.

### Nível 3: cluster de gerenciamento degradado

O próprio cluster de gerenciamento deixa de estar saudável: o etcd perde o quorum (em um cluster de gerenciamento com vários nodes), uma diferença de versão nos CRDs causa erros no API server, ou um upgrade parcial deixa os controllers em um estado inconsistente.

Isso é mais perigoso que a queda de um provider porque afeta *todas* as operações do CAPI, e não só um provider. Os clusters de workload continuam rodando (são independentes), mas todas as operações de ciclo de vida param: sem escala, sem upgrades, sem substituição de nodes, sem rotação de certificados.

**O que pode dar errado**: a perda de quorum do etcd no cluster de gerenciamento é o cenário mais crítico. Com um etcd de 3 membros, perder 2 significa não ter mais escrita: o API server vira somente leitura. Os objetos do CAPI existem, mas não podem ser modificados. Se você tem um cluster de gerenciamento com um único node (comum em desenvolvimento e até em alguns ambientes de produção), qualquer falha no control plane significa a perda total das operações do CAPI.

### Nível 4: cluster de gerenciamento perdido, ou só os seus Secrets

A falha mais severa cobre um espectro: em um extremo, a perda total do cluster de gerenciamento (etcd destruído, nodes apagados); no outro, a perda dos Secrets críticos com os nodes do cluster ainda rodando. Para o gerenciamento do ciclo de vida, o resultado é o mesmo nos dois casos.

Imagine perder só o Secret da CA do cluster (`<cluster-name>-ca`). O cluster de gerenciamento continua de pé. `kubectl get clusters` ainda funciona. Mas o controller do CAPI não consegue mais emitir certificados para o cluster de workload. A próxima tentativa de provisionar um node, a próxima rotação de certificados, a próxima reconciliação de Machine que precise de uma nova credencial TLS: tudo falha. A chave da CA é a raiz de todos os certificados do cluster de workload. Sem ela, você não consegue adicionar nodes, rotacionar certificados que estão expirando nem substituir máquinas com falha. O cluster fica congelado no lugar.

Essa situação é *pior* do que parece, porque pode passar despercebida. O cluster de workload continua atendendo tráfego hoje. A falha só aparece na próxima operação de ciclo de vida, ou quando os certificados começam a expirar.

No cenário de perda total, os clusters de workload continuam rodando, mas o `kubectl` contra o cluster de gerenciamento devolve "connection refused". Nos dois casos, com a perda dos Secrets ou do cluster inteiro, não há como avançar sem um backup desses Secrets.

É por isso que o Velero faz parte dessa arquitetura, e por isso o escopo do backup importa: fazer backup só dos objetos do CAPI não basta. Os Secrets dos certificados precisam estar incluídos.

**Por que você não pode usar uma nova CA no lugar**: é tentador pensar que qualquer certificado de CA válido serviria, bastando gerar uma nova CA autoassinada e seguir em frente. Isso está errado. Os nodes existentes do cluster de workload passaram pelo bootstrap usando a CA *original*. Cada certificado de kubelet, cada certificado do API server e cada certificado de cliente nesses nodes foi assinado por aquela chave privada específica. As âncoras de confiança dos nodes são fixadas no momento do bootstrap, no ConfigMap `cluster-info` do kubeadm. Uma nova CA, mesmo estruturalmente válida, não será confiável para esses nodes, e os certificados que ela assinar serão rejeitados. A CA original não é só *uma* CA; ela é *a* CA com a qual aqueles nodes foram criados. A restauração precisa recuperar exatamente os bytes originais.

## Estratégia de recuperação com o Velero

### O que o Velero faz

O Velero é um projeto da CNCF que faz backup e restauração de recursos do Kubernetes e de dados de volumes persistentes. No contexto do CAPI, ele faz backup do estado desejado do cluster de gerenciamento: os objetos no etcd que descrevem os seus clusters de workload, mais os Secrets e certificados que os protegem.

Ele guarda os backups em um object storage compatível com S3 (AWS S3, GCS, MinIO ou qualquer endpoint compatível). É fundamental que esse storage seja *externo* à infraestrutura do cluster de gerenciamento. Se o storage do backup estiver na mesma infraestrutura que falha, o backup falha junto.

### O que incluir no backup

Um backup do Velero para um cluster de gerenciamento do CAPI precisa capturar quatro categorias de recursos.

**Objetos principais do CAPI**: Cluster, MachineDeployment, MachineSet, Machine, com os seus status e conditions. Eles definem o estado desejado dos seus clusters de workload.

**Recursos específicos do provider**: DockerCluster, DockerMachine (ou VSphereCluster, VSphereMachine, AWSCluster, AWSMachine etc.). Eles contêm a configuração de infraestrutura que liga os objetos do CAPI às VMs de verdade.

**Secrets e certificados**: todos os Secrets com o label `cluster.x-k8s.io/cluster-name`, incluindo as chaves da CA, da CA do etcd e da CA do front proxy, as chaves de assinatura das service accounts, os kubeconfigs de admin e os tokens de bootstrap. Esses são os recursos *mais críticos* do backup: sem eles, nem uma restauração perfeita dos objetos do CAPI devolve o acesso aos seus clusters de workload. Os cinco Secrets de certificados, sozinhos, são suficientes para restabelecer todo o gerenciamento do ciclo de vida; nenhum outro dado no cluster de gerenciamento importa mais.

**CRDs**: as Custom Resource Definitions de todos os tipos do CAPI e dos providers. Os CRDs precisam ser restaurados antes dos custom resources que dependem deles. O Velero cuida dessa ordem automaticamente.

Na prática, você pode limitar o escopo do backup com `--include-namespaces` e `--include-resources`, para pegar exatamente os namespaces do CAPI, os cinco tipos de Secret e os tipos de objeto do CAPI, em vez de fazer um backup do cluster inteiro. Um backup menor é mais rápido, mais fácil de auditar e deixa explícita a relação entre o escopo do backup e a superfície de falha: o que você salva é exatamente o que perderia.

### O que não confundir

O Velero faz backup da visão que o *cluster de gerenciamento* tem dos clusters de workload: os objetos e Secrets do CAPI. Ele não faz backup dos dados do etcd dos clusters de workload, do estado dos Pods em execução nem dos dados das aplicações. Esses precisam da sua própria estratégia de backup (possivelmente também com o Velero, mas rodando nos próprios clusters de workload).

Snapshots de VM (snapshots do vSphere, snapshots de EBS) são um complemento, não um substituto. Eles capturam o estado da infraestrutura, mas não o modelo de objetos do CAPI. Você precisa dos dois para uma recuperação de desastres completa.

### Frequência dos backups

A frequência dos backups depende da sua tolerância à perda de dados (RPO, Recovery Point Objective). Pense no que muda entre um backup e outro: novos clusters criados, máquinas escaladas, upgrades aplicados, certificados rotacionados. Para a maioria dos ambientes, backups diários com retenção de 7 dias são um bom ponto de partida. Ambientes com mudanças frequentes no ciclo de vida dos clusters podem precisar de backups mais frequentes.

O Velero suporta agendamentos no formato cron: `velero schedule create daily-mgmt --schedule="0 2 * * *"` cria um backup todos os dias às 2h da manhã.

### O fluxo de recuperação

{% <devlab.diagram id="recovery-flow" label="Fluxo de recuperação" description="Detectar a perda, criar um novo cluster de gerenciamento, pausar o Cluster, restaurar a partir do storage externo, retomar e adotar as máquinas em execução"> %}
flowchart LR
  detect[Detectar] --> boot[Bootstrap<br/>novo cluster kind<br/>clusterctl init, Velero]
  boot --> pause[Pausar<br/>spec.paused=true]
  pause --> restore[Restaurar<br/>velero restore<br/>--existing-resource-policy=update]
  restore --> unpause[Retomar]
  unpause --> adopt[Adotar]
  store[(S3 / MinIO<br/>fora do cluster)] --> restore
{% </devlab.diagram> %}

A recuperação da perda total de um cluster de gerenciamento segue uma sequência curta de passos.

**Passo 1 — Detectar**: o cluster de gerenciamento está inacessível. Os comandos `kubectl` contra ele devolvem connection refused ou timeout. Os clusters de workload continuam atendendo tráfego; verifique isso de forma independente, com kubeconfigs salvos ou acesso direto aos nodes.

**Passo 2 — Bootstrap**: provisione um novo cluster de gerenciamento. A infraestrutura não precisa ser idêntica, mas ele precisa rodar a mesma versão do CAPI e os mesmos providers. Instale o CAPI e os providers com `clusterctl init`, usando as mesmas versões do original. Instale o Velero e aponte-o para o local onde estão os seus backups.

**Passo 2.5 — Pausar antes de restaurar (crítico)**: antes de rodar a restauração, pause a reconciliação do CAPI no cluster afetado:

```bash
kubectl patch cluster <cluster-name> -n default \
  --type=merge -p '{"spec":{"paused":true}}'
```

Esse passo não é óbvio, mas é essencial. Os controllers do CAPI foram feitos para se autorrecuperar: quando o Secret da CA some, o controller percebe a ausência e o gera de novo em segundos, criando uma CA nova e estruturalmente válida. Parece útil, mas cria uma armadilha durante a restauração. Quando você roda o `velero restore`, já existe uma CA gerada pelo CAPI no lugar. O comportamento padrão do Velero é pular recursos que já existem, então ele pula a CA original. O cluster de gerenciamento passa a ter uma CA *nova*, enquanto os nodes existentes do cluster de workload têm certificados assinados pela CA *original*. O bootstrap de novos nodes falha. As operações com certificados falham em silêncio. A divergência passa despercebida até que algo quebre.

Pausar o cluster suspende toda a reconciliação do CAPI e impede que a CA seja gerada de novo durante a janela de restauração.

**Passo 3 — Restaurar**: rode `velero restore create --from-backup <backup-name> --existing-resource-policy=update`. A flag `--existing-resource-policy=update` é uma proteção extra: mesmo que um recurso já exista (por exemplo, se o cluster não foi pausado a tempo, ou se uma restauração parcial deixou um estado antigo), o Velero o sobrescreve com a versão do backup em vez de pulá-lo. O Velero restaura primeiro os CRDs, depois os Secrets e depois os custom resources. Os objetos do CAPI e os certificados originais são recriados no etcd do cluster de gerenciamento.

**Passo 4 — Retomar**: quando a restauração terminar, tire o cluster da pausa:

```bash
kubectl patch cluster <cluster-name> -n default \
  --type=merge -p '{"spec":{"paused":false}}'
```

Os controllers retomam a reconciliação com a cadeia de certificados correta no lugar.

**Passo 5 — Adotar**: os controllers do CAPI começam a reconciliar, descobrem que a infraestrutura descrita pelos objetos Machine *já existe* (as VMs estão rodando, os clusters de workload estão saudáveis) e adotam os recursos existentes em vez de criar novos. Os certificados restaurados permitem que o cluster de gerenciamento se autentique nos clusters de workload e retome o gerenciamento do ciclo de vida.

A adoção pode levar alguns minutos, enquanto os controllers processam as suas filas. Qualquer Machine que estava no meio do provisionamento quando a CA foi perdida (o bootstrap falhou porque não havia CA disponível) fica presa no estado `BootstrapFailed` e precisa ser removida manualmente; o MachineDeployment cria uma substituta, que completa o bootstrap com a CA restaurada. Acompanhe com `clusterctl describe cluster <name>` e espere as conditions convergirem.

### Testando a sua recuperação

Um backup não testado não é um backup, é uma esperança. A recomendação é testar o fluxo completo de recuperação a cada trimestre: suba um novo cluster de gerenciamento em um ambiente de teste, restaure a partir de um backup de produção e verifique se os controllers adotam os clusters de workload existentes sem interrupção.

O repositório [velero-mcp](https://github.com/knabben/velero-mcp) automatiza todo esse fluxo com o provider Docker, em um ambiente seguro para praticar e validar o procedimento de recuperação.

## Transformando o RPO em um fato medido: um servidor MCP para o Velero

Uma meta de RPO em um documento é só uma promessa. Nada avisa que o backup da noite passada falhou até você precisar dele. O repositório [velero-mcp](https://github.com/knabben/velero-mcp) tem um pequeno servidor MCP (Model Context Protocol) que compara os backups com essa meta, para que um agente possa responder "como está o nosso RPO?" a partir dos objetos Backup do cluster.

Ele foi feito com o FastMCP e criado a partir do [kmcp](https://kagent.dev/docs/kmcp). A regra por trás dele é simples: autonomia total no lado seguro, só recomendações no lado destrutivo. Criar e listar backups é seguro. Restaurar pode sobrescrever o estado atual com um estado mais antigo, então quem decide é uma pessoa.

### As três ferramentas

- **`trigger_backup`** cria um objeto `Backup` do Velero e, por padrão, espera ele terminar. Depois grava metadados no próprio objeto, como uma annotation: duração, quantidade de recursos, avisos e erros, a revisão do GitOps quando há Flux ou Argo CD, e as imagens de container em execução nos namespaces do backup.
- **`list_backups`** avalia cada backup em relação ao RPO do seu tier. Devolve o `recommended_backup`, o backup completo mais recente que cumpre o RPO e ainda corresponde ao que está rodando agora. Se nenhum backup cumprir a meta, devolve o mais recente com `rpo_breached: true`, o que deve ser tratado como um alerta.
- **`restore_backup`** só recomenda. Sem `confirm=true`, devolve apenas um plano, com a fase e os namespaces do backup, e não muda nada no cluster.

{{ <site.figure src="images/kagent-recommended-backup.png" alt="A interface do kagent mostrando backup-scheduled-5 como o melhor backup para a recuperação, concluído no namespace kube-system" caption="O agente recomenda o backup completo mais recente que cumpre o RPO e corresponde ao cluster." light={true} /> }}

### Políticas

As metas ficam no bloco `policies` do `kmcp.yaml`. Cada tier tem um RPO e um RTO, e cada namespace aponta para um tier:

```yaml
policies:
  default_tier: standard
  tiers:
    critical:
      rpo_minutes: 60
      rto_minutes: 15
    standard:
      rpo_minutes: 1440
      rto_minutes: 240
  # Namespaces not listed use default_tier
  namespace_tiers:
    payments: critical
```

É uma simples tabela de consulta, então a verificação não depende do raciocínio de um modelo. Quando um backup cobre vários namespaces, vale o tier mais rígido. O valor de RTO é só informativo por enquanto, porque o servidor ainda não mede testes de restauração.

### Duas proteções na restauração

A primeira proteção está na ferramenta: o `restore_backup` só cria o objeto `Restore` quando é chamado com `confirm=true`.

A segunda está no agente. O `agent.yaml` lista a ferramenta em `requireApproval`, então o [kagent](https://kagent.dev/) pede a aprovação de uma pessoa antes de a chamada rodar, seja qual for a decisão do modelo:

```yaml
tools:
  - type: McpServer
    mcpServer:
      kind: MCPServer
      name: velero
      namespace: kagent
      toolNames:
        - trigger_backup
        - list_backups
        - restore_backup
      requireApproval:
        - restore_backup
```

{{ <site.figure src="images/kagent-restore-summary.png" alt="A interface do kagent mostrando que restore-backup-scheduled-5 foi concluído a partir de backup-scheduled-5" caption="Depois da aprovação, o agente roda a restauração e informa o resultado." light={true} /> }}

### Fazendo o deploy

Você precisa de um cluster com o Velero, o kmcp e o kagent instalados. Quatro comandos instalam o servidor, as suas permissões e o agente:

```bash
$ kmcp deploy mcp --apply
$ kubectl get mcpserver velero
$ kubectl apply -f rbac.yaml
$ kubectl apply -f agent.yaml -n kagent
```

Não pule o `rbac.yaml`. O controller do kmcp cria a ServiceAccount e um ClusterRoleBinding que aponta para um ClusterRole chamado `velero`, mas não tem como saber de quais permissões uma ferramenta customizada precisa, então não cria esse ClusterRole. Sem ele, toda chamada de ferramenta falha com `403 Forbidden`.

O arquivo dá acesso aos objetos `Backup` e `Restore` do Velero, além de leitura dos workloads e dos recursos de GitOps. Para conferir, pergunte ao API server em nome da ServiceAccount:

```bash
$ kubectl auth can-i list backups.velero.io \
    --as=system:serviceaccount:<namespace>:velero
```

## Rodando a demo

{% <devlab.diagram id="velero-demo-sequence" label="Sequência da demo" description="Os scripts, do bootstrap à verificação: backup, perda simulada da CA e restauração"> %}
sequenceDiagram
  participant Op as Operador<br/>(scripts)
  participant Mgmt as Cluster de gerenciamento<br/>controllers CAPI e CAPD
  participant Vel as Velero<br/>(cluster de gerenciamento)
  participant S3 as MinIO<br/>(cluster de workload)
  participant WL as Cluster de workload<br/>(CAPD)
  Op->>Mgmt: 01 bootstrap: kind e clusterctl init
  Note over Op,WL: 02 cluster de workload
  Op->>Mgmt: aplica o Cluster e o seu ClusterClass
  Mgmt->>Mgmt: cria os objetos de control plane e Machine
  Mgmt->>Mgmt: guarda -ca, -etcd, -proxy, -sa, -kubeconfig
  Mgmt->>WL: inicia as máquinas Docker, bootstrap com kubeadm
  Note over Op,WL: 03 instala o Velero
  Op->>S3: instala o MinIO, cria o bucket
  Op->>Vel: velero install, apontando para o MinIO
  Vel->>S3: verifica o BackupStorageLocation
  Note over Op,WL: 04 backup
  Op->>Mgmt: patch no Cluster spec.paused=true
  Op->>Vel: velero backup create --selector cluster-name
  Vel->>Mgmt: lê os Secrets e objetos do CAPI
  Vel->>S3: envia o backup
  Vel-->>Op: Backup Completed
  Op->>Mgmt: patch no Cluster spec.paused=false
  Note over Op,WL: 05 simula a falha
  Op->>Mgmt: patch no Cluster spec.paused=true
  Op->>Mgmt: remove o Secret -ca
  Mgmt--xWL: falha: sem novos nodes ou certificados
  WL->>WL: segue atendendo tráfego
  Note over Op,WL: 06 recupera
  Op->>Vel: velero restore create, só Secrets
  Vel->>S3: busca o backup
  Vel->>Mgmt: grava de volta o Secret -ca original
  Vel-->>Op: Restore Completed
  Op->>Mgmt: patch no Cluster spec.paused=false
  Mgmt->>WL: reconcilia com a CA original
  Note over Op,WL: 07 verifica
  Op->>Mgmt: confere os cinco Secrets, lê -kubeconfig
  Op->>WL: kubectl get nodes com esse kubeconfig
  WL-->>Op: lista de nodes
{% </devlab.diagram> %}

O [repositório velero-mcp](https://github.com/knabben/velero-mcp) traz nove scripts numerados, em `scripts/`, que percorrem o ciclo de vida completo:

| Script | O que faz | Parte da palestra |
|--------|-------------|--------------|
| `00-prereqs.sh` | Verifica se as cinco ferramentas estão instaladas e nas versões mínimas | Antes da apresentação |
| `01-bootstrap.sh` | Cria o cluster de gerenciamento no kind e inicializa o CAPI com o provider Docker | Ciclo de vida no Cluster API |
| `02-workload-cluster.sh` | Provisiona o cluster de workload com CAPD, mostra a árvore de objetos e os cinco Secrets da CA | Ciclo de vida no Cluster API |
| `03-velero-install.sh` | Instala o MinIO (S3 local) e o Velero, sem credenciais de nuvem | Recuperação com o Velero |
| `04-backup.sh` | Faz um backup direcionado do Velero, só com os Secrets de certificados e os objetos do CAPI | Recuperação com o Velero |
| `05-simulate-failure.sh` | Pausa a reconciliação do CAPI, remove o Secret da CA do cluster de workload (com confirmação) e mostra o erro do controller | Onde as coisas quebram |
| `06-recover.sh` | Roda a restauração do Velero com `--existing-resource-policy=update` e tira o CAPI da pausa, para que os controllers reconciliem com a CA original restaurada | Recuperação com o Velero |
| `07-verify.sh` | Extrai o kubeconfig dos Secrets restaurados e verifica o acesso ao cluster de workload | Recuperação com o Velero |
| `08-cleanup.sh` | Remove todos os clusters kind, containers e arquivos gerados | Depois da demo |

Pré-requisitos: Docker, kind, kubectl, clusterctl e o CLI do velero. Não é preciso nenhuma conta de nuvem. A demo completa leva cerca de 15 minutos.

A simulação de falha (`05-simulate-failure.sh`) tem como alvo o Secret da CA do cluster, em vez de destruir o cluster de gerenciamento inteiro. Assim o ponto fica mais claro: é o *estado criptográfico*, e não os nodes do cluster, que forma a parte insubstituível do gerenciamento do ciclo de vida.

Pausar antes da remoção e retomar depois da restauração não é encenação: resolve um problema operacional real. O loop de autorrecuperação do CAPI gera uma CA que falta em segundos. Sem a pausa, a CA gerada de novo disputa com o Velero, e o Velero pula a original. Os nodes de workload existentes então rejeitam a nova CA, porque os seus próprios certificados foram assinados pela original. A pausa elimina essa disputa; a flag `--existing-resource-policy=update` é uma proteção extra para ambientes em que a pausa pode não ter acontecido a tempo.

## Referências

- [When Clusters Break, a palestra](https://www.youtube.com/watch?v=Cw_gez2_YO4)
- [knabben/velero-mcp](https://github.com/knabben/velero-mcp)
- [Documentação do Cluster API](https://cluster-api.sigs.k8s.io/)
- [Diagnóstico no Cluster API](https://cluster-api.sigs.k8s.io/user/guide/providers/observability.html)
- [Troubleshooting do Cluster API](https://cluster-api.sigs.k8s.io/user/guide/troubleshooting.html)
- [clusterctl describe cluster](https://cluster-api.sigs.k8s.io/reference/clusterctl/commands/describe-cluster.html)
- [Documentação do Velero](https://velero.io/docs/)
- [Velero no GitHub](https://github.com/velero-io/velero)
- [Documentação do kmcp](https://kagent.dev/docs/kmcp)
