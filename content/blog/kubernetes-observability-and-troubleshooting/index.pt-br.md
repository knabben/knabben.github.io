+++
title = "Por dentro de um cluster: traces, métricas, logs e chaos"
description = "Rastreie um Pod com OpenTelemetry, colete métricas e logs e teste um controller com chaos e pprof."
date = 2024-06-13

[taxonomies]
series = ["Kubernetes Under the Hood"]   # tags come from the English version, index.md
+++

Quando um cluster entra em produção, a pergunta deixa de ser "funciona?" e passa a ser "como vou saber quando não funcionar, e por quê?". Neste post, configuro o OpenTelemetry em um cluster, faço o tracing do API server, do kubelet e do containerd, coleto métricas com o Prometheus (incluindo o vCenter), envio logs para fora do cluster com o Fluent Bit e depois uso esses sinais para testar um controller: um teste de performance, um experimento de chaos com o Chaos Mesh e um perfil do pprof que mostra para onde vai o tempo.

## Observabilidade

Cunhado em 1960 por R.E. Kalman, no artigo "On the General Theory of Control Systems", o termo observabilidade é definido na teoria de controle como a medida de quão bem os estados internos de um sistema podem ser inferidos a partir das suas saídas externas. A ideia foi usada em toda a indústria e aplicada por décadas. Para quem tiver curiosidade, as RFCs do Simple Network Management Protocol (3411-3418) foram publicadas em 2002.

A observabilidade ajuda o operador a entender de fora o que acontece dentro de um sistema, com mais ferramentas e recursos para resolver problemas. Ela responde a perguntas como: qual é o tempo médio das requisições do serviço? Ou: qual foi o uso máximo de CPU do servidor no momento do timeout? Diante da quantidade absurda de dados extraída desses sistemas, o fator humano (o observador) é crucial nos sistemas modernos, aliado a ferramentas robustas e integradas. Sridharan, no relatório Distributed Systems Observability, enumera algumas características e fatos sobre a telemetria dos sistemas distribuídos modernos, aqui em tradução livre:

- *Nenhum sistema complexo está totalmente saudável.*
- *Sistemas distribuídos são patologicamente imprevisíveis.*
- *É impossível prever a infinidade de estados de falha parcial em que as várias partes do sistema podem acabar.*
- *A falha precisa ser aceita em todas as fases, do projeto do sistema à implementação, aos testes, à implantação e à operação.*
- *A facilidade de depuração é um pilar da manutenção e da evolução de sistemas robustos.*

Um antipadrão comum em times de desenvolvimento é acompanhar só as fases iniciais de um sistema distribuído, adicionando testes unitários, linters e testes de UX no CI, ignorar que ele vai rodar em produção e torcer para que alguém cuide do resto. Do ponto de vista da operação, os próximos passos podem ser implantar esse código em um ambiente de staging, executar mais testes de integração, revisar as feature flags e, ao promover o sistema para produção, acompanhar suas partes críticas com observabilidade e alertas. Complexidade custa caro.

A infraestrutura e o código das aplicações emitem "sinais" que descrevem o estado mensurável e as atividades do sistema ao longo do tempo; na indústria de observabilidade, eles são conhecidos como os "três pilares": *traces*, *métricas* e *logs*. Um quarto pilar, o profiling, está em pesquisa. Telemetria são os sinais (dados) e comportamentos extraídos desses sistemas. Nesse contexto, a instrumentação é o que permite que um sistema emita dados de telemetria. Este post se concentra no OpenTelemetry, projeto da CNCF, como framework de observabilidade para sistemas modernos.

### OpenTelemetry

Esse framework é um conjunto de APIs, SDKs, ferramentas e especificações usado para instrumentar, gerar, coletar e tratar dados de telemetria. É o segundo maior projeto da CNCF e está em incubação no momento em que escrevo. O projeto nasceu da fusão do OpenTracing com o OpenCensus, e os logs foram adicionados depois à especificação. O objetivo é evitar o vendor lock-in e ter uma API padronizada e pouco acoplada para o gerenciamento da telemetria.

O projeto se divide em API e SDK. A API é uma biblioteca voltada ao usuário, desacoplada daquela que gera os dados de telemetria. Ela é distribuída para várias linguagens de programação, com interfaces públicas, e pode ser importada em aplicações e bibliotecas de terceiros. O SDK é a implementação da API fornecida pelo projeto, instalado e gerenciado dentro da aplicação do usuário. Se só a API for importada, sem um SDK configurado, nenhum dado de telemetria é produzido (no-op).

Instalar essas bibliotecas na aplicação e habilitar a coleta de telemetria é o que chamamos de instrumentar o código. Isso pode ser feito com código, instalando a API e o SDK, disponíveis para uma lista grande de linguagens, ou com soluções zero-code, também conhecidas como autoinstrumentação. Nesse caso, dependendo da linguagem, são usados programas eBPF, monkey patching e runtime hooks para instrumentar o código de forma transparente, sem alterá-lo.

A segunda parte do pipeline é exportar e salvar os dados de telemetria externamente. Como cada sinal envia dados em um formato diferente, é preciso um collector para receber, processar e exportar esses dados, em um formato normalizado, para o armazenamento. O projeto Collector oferece uma forma plugável e independente de fornecedor de fazer isso: um conjunto de *receivers* coleta os dados, os *processors* são transformadores opcionais, e os *exporters* exportam em diferentes formatos, usando OTLP e outros protocolos conhecidos.

{% <devlab.diagram id="otel-pipeline" label="Pipeline do OpenTelemetry" description="Serviços, componentes do Kubernetes e infraestrutura enviam telemetria ao collector, que exporta métricas, traces e logs para os seus backends"> %}
flowchart LR
  svc[Microsserviços] -->|OTLP| col[OpenTelemetry Collector<br/>receivers · processors · exporters]
  k8s[Componentes do Kubernetes] -->|OTLP| col
  infra[Infraestrutura<br/>ex.: receiver do vCenter] --> col
  third[Serviços de terceiros] -->|OTLP| col
  col -->|métricas| tsdb[(Prometheus)]
  col -->|traces| tdb[(Jaeger)]
  col -->|logs| logs[(Backend de logs)]
{% </devlab.diagram> %}

A forma recomendada de instalar o collector e iniciar o pipeline do OpenTelemetry no cluster é usar o operator do Kubernetes. Para este experimento, o Jaeger, que recebe os traces, também é instalado pelo seu operator:

```bash
# Install cert-manager
CM_VERSION=v1.15.0
CM_URL=https://github.com/cert-manager/cert-manager/releases/download/${CM_VERSION}/cert-manager.yaml
kubectl apply -f ${CM_URL}
# Install Open-Telemetry operator
OTEL_VERSION=latest
OTEL_URL=https://github.com/open-telemetry/opentelemetry-operator/releases/${OTEL_VERSION}/download/opentelemetry-operator.yaml
kubectl apply -f ${OTEL_URL}
# Install Jaeger
JAEGER_VERSION=v1.57.0
JAEGER_URL=https://github.com/jaegertracing/jaeger-operator/releases/download/${JAEGER_VERSION}/
kubectl create namespace observability || true
kubectl create -n observability -f ${JAEGER_URL}jaeger-operator.yaml
kubectl create -n observability -f simplest.yaml

# Create the OpenTelemetry Collector
$ kubectl apply -f - <<EOF
apiVersion: opentelemetry.io/v1alpha1
kind: OpenTelemetryCollector
metadata:
  name: simplest
spec:
  config: |
    receivers:
      otlp:
        protocols:
          grpc:
            endpoint: 0.0.0.0:4317
          http:
            endpoint: 0.0.0.0:4318
    processors:
      probabilistic_sampler:
        sampling_percentage: 50
      batch:
        timeout: 100ms
    exporters:
      otlp/jaeger:
        endpoint: simplest-collector.observability.svc.cluster.local:4317
        tls:
          insecure: true
    service:
      pipelines:
        traces:
          receivers: [otlp]
          processors: [probabilistic_sampler, batch]
          exporters: [otlp/jaeger]
EOF
```

### Tracing do Kubernetes

A observabilidade tem nos traces um componente fundamental, que permite ao operador acompanhar o caminho exato de uma requisição dentro da aplicação. Esses pontos de observação costumam ser definidos por eventos. O registro da requisição pode conter vários metadados, que enriquecem o contexto do evento. A menor unidade do tracing é o span (ou trace span); ele pode ser um span raiz ou estar aninhado a partir da raiz, definindo uma hierarquia de spans com relação de pai e filho. Quando esses spans levam contexto entre sistemas diferentes e exportam esses dados de telemetria, temos o tracing distribuído; no OpenTelemetry, isso acontece por meio da propagação de contexto. O span pode conter atributos customizados e, principalmente, um Trace ID, que identifica a hierarquia de spans, gerado no span raiz e propagado para os filhos; um Span ID, identificador único do span; e atributos de tempo, como o timestamp de criação e a duração.

Desde a v1.27, o Kubernetes pode produzir telemetria de tracing usando o OpenTelemetry Protocol e um exporter gRPC. Esta seção mostra como habilitar essa instrumentação nos componentes do Kubernetes com o OTel Collector configurado antes. O API server pode ser configurado para enviar traces ao collector pelo receiver OTLP, na porta 4317; os spans são coletados pelo receiver e enviados ao Jaeger pelo exporter. Para isso, a flag abaixo precisa ser habilitada no arquivo */etc/kubernetes/manifests/kube-apiserver.yaml*. Antes da modificação, confira alguns pontos: a nova pasta *otel* precisa estar montada como volume na especificação do API server; a funcionalidade está em Beta desde a v1.27, mas verifique se o feature gate está habilitado; e, por último, o host precisa conseguir resolver o DNS de *svc.cluster.local*, para que seja possível usar o registro DNS do Service a partir do node:

```yaml
# Save to /etc/kubernetes/otel/kube-apiserver.yaml
apiVersion: apiserver.config.k8s.io/v1beta1
kind: TracingConfiguration
endpoint: otel-collector.default.svc.cluster.local:4317
samplingRatePerMillion: 1000000
---
# Edit the manifest /etc/kubernetes/manifests/kube-apiserver.yaml
apiVersion: v1
kind: Pod
metadata:
  name: kube-apiserver
  namespace: kube-system
spec:
  containers:
  - command:
    - kube-apiserver
    …
    - --tracing-config-file=/etc/kubernetes/otel/kube-apiserver.yaml
    - -v=4
```

O [post sobre o API server](@/blog/inside-the-api-server/index.pt-br.md) explica como ele trata uma requisição. Para fechar esta seção, habilite os traces do containerd e do kubelet. Isso dá um recurso poderoso para depurar e acompanhar o ciclo de vida do Pod por toda a stack distribuída. Com o Cluster API, o comum é aplicar essas mudanças de configuração nos nodes com runtime extensions ou JSON Patches.

```yaml
# For Kubelet change the /var/lib/kubelet/config.yaml
kind: KubeletConfiguration
…
featureGates:
  KubeletTracing: true
tracing:
  endpoint: otel-collector.default.svc.cluster.local:4317
  samplingRatePerMillion: 1000000
```

```toml
# For containerd, edit /etc/containerd/config.toml
[plugins."io.containerd.grpc.v1.cri".containerd.runtimes.runc]
  runtime_type = "io.containerd.runc.v2"
  base_runtime_spec = "/etc/containerd/cri-base.json"
  [plugins."io.containerd.grpc.v1.cri".containerd.runtimes.runc.options]
    SystemdCgroup = true
[plugins."io.containerd.tracing.processor.v1.otlp"]
    endpoint = "otel-collector.default.svc.cluster.local:4317"
    protocol = "grpc"
    insecure = true
```

Neste exemplo, um novo Pod é criado; o span raiz é o Kubelet chamando o RuntimeService/RunPodSandbox do containerd via gRPC, pela Container Runtime Interface. O evento contém metadados sobre o ID do sandbox, e é fácil observar que a chamada levou cerca de 410,6 ms para criar um Pod no node, com 99% desse tempo gasto no containerd. Quanto mais spans e atributos, mais fácil fica localizar a origem exata do problema. O [primeiro post](@/blog/what-happens-when-a-pod-starts/index.pt-br.md) desta série explica o caminho no runtime.

{{ <site.figure src="images/trace-runpodsandbox.png" alt="Trace no Jaeger do kubelet chamando RunPodSandbox no containerd, com cerca de 409 ms" /> }}

### Métricas

Esse sinal dá informações quantitativas sobre o estado do sistema e é, provavelmente (junto com os logs), o tipo de telemetria mais antigo e comum na observabilidade. Ele serve como um Service Level Indicator (SLI) bom e rápido para depuração, alertas e análise de performance. A métrica tem um nome, um valor em um ponto no tempo e dimensões (tags), e o momento em que ela é coletada é conhecido como metric event. Há vários instrumentos para esses eventos, como counters, gauges e histogramas, que permitem resumir e visualizar diferentes perspectivas dos dados. Sinais de telemetria são usados em TI e em outras áreas, como a medicina, em que instrumentos como monitores modulares acompanham os sinais vitais dos pacientes nas UTIs dos hospitais.

O Prometheus, projeto da CNCF criado no SoundCloud em 2012, coleta sinais de métricas e os armazena como séries temporais, em um formato multidimensional. Sua linguagem de consulta própria, a PromQL, permite construir consultas complexas e dinâmicas, com agregações. O Grafana é outro projeto open source, para análise e visualização gráfica interativa dos dados, com integração completa com o Prometheus como backend; foi lançado em 2014 por Torkel Ödegaard. A instalação dos dois projetos está fora do escopo deste post; as instruções estão nos sites oficiais.

O projeto Kubernetes oferece métricas de todos os componentes do sistema, apenas no formato do Prometheus. Esses dados costumam ficar no endpoint /metrics dos componentes do control plane e do data plane. A outra API é a Metrics API, no grupo metrics.k8s.io, que oferece um conjunto básico de métricas para ferramentas como o kubectl top, o *HorizontalPodAutoscaler* e o *VerticalPodAutoscaler*. Algumas peças críticas do pipeline de métricas do Kubernetes são o *cAdvisor*, um daemon antigo responsável por coletar, agregar e expor as métricas dos containers no Kubelet, e o *metrics-server*, um addon do cluster que coleta a telemetria do Kubelet para agregá-la no endpoint da Metrics API. Vale citar a KEP 2371, CRI Pod Container Stats, que coleta a telemetria da CRI em vez do cAdvisor, tirando essa responsabilidade do código-fonte do Kubelet. O API Server faz proxy das requisições para os endpoints do Kubelet, o que dá acesso ao endpoint de métricas do node; ele pode ser usado, por exemplo, como endpoint de service discovery do Prometheus:

```bash
$ kubectl get --raw "/api/v1/nodes/<node-name>/proxy/metrics"
…
# HELP kubelet_containers_per_pod_count [ALPHA] The number of containers per pod.
# TYPE kubelet_containers_per_pod_count histogram
kubelet_containers_per_pod_count_bucket{le="1"} 10
kubelet_containers_per_pod_count_bucket{le="2"} 13
kubelet_containers_per_pod_count_bucket{le="4"} 14
kubelet_containers_per_pod_count_bucket{le="8"} 14
kubelet_containers_per_pod_count_bucket{le="16"} 14
kubelet_containers_per_pod_count_bucket{le="+Inf"} 14
```

O projeto "contrib" do Collector reúne à parte todos os componentes externos (receivers, exporters etc.), enquanto o *Collector* padrão, instalado pelo operator, contém só os componentes principais. O *contrib* é lançado em outro ritmo, e as imagens OCI são diferentes, porque incluem componentes customizados. O *vCenter Receiver* é um deles e permite coletar métricas da API do vCenter; o exemplo a seguir as exporta para o Prometheus, no endpoint /metrics, na porta TCP 8889.

```yaml
    receivers:
      vcenter:
        username: readonlyuser@vsphere.local
        password: <password>
        endpoint: https://<vcenter-api>
        collection_interval: 1m
        tls:
          insecure: true
    exporters:
      prometheus:
        endpoint: "0.0.0.0:8889"
        send_timestamps: true
        metric_expiration: 180m
        enable_open_metrics: true
        add_metric_suffixes: false
    service:
      pipelines:
        metrics:
          receivers: [vcenter]
          processors: []
          exporters: [prometheus]
```

{{ <site.figure src="images/vcenter-vm-count.png" alt="Gráfico do Prometheus com a média de VMs ligadas no vSphere em 30 minutos" /> }}

A captura de tela acima mostra, direto no painel do Prometheus, um exemplo de PromQL simples que calcula o número médio de máquinas virtuais no vSphere em um determinado período. O Prometheus também oferece alertas, que podem ser disparados com base em limites das métricas e integrados a sistemas de mensagens em tempo real, para aliviar os plantões dos operadores.

### Enviando logs para fora do cluster

Logs registram as informações de um evento de forma qualitativa, com armazenamento flexível dos metadados relacionados. O trade-off é uma latência maior em comparação com os outros sinais. Eles contêm timestamps, textos e metadados, e podem ser estruturados (o recomendado) ou não estruturados. Um conceito histórico fundamental é o nível de severidade: Error, Warning, Info e Debug definem a importância do registro. Eventos, sistemas, acessos, servidores e aplicações finais da infraestrutura geram registros de log. É possível correlacioná-los com os outros sinais de observabilidade, o que ajuda muito o operador a encontrar problemas com facilidade; isso pode ser feito pelo horário de execução nos diferentes sinais ou pelo contexto de execução, incluindo o TraceID como metadado do registro de log. Quanto mais ligados os sinais, mais fácil é correlacioná-los.

O Kubernetes permite que os componentes do sistema registrem os eventos que acontecem no cluster. Em cada componente, a verbosidade dos logs é configurada pelas opções da biblioteca *klog*. Há uma migração em andamento para logs estruturados, que permite adicionar metadados key=value à linha de log para enriquecer o contexto. No caso dos workloads, o Kubelet é responsável pela rotação dos logs dos containers e os mantém localmente até serem removidos do node. Ou seja, depois de um tamanho predefinido (containerLogMaxSize e containerLogMaxFiles), os logs mais antigos dos workloads são apagados do sistema para respeitar esse limite.

Para não perder o histórico, envie os logs para uma solução centralizada. O CIS Benchmark Distribution Independent Linux exige esse controle na seção 4.2, "ensuring rsyslog is configured to send logs to a remote log host". No lugar dos daemons do Linux, surgiram novas soluções para a nuvem, com a vantagem de serem mais flexíveis e rodarem em vários sistemas operacionais. Esta seção analisa o Fluent Bit, uma solução leve e altamente escalável, graduada na CNCF, para processar e encaminhar logs (e métricas), muito usada na nuvem e em clusters Kubernetes. O Fluent Bit se integra ao OpenTelemetry Collector, encaminhando os registros locais para o receiver correspondente do Collector; o exemplo a seguir mostra uma configuração do Fluent Bit e a integração com o Collector:

```bash
# Install fluent-bit with HELM, overwriting the default values.
$ helm repo add fluent https://fluent.github.io/helm-charts
$ helm upgrade --install fluent-bit \
 fluent/fluent-bit -f fluent-bit-values.yaml
```

```yaml
# fluent-bit-values.yaml
config:
  inputs: |
    [INPUT]
        Name tail
        Path /var/log/containers/*.log
        Parser docker
        Tag kube.*
        Mem_Buf_Limit 5MB
        Skip_Long_Lines On
    [INPUT]
        Name systemd
        Tag host.*
        Systemd_Filter _SYSTEMD_UNIT=kubelet.service
        Read_From_Tail On
  outputs: |
    [OUTPUT]
        Name              stdout
        Match             *
    [OUTPUT]
        Name    forward
        Host    otel-collector.default.svc.cluster.local
        Port    8006
        Match *
```

```yaml
# In the contrib Collector, enable the receiver for logs
    receivers:
      fluentforward:
        endpoint: 0.0.0.0:8006
    service:
      pipelines:
        logs:
          receivers: [fluentforward]
```

## Troubleshooting e testes

Encontrar um problema em produção costuma ser uma habilidade subjetiva, que depende do conhecimento do operador sobre o funcionamento interno do sistema, as métricas e os problemas passados. Quando surge um novo problema com sintomas parecidos, o operador segue passos semelhantes aos que já deram certo. Com sorte, alguma documentação e uma base de conhecimento saem disso no final. Algumas metodologias foram criadas para mapear a lógica desses procedimentos e dar uma ideia inicial de por onde começar a análise. Dois métodos bem conhecidos são usados há bastante tempo no Kubernetes:

- O método USE costuma ser usado para identificar gargalos em sistemas e infraestrutura. A sigla significa *Utilization* (utilização), a porcentagem do tempo em que o recurso está ocupado; *Saturation* (saturação), o grau de trabalho extra que o recurso tem, muitas vezes esperando na fila; e *Errors* (erros), a quantidade de eventos de erro.
- O método RED é mais usado no monitoramento de microsserviços. A sigla significa *Rate* (taxa), o número de requisições por segundo; *Errors* (erros), o número de requisições que falham; e *Duration* (duração), o tempo que as requisições levam.

Outro mapeamento muito popular são os Golden Signals: *latência*, o tempo necessário para atender uma requisição; *tráfego*, uma medida da demanda sobre o sistema; *erros*, a taxa de requisições que falham; e *saturação*, a medida da pressão sob a qual o sistema está trabalhando. Como exemplo, vamos verificar a saturação do disco de um node enquanto um arquivo grande é gravado nele. Aqui, a saturação do disco é o quanto o I/O está esperando na fila, medida em porcentagem. Qualquer valor acima de 100% é considerado sinal de anomalia. A medida pode ser usada para disparar um alarme e iniciar uma análise. Nesse ponto, o operador ainda não sabe o que está causando a sobrecarga de I/O no disco. Esses dashboards estão disponíveis nos mixins do node-exporter.

A consulta PromQL usada é:

```promql
rate(
   node_disk_io_time_weighted_seconds_total{
         device="sda"
       }[$__rate_interval]) /
     scalar(
       count(
     rate(
       node_disk_io_time_weighted_seconds_total{
         device="sda"
           }[$__rate_interval]
         )
       )
     )
```

{{ <site.figure src="images/disk-io.png" alt="Gráfico do Grafana com a saturação de IO do disco sda, com três picos enquanto um arquivo grande é gravado" /> }}

No Cluster API Provider vSphere, as flags a seguir precisam ser habilitadas tanto para as métricas, com o Prometheus, quanto para o profiling; na última seção deste post, exploramos o profiling para depurar um controller em execução:

```yaml
      - --metrics-bind-addr=0.0.0.0:8080
      - --profiler-address=0.0.0.0:6060
```

A *workqueue* é uma fila simples fornecida pelo *client-go* e usada pelo controller-runtime e pelo controller do Cluster API Provider vSphere. Todos os novos objetos observados por esse controller vão para a fila, e o monitoramento dessa estrutura de dados está disponível junto com outras métricas de webhooks e endpoints HTTP. Algumas das métricas disponíveis:

- *workqueue\_work\_duration\_seconds\_bucket* é um histograma do tempo, em segundos, que leva para processar um item da workqueue.
- *workqueue\_queue\_duration\_seconds\_bucket* é um histograma do tempo que um item espera na *workqueue* até o CAPV pegá-lo.
- *workqueue\_adds\_total* é o número de adições tratadas pela workqueue. Valores altos, combinados com longos períodos de espera, podem indicar um problema no processamento.
- *workqueue\_depth* é o tamanho da *workqueue*, ou seja, o número de ações esperando para serem processadas.
- *controller\_runtime\_reconcile\_time\_seconds\_bucket* é a duração de cada reconciliação, por controller.
- *controller\_runtime\_reconcile\_total* é o número total de reconciliações, por controller.

### Testes de performance

O primeiro teste é a avaliação de performance, ou benchmarking. Ele mede a performance geral do sistema inteiro, com suas integrações, em vez de focar em partes individuais. O objetivo é simular workloads reais e entender como o sistema se comporta sob pressão. O teste mede velocidade, throughput e latência, para identificar e eliminar gargalos no sistema. Vale notar que o teste de carga é um teste de pós-produção necessário nas arquiteturas modernas, como qualquer outro tipo de teste.

Para fazer um teste de performance, crie um plano e estabeleça limites com base na sua linha de base. Defina a frequência dos testes e automatize-os com um sistema de integração contínua (CI). Defina o ambiente em que os testes vão rodar continuamente. Se não for possível testar direto em produção, use um cenário o mais próximo possível dela. Antes de seguir, pense no que vai testar e identifique os pontos de entrada críticos do sistema. Pense também em como os subsistemas interagem entre si. Garanta uma instrumentação consistente do código em todos os pontos e integrações essenciais. O OpenTelemetry ou um service mesh fornecem sinais de telemetria sem exigir mudanças na aplicação; o tracing distribuído é uma ótima forma de entender as interações do sistema e como elas se comportam sob pressão. Tenha também um dashboard ou outra ferramenta de relatórios fácil de compartilhar entre os times. Com o relatório em mãos, lembre-se do objetivo: encontrar e eliminar esses problemas de performance com testes contínuos.

Há muitas ferramentas para executar esses testes na prática, como o *fortio* ou o *tsenart/vegeta*. Com os certificados de cliente, dá para simular a criação de objetos com requisições HTTP ao API Server. Este exemplo mostra a função de reconcile do controller *VSphereMachine* sob várias requisições simuladas. Podemos observar o aumento das operações por minuto e da latência no processamento de cada item da *workqueue*. O objeto não é totalmente reconciliado, porque os campos são falsos, então espere números mais altos. Na linha de base, esses valores são zero se não há processamento. Embora o exemplo seja simples, as métricas podem ser usadas para comparar, de forma padronizada, o resultado base com o dos testes de performance executados nos controllers.

```promql
# Reconciliations per minute
sum by(name) (
   rate(workqueue_work_duration_seconds_count{
     job="capv", name="vspheremachine"
       }[$__rate_interval])
     )
# Success requests
sum by(controller, job)   (increase(
  controller_runtime_reconcile_total{
    job="capv", result!="error", controller="vspheremachine"
  }[$__rate_interval])
)
# Failed requests
sum by(controller, cluster) (increase(
  controller_runtime_reconcile_total{
    job="capv", result="error", controller="vspheremachine"
  }[$__rate_interval])
)
```

{{ <site.figure src="images/recon-ops.png" alt="Gráfico do Grafana com as reconciliações de vSphereMachine, cerca de 105 por minuto e sem falhas" /> }}

{{ <site.figure src="images/recon-duration.png" alt="Gráfico do Grafana com a duração das reconciliações de vSphereMachine, em torno de 880 ms em média" /> }}

### Testes de chaos

A engenharia do caos (chaos engineering) consiste em introduzir erros de propósito em um ambiente para observar como a aplicação lida com eles. É uma disciplina que permite introduzir falhas controladas em produção para detectar problemas antes que eles aconteçam. Isso é diferente do teste de performance, que se concentra em avaliar o desempenho do sistema em condições normais.

Seguindo os princípios do chaos testing, podemos criar um plano parecido com o dos testes de performance: formule uma hipótese com base na linha de base, monte um plano e escolha o ambiente para executar os testes. Testes de pós-produção são difíceis de conduzir em produção e precisam ser planejados com cuidado, com um raio de impacto controlado. Teste com eventos do mundo real, como latência, Pods fora do ar, falhas de DNS ou de I/O etc. Se possível, implemente testes contínuos e, no mínimo, garanta que não haja regressões nem impactos significativos nos componentes críticos a cada versão.

Este exemplo usa o Chaos Mesh, outro projeto da CNCF, que traz vários tipos de simulação de injeção de falhas para ambientes Kubernetes. Depois da instalação, este CR adiciona uma latência de 10 s às requisições do Cluster API vSphere Provider ao endpoint do vCenter; durante o experimento, você pode testar, por exemplo, a criação de um novo cluster ou o escalonamento de VMs. Não veremos as mudanças de fato durante o teste, porque não há comunicação com o vCenter para executar as operações via *govmomi*. Algumas perguntas para o relatório podem surgir durante e depois do experimento:

- O que observamos e validamos depois que o vCenter volta ao normal?
- O controller reconcilia o novo estado corretamente? Qual é a sua capacidade de resiliência?
- Há novas tentativas de reconciliação da operação? Por quanto tempo?
- O controller entra em CrashLoopBackOff?

```yaml
apiVersion: chaos-mesh.org/v1alpha1
kind: NetworkChaos
metadata:
  name: vcenter-delay
  namespace: capv-system
spec:
  action: delay
  delay:
    correlation: "0"
    jitter: 0s
    latency: 10s
  direction: to
  duration: 60s
  mode: all
  externalTargets:
  - "<vsphere-ip>"
  selector:
    namespaces:
    - capv-system
```

### Profiling em Golang

Segundo a documentação do OpenTelemetry, um profile é um método para inspecionar dinamicamente o comportamento e a performance do código de uma aplicação em tempo de execução. O profiling contínuo dá visibilidade sobre o uso de recursos no nível do código e permite armazenar, consultar e analisar os dados ao longo do tempo e por diferentes atributos. O projeto planeja adicionar esse sinal em breve.

O Golang oferece um servidor HTTP para extrair dados de profiling em tempo de execução. No Cluster API v1.6, uma nova flag, diagnostics-address, foi introduzida para expor o endpoint do *pprof* e permitir mudar dinamicamente o nível de log em produção. No Cluster API Provider vSphere, a flag foi habilitada na configuração acima, na porta TCP 6060.

Há diferentes profiles: CPU, memória, blocks, goroutines e traces. Eles permitem detectar e corrigir gargalos de forma visual e iterativa. Neste exemplo, queremos analisar e verificar a falta de comunicação com o vCenter. Com um profile de rede do endpoint *pprof* do CAPV, conseguimos identificar a call stack do timeout. Essas chamadas não são óbvias, então é essencial ter um entendimento básico do sistema por trás delas.

Para coletar e visualizar os dados de profiling, você pode usar o endpoint do CAPV com um port-forward local; o Golang também tem um mecanismo nativo para visualizar os dados:

```bash
$ kubectl port-forward -n capv-system deploy/capv-controller-manager 6060
$ curl "http://localhost:6060/debug/pprof/trace?seconds=60" > trace.out
$ go tool trace trace.out
2024/06/13 11:24:45 Parsing trace...
2024/06/13 11:24:45 Splitting trace...
2024/06/13 11:24:45 Opening browser. Trace viewer is listening on http://127.0.0.1:42787
```

{{ <site.figure src="images/pprof-trace.png" alt="Grafo de chamadas do pprof: 30 segundos gastos no transporte HTTP abrindo a conexão TLS com o vCenter pelo cliente SOAP" /> }}

## Resumo

- A observabilidade se apoia em traces, métricas e logs; o OpenTelemetry padroniza como eles são produzidos e coletados.
- Os componentes do Kubernetes podem exportar traces via OTLP, mostrando o caminho completo de uma requisição ou da inicialização de um Pod pelo API server, kubelet e containerd.
- O Prometheus e o OpenTelemetry Collector cobrem as métricas, incluindo infraestrutura como o vCenter, e o Fluent Bit envia os logs para fora antes que a rotação do node os apague.
- Testes de performance, experimentos de chaos e profiles do pprof transformam esses sinais em respostas sobre onde um controller fica lento ou falha.

## Leitura complementar

- [Documentação do OpenTelemetry](https://opentelemetry.io/docs/)
- [Traces dos componentes do sistema Kubernetes](https://kubernetes.io/docs/concepts/cluster-administration/system-traces/)
- [Chaos Mesh](https://chaos-mesh.org/)
- [Profiling de programas em Go](https://go.dev/blog/pprof)
