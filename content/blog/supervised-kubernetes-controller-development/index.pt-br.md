+++
title = "Desenvolvimento supervisionado de controladores Kubernetes: do incidente à spec"
description = "Tráfego premium no Istio, o script que o quebrou, o diagnóstico do kagent e uma spec feita de incidentes."
date = 2026-09-03

[taxonomies]
series = ["Kubernetes Under the Hood"]   # tags come from the English version, index.md
+++

Este post acompanha a minha palestra na GopherCon LATAM 2026, "Desenvolvimento Supervisionado de Controladores Kubernetes". Ele segue uma funcionalidade desde um pedido apressado até um controller em produção: a prioridade do tráfego premium em uma mesh Istio, o shell script que foi ao ar primeiro e a quebrou, os agentes que diagnosticaram a falha e o fluxo guiado por spec que transformou cada causa raiz em um requisito. A empresa e o prazo são fictícios. O código, os alertas, os agentes e as specs são reais, e tudo roda em um cluster kind local a partir de [knabben/istio-qos](https://github.com/knabben/istio-qos).

## O pedido

Quinta-feira, 14h57. Faltam dois meses para a Black Friday, e o CTO quer um plano até as 16h:

> "Precisamos que o tráfego da quote-api tenha prioridade para os clientes premium antes da Black Friday."

A `quote-api` é o endpoint que um marketplace chama para listar produtos e preços, exatamente o tipo de leitura que é martelada durante uma promoção, e o checkout premium não pode ficar esperando atrás dela.

A war room divide o trabalho entre três times, com o mesmo prazo, sexta-feira:

- **Desenvolvimento** é dono da `quote-api`. Os Pods dela precisam de um label `tier`, `high` ou `standard`, aplicado automaticamente.
- **Engenharia de plataforma** é dona da mesh. O Istio roteia o tráfego east-west por esse label.
- **Observabilidade** constrói alertas com as métricas que já existem acima da camada de aplicação.

O desenvolvimento entrega primeiro. É também a parte que quebra.

## Como o Istio transforma um label em prioridade

Prioridade, aqui, significa isolamento, não escalonamento. As requisições premium não furam uma fila: o único Service `quote-api` é dividido em dois clusters independentes do Envoy, e cada requisição cai em exatamente um deles. Os dois não compartilham fila nem pool de conexões.

| Objeto do Istio | A pergunta que ele responde |
|---|---|
| **VirtualService** (host `quote-api`) | Para onde vai esta requisição? Lê o header `user-type: premium` e escolhe um subset. |
| **DestinationRule** (subsets high / standard) | Quem pode atender? Cada subset contém os Pods do Service selecionados por label: `tier: high`, `tier: standard`. |
| **Endpoints** (por Pod) | Quais Pods existem agora? O istiod observa os Pods Ready e reavalia o seletor de labels a cada mudança. |
| **Envoy** (sidecars) | Executa. Recebe rota, cluster e endpoints e escolhe um destino, se existir algum. |

O subset é uma lista dinâmica de Pods, montada a partir dos labels. Estes são os dois objetos que você escreve:

```yaml
# config/samples/tier-routing.yaml (trimmed)
kind: DestinationRule
spec:
  host: quote-api.default.svc.cluster.local
  subsets:
    - name: high-priority-pods
      labels: { tier: high }
    - name: standard-pods
      labels: { tier: standard }
      trafficPolicy:
        connectionPool:
          tcp:
            maxConnections: 5
          http:
            http1MaxPendingRequests: 5
            maxRequestsPerConnection: 2
        outlierDetection:
          consecutive5xxErrors: 3
          interval: 10s
          baseEjectionTime: 30s
          maxEjectionPercent: 100
---
kind: VirtualService
spec:
  hosts:
    - quote-api.default.svc.cluster.local
  http:
    - name: premium-route
      match:
        - headers:
            user-type:
              exact: premium
      route:
        - destination:
            host: quote-api.default.svc.cluster.local
            subset: high-priority-pods
    - name: standard-route     # default — no match clause
      route:
        - destination:
            host: quote-api.default.svc.cluster.local
            subset: standard-pods
```

O tier standard ganha um bulkhead: no máximo 5 conexões mais 5 requisições pendentes, e o Envoy rejeita o excedente com `503 UO` em vez de enfileirar para sempre. Ele também ganha outlier detection, que tira um Pod por 30 segundos depois de três 5xx seguidos. O tier high não tem nenhum limite, e uma rajada contra o `standard-pods` não tem como chegar aos Pods premium, porque eles não estão na lista de endpoints daquele cluster.

Em uma janela de 30 segundos capturada durante um pico, o `premium-client` manteve 4,29 requisições por segundo, sem nenhum 503. O `regular-client` recebeu, a cada segundo, 295,52 respostas 200 e 80,51 respostas 503.

{{ <site.figure src="images/kiali-premium-traffic.gif" alt="Grafo de tráfego do Kiali com as requisições premium indo para os Pods high-priority e as standard para os Pods standard" caption="Tráfego premium e standard dividido em dois subsets no Kiali." /> }}

Vários labels aparecem na demo, mas só um deles decide a rota:

| Label | Quem lê | O que faz |
|---|---|---|
| `tier: high` ou `standard` | Os subsets do DestinationRule | A decisão de roteamento. Sem ele, o Pod sai do subset na hora. |
| `app: quote-api` | O seletor do Service | Mantém os dois tiers sob um único Service. |
| `version: high` ou `standard` | Pessoas, o Kiali e, mais adiante, o diagnóstico | Diz de qual Deployment o Pod veio. Não afeta o roteamento. |
| `istio-injection: enabled` | O webhook de injeção do Istio, no namespace | Sem o sidecar, o VirtualService nunca é aplicado, e o tier é ignorado. |

O que isso não faz, de propósito: nenhum dos dois Deployments da `quote-api` define requests ou limits de recursos, então os tiers dividem igualmente a CPU e a memória do node. O isolamento está na camada de roteamento e conexão da mesh. Um pico grande o bastante para esgotar o node ainda pode degradar os dois.

## O label que faltava

Todo o mecanismo depende de um único label no Pod, e os times continuam entregando Pods sem ele:

```yaml
# hack/era0/scratch-workload.yaml (trimmed)
kind: Deployment
metadata:
  name: era0-scratch-workload
spec:
  template:
    metadata:
      labels: { app: era0-scratch-workload }   # deliberately: no tier label here
```

{{ <site.figure src="images/pods-missing-tier.png" alt="Saída do kubectl get pods com três Pods, dois com tier high e um sem tier" caption="Três Pods do mesmo workload: dois têm o label tier, um não." /> }}

Veja o que acontece com um Pod sem o label, passo a passo:

{% <devlab.diagram id="missing-tier-chain" label="Cadeia de falha do label ausente" description="Um Pod sem o label tier continua Ready, mas sai do subset high, o cluster do Envoy fica vazio e toda requisição premium recebe um 503"> %}
flowchart LR
  k8s["Kubernetes<br/>Pod criado sem tier<br/>passa no readiness, serve tráfego"] --> eds["istiod EDS<br/>seletor tier: high não o encontra<br/>Pod sai do subset high"]
  eds --> cds["Envoy CDS + EDS<br/>o cluster high ainda existe<br/>membership 0"]
  cds --> resp["Resposta do Envoy<br/>503 no_healthy_upstream<br/>flag UH em 100% do premium"]
{% </devlab.diagram> %}

Um label ausente encolhe o subset. Quando o último some, o subset fica vazio. Os Pods continuam Ready o tempo todo, e a rota premium está certa, mas não aponta para nada. O Envoy responde a toda requisição premium com `503 no_healthy_upstream`, e só os clientes pagantes são atingidos.

O sintoma se parece com o problema original, mas a causa é oposta. Antes, o tráfego premium enfileirava atrás do standard: um problema de latência. Agora, o label ausente esvazia o subset: um problema de disponibilidade.

## A primeira solução: um shell script

O time de desenvolvimento coloca isto no ar às 18h30. Funciona em staging e na máquina local:

```bash
# hack/era0/label-loop.yaml
while true; do
  kubectl label pods --all -n default tier=high --overwrite
  sleep 60
done
```

Ele roda como um Deployment, com uma imagem do kubectl e cluster-admin. Cada parte tem um custo:

- **`--all -n default`** lista todos os Pods do namespace a cada passada, tenha algo mudado ou não. Também dá o mesmo tier a todos os Pods, inclusive aos standard.
- **`--overwrite`** é um PATCH às cegas. Sem a verificação do `resourceVersion`, nenhum conflito é detectado.
- **`sleep 60`** limita todo reparo a uma janela de polling fixa no código.

Isso dá a ele três formas de falhar:

1. **Escreve tarde.** A cada rollout, um Pod novo fica sem o label por até 60 segundos. Ele existe para o Service e não existe para o subset high, então há um pico de 503 no premium a cada deploy, que depois some sozinho. Ninguém abre um ticket.
2. **Escreve às cegas.** Alguém com pressa roda um `kubectl label` com o seletor errado e apaga o `tier` dos Pods premium. O subset high esvazia de uma vez, e o loop repõe o label até um minuto depois, sem nunca saber que algo deu errado.
3. **Não fala.** O `kubectl label` nunca retorna um 409, e o loop não expõe métrica, log estruturado nem evento. O primeiro sinal é um cliente premium ligando.

Na Black Friday, esses 60 segundos a cada deploy são vendas que não acontecem, no único dia para o qual o projeto existe.

## Os alertas do time de observabilidade

Antes de um labeler melhor, o time precisa enxergar. A observabilidade parte de dois dados. O kube-state-metrics roda com `--metric-labels-allowlist=pods=[tier]`, então o label vira uma dimensão do `kube_pod_labels`: essa é a intenção. O `envoy_cluster_membership_healthy` do Envoy diz quantos membros um subset tem de fato: essa é a realidade. Sobre eles, há três alertas:

```yaml
# deploy/monitoring/tier-rules.yaml (trimmed)
- alert: TierDataPlaneMismatch
  expr: |
    count(kube_pod_labels{namespace="default", label_tier="high"}
          * on(namespace,pod) kube_pod_status_ready{condition="true"})
    !=
    max(envoy_cluster_membership_healthy{cluster_name=~".*high-priority-pods.*"})
  for: 1m

- alert: TierHighSubsetEmpty          # the mismatch's paging extreme
  expr: |
    max(envoy_cluster_membership_healthy{cluster_name=~".*high-priority-pods.*"}) == 0
  for: 30s

- alert: TierLabelFlapping
  expr: |
    changes(kube_pod_labels{namespace="default", label_tier=~".+"}[10m]) > 3
  for: 2m
```

- **TierDataPlaneMismatch**: os Pods com label e Ready não batem com os membros do subset no Envoy. Usa o máximo entre os sidecars e espera um minuto para tolerar o atraso do EDS.
- **TierHighSubsetEmpty**: zero endpoints no subset high, então toda requisição premium está tomando um 503 agora.
- **TierLabelFlapping**: alguém ou algo está reescrevendo o tier em ciclos curtos.

Todo o resto (taxas de 409 e 429, profundidade da workqueue, mudanças de label) fica como recording rules: é evidência, não acorda ninguém. Um detalhe que custa uma tarde: por padrão, os sidecars do Istio não expõem as métricas de membership, então os Pods clientes precisam de uma annotation `proxyStatsMatcher`, ou os alertas não têm o que ler.

{{ <site.figure src="images/prometheus-tier-alerts.png" alt="Página de alertas do Prometheus com TierDataPlaneMismatch disparando e TierHighSubsetEmpty e TierLabelFlapping inativos" caption="Os alertas de tier no Prometheus, com o TierDataPlaneMismatch disparando." light={true} /> }}

O alerta diz qual predicado quebrou. O diagnóstico precisa dizer o objeto, o campo e quem escreveu.

## Diagnóstico automático com o kagent

O [kagent](https://kagent.dev) é um projeto da CNCF, Apache 2.0, e um framework de agentes nativo do Kubernetes. Um Agent é um custom resource com um `systemMessage`, uma lista de tools e um `modelConfig`, versionado no git e aplicado com o kubectl. Nenhum agente fala direto com o cluster; toda chamada segue o mesmo pipeline:

- **Agent**: um custom resource que só declara o prompt, as tools e o modelo.
- **MCP server**: um custom resource que é só um endereço, uma URL e um timeout.
- **Tool server**: um Pod no cluster. Cada tool é uma função com schema, e é a única coisa que o agente pode chamar.
- **Sistema alvo**: o API server, o Prometheus, a configuração do Istio. As credenciais avaliadas aqui são as do tool server.

O pipeline completo é uma pequena orquestração multiagente:

{% <devlab.diagram id="diagnosis-pipeline" label="Pipeline de diagnóstico" description="O Alertmanager chama um pequeno adaptador que abre uma sessão do kagent com um agente coordenador, que usa três subagentes e um tool server MCP"> %}
flowchart LR
  am["Alertmanager<br/>três alertas de tier"] -->|webhook| ad["alert-adapter<br/>abre uma sessão"]
  ad -->|A2A| coord["mesh-priority-diagnostician<br/>coordenador"]
  coord --> k8s["k8s-agent<br/>Pods e eventos"]
  coord --> istio["istio-agent<br/>DestinationRules e proxy"]
  coord --> obs["observability-agent<br/>PromQL nas recording rules"]
  coord --> tools["mesh-priority-tools (MCP)<br/>as tools de evidência"]
{% </devlab.diagram> %}

O kagent não tem um receiver do Alertmanager, então o `alert-adapter` faz a ligação. Para cada alerta disparado, ele faz duas chamadas: um `POST /api/sessions`, que abre uma sessão com o coordenador, e um `message/send` do A2A, com os labels e as annotations do alerta. Nenhum agente fica em um loop de polling. O Prometheus observa, o agente reage, e o custo acompanha o número de incidentes.

A pessoa de plantão abre a sessão, lê um diagnóstico pronto e faz perguntas na mesma conversa. O coordenador e o tool server só têm `get`, `list` e `watch` no RBAC, então quem garante o somente leitura é o API server, e não o prompt.

O coordenador, `mesh-priority-diagnostician`, traz a árvore de decisão e o contrato de saída: a causa raiz nomeada e a evidência que a sustenta. O estado dos tiers vem de três tools do MCP server, construído com o kmcp:

- **`check_subset`**: quantos endpoints saudáveis o subset tem agora, lido no Envoy, não no Kubernetes. É a realidade.
- **`get_qos_coverage`**: quantos Pods deveriam ter o label, quantos têm, quais Pods de fora o carregam e quem o escreveu por último, segundo o `managedFields`. É a intenção, e a autoria.
- **`get_access_flags`**: a response flag dominante do Envoy, a taxa de 409 e a taxa de mudança do label. `UH` separa recusa de lentidão.

As tools são poucas e devolvem valores pequenos de propósito. O modelo precisa de números que diferenciem as causas, não de megabytes de configuração de proxy.

### A árvore de decisão

A árvore fica no git, em `deploy/kagent/diagnostic-frame.md`, e é renderizada no prompt do agente. Ela pede oito entradas. Estes são os valores de um incidente gravado, em que alguém tinha removido o label dos dois Pods premium:

| Entrada | Tool | Valor |
|---|---|---|
| `endpoints` | `check_subset` | 0 |
| `candidate_ready` | `get_qos_coverage` | 2 |
| `labeled_ready` | `get_qos_coverage` | 0 |
| `last_writer` | `get_qos_coverage` | null, `writer_undetectable: true` |
| `extraneous_labeled` | `get_qos_coverage` | 0 |
| `dominant_flag` | `get_access_flags` | `-` (sem padrão de tráfego) |
| `conflict_rate_5m` | `get_access_flags` | 0.0 |
| `label_change_rate_10m` | `get_access_flags` | 0 |

O agente compara esses valores com cinco galhos, em ordem:

| Galho | Quando corresponde |
|---|---|
| Sobrescrita externa por um patch cego | O subset está vazio, alguns Pods ainda têm o label, a flag é `UH`, não há conflitos e o último escritor é um patch client |
| Label removido por completo | Os Pods existem e estão Ready, nenhum tem o label e não há conflitos nem mudanças |
| Pod estranho | Um Pod de fora do workload carrega o label |
| Lacuna de cobertura | Há Pods ainda esperando o label dentro da janela de poll |
| Dois escritores em disputa | O label muda mais de 3 vezes em 10 minutos |

Aqui, o primeiro galho falha em uma cláusula, `labeled_ready > 0`, e o segundo corresponde: `candidate_ready > 0`, `labeled_ready == 0`, sem conflitos, sem mudanças. A especificidade vem da eliminação. Zero conflitos e zero mudanças descartam uma disputa entre escritores, e dois candidatos Ready descartam um workload que simplesmente não existe. Sem isso, o achado seria apenas "o tier sumiu".

{{ <site.figure src="images/kagent-alert-session.gif" alt="Demo de um alerta disparando e de uma sessão do kagent que lista a evidência, percorre a árvore de decisão e aponta o galho do label removido por completo" caption="Demo: o TierHighSubsetEmpty dispara, e a sessão do kagent percorre a árvore até o achado." light={true} /> }}

O achado também diz o que não tem como saber. O Kubernetes apaga a entrada do `managedFields` quando um campo é removido, então nada registra quem tirou o label. O agente informa isso e indica os audit logs do API server, em vez de chutar um nome.

### Reconhecido ou provisório

Um aviso importante: a árvore não é executada, o modelo infere com ela. É probabilístico, não programático. A LLM pode pular um galho ou inventar uma folha, então isso serve para triagem, nunca para ação. Duas regras a mantêm honesta: um galho só corresponde se todas as cláusulas forem verdadeiras e, quando nenhum corresponde, o achado é marcado como **provisional** e vai para uma pessoa.

É assim que a árvore cresce, e dois dos cinco galhos vieram de incidentes reais no cluster, em 4 de agosto de 2026:

1. **O label removido por completo.** A tool procurava os Pods pelo label `tier`; quando o label sumia, ela não via nada. Agora ela os encontra pela identidade, `version=high`, e verifica o label à parte. Em um replay, o agente se convenceu de um galho que tinha uma cláusula falsa. A regra rígida sobre as cláusulas foi escrita naquele dia.
2. **O label perdido.** Um Pod gerador de carga tinha recebido `tier=high` à mão. Todos os números do workload pareciam perfeitos, 2 candidatos, 2 com label, 2 endpoints, e o `TierDataPlaneMismatch` continuava disparando. Virou o terceiro galho.

{{ <site.figure src="images/decision-tree-walk.png" alt="O agente rejeitando os dois primeiros galhos e chegando ao terceiro, o do Pod estranho que carrega o label tier" caption="O segundo incidente: o workload está saudável, e só o terceiro galho corresponde." light={true} /> }}

{{ <site.figure src="images/diagnostic-finding.png" alt="Um achado do kagent com status recognized, que aponta o Pod premium-client com o label tier por engano" caption="O achado aponta o Pod estranho, com a evidência que o sustenta." light={true} /> }}

Cada galho novo é revisado por uma pessoa em um pull request e comitado com a sua origem. O agente nunca edita os próprios critérios. Para encontrar a próxima lacuna mais cedo, o `hack/chaos/` continua quebrando o label ao acaso: remove, troca ou escreve lixo, a cada 90 segundos.

### Cada causa raiz é uma invariante

Cada causa raiz que o agente encontra é uma possível invariante para o desenvolvedor:

| Causa raiz | Invariante | No controller |
|---|---|---|
| Sobrescrita por um patch cego | Nenhuma atualização pode ser perdida | Server-side apply que é dono só do label |
| Pods sem o label dentro da janela de poll | Watch, não polling | Um watch nos Pods e nos dois custom resources |
| O script morreu de madrugada: quatro horas sem reconciliação | Level-triggered e observável | Métricas, eventos e logs estruturados para cada escrita |
| Um LIST completo a cada passada | A carga cresce com a mudança, não com o tamanho do cluster | Leituras do cache do informer, escrita só quando há diff |
| Split brain entre dois escritores | Somente um escritor ativo | Leader election, obrigatória na inicialização |

O agente propõe uma explicação baseada em evidências. Uma pessoa continua no processo (human in the loop) e decide.

## Desenvolvimento guiado por spec

No spec-driven development, a spec declara as invariantes junto com os critérios que as falsificariam, e as verificações rodam automaticamente contra qualquer implementação candidata. Antes, o código era o produto, e a spec era um rascunho: escrita, usada e esquecida. Agora, a spec é o artefato central, e o código é uma saída dela, rastreável de volta.

O [Spec Kit do GitHub](https://github.com/github/spec-kit) (MIT, CLI `specify`, mais de 30 agentes) transforma cada etapa em um comando, e cada etapa deixa um arquivo no repositório:

- **`/speckit-constitution`** escreve `.specify/memory/constitution.md`: os princípios que governam tudo o que vem depois.
- **`/speckit-specify`** escreve `spec.md`: o que construir, e por quê, sem stack.
- **`/speckit-plan`** escreve `plan.md`: a stack e a arquitetura escolhida.
- **`/speckit-tasks`** escreve `tasks.md`: a lista de tarefas derivada do plano.
- **`/speckit-implement`** executa as tarefas até o código.

A constitution é onde uma lição da operação vira regra. Esta proíbe escritas redundantes (traduzida do original em inglês):

> O controller NÃO PODE escrever um label cujo valor seja idêntico ao que já está no Pod. Toda escrita redundante de label dispara um push de configuração xDS do Istio; em escala de frota, isso produz uma tempestade de pushes que degrada todo o control plane da mesh.

Ela também trata a oscilação do label (flicker) como um P0 e exige um teste que prove que um label já correto gera zero escritas.

A palestra segue a ordem da história. O repositório cresceu em outra, ao longo de seis specs:

| Spec | O que acrescentou |
|---|---|
| `001-kind-istio-setup` | Um cluster kind reproduzível, com registry e Istio |
| `002-pod-label-controller` | O controller: server-side apply, leituras seguras do cache, leader election |
| `003-podlabeler-bug-baseline` | A mesma ideia com três bugs propositais: lost update, leitura de cache desatualizado, sem leader election |
| `004-kmcp-k8s-debug` | O MCP server, para depurar esses bugs ao vivo |
| `005-kagent-auto-diagnosis` | O coordenador, o alert-adapter e a árvore de decisão |
| `006-label-definition-controller` | O vocabulário como dado, e a primeira spec que parte de achados anteriores |

Os três bugs da `003` continuam em `act1/` de propósito. Os mesmos testes que falham ali passam no controller de verdade, em `internal/controller/bug_regression_test.go`.

### Incidentes que alimentam a spec

A última peça fecha o ciclo. O `/speckit-specify` e o `/speckit-clarify` escreviam requisitos contra qualquer incidente que estivesse na frente de quem digitava. Agora, um hook, o `speckit-history-findings`, ligado em `.specify/extensions.yml`, roda antes dos dois e chama uma tool MCP sobre o histórico de sessões do próprio kagent, a `list_diagnostic_findings`.

1. Você roda o `/speckit-specify` de sempre. Ninguém digita nada extra nem precisa se lembrar de um passo.
2. O hook dispara sozinho, com `optional: false`, e busca os achados no histórico do kagent. Se o kagent não estiver acessível, ele avisa em uma linha e segue em frente.
3. O achado relevante entra na spec, com a sessão citada enquanto o requisito é escrito.

{{ <site.figure src="images/speckit-incident-history.gif" alt="Demo no terminal do Spec Kit listando achados anteriores do kagent antes de escrever a spec" caption="Demo: o /speckit-specify traz os achados de incidentes anteriores para a spec (velocidade 2x)." /> }}

A spec `006` foi a primeira escrita assim. Ela abre com uma seção "Prior Findings", que cita as sessões do kagent de 4 de agosto de 2026 e chega a uma conclusão útil: todos aqueles incidentes eram sobre aplicar o label, nenhum sobre defini-lo. A lacuna estava antes disso, porque mudar o nome do label ou os seus valores ainda exigia editar código Go.

A spec não depende mais de alguém se lembrar do incidente. É a diferença entre uma spec escrita de memória e uma spec escrita a partir de evidências.

## O resultado: tráfego premium declarado, garantido e monitorado

O controller que sai disso substitui o shell script por dois custom resources. Um diz quem tem autoridade para dizer "high"; o outro diz quais workloads recebem esse valor:

```yaml
# 1. Who has the authority to say "high"
apiVersion: mesh.knabben.github.com/v1alpha1
kind: LabelDefinition
metadata: { name: tier }
spec:
  key: tier
  allowedValues: [high, standard]
---
# 2. The policy: which workload gets "high"
apiVersion: mesh.knabben.github.com/v1alpha1
kind: PodLabelerPolicy
metadata: { name: policy-high }
spec:
  imagePattern: "*/tier-app-high:*"
  tier: high
```

A escrita em si é pequena. A maior parte do design trata de quando não escrever:

```go
// internal/controller/podlabelerpolicy_controller.go (trimmed)

// Step 6: Diff-gate — skip write if label already correct.
currentValue := pod.Labels[targetKey]
if currentValue == computedTier {
	labelsSkippedTotal.WithLabelValues(pod.Namespace).Inc()
	return ctrl.Result{}, nil
}

// applyTierLabel: server-side apply, only the tier label in the patch
return r.Patch(ctx, patch, client.Apply, //nolint:staticcheck
	client.FieldOwner(fieldManager),
	client.ForceOwnership,
)
```

- **Repara no evento.** Remover o label é uma mudança no Pod, então dispara um reconcile. Não existe janela de 60 segundos.
- **Deixa uma assinatura.** O field owner é `mesh-priority-controller`, o nome que o `managedFields` mostra e que o diagnóstico lê. Os campos dos outros ficam intactos.
- **É determinístico.** Se duas policies correspondem com tiers diferentes, vence a primeira por nome, e um evento `TierConflict` avisa. O label nunca depende da ordem de uma lista.
- **Falha fechado.** Um tier fora do vocabulário marca `DefinitionValid=False` na policy, e nada é escrito no Pod.

E o que o cluster devolve:

```console
$ kubectl get pods -l app=tier-app,variant=high -L tier
NAME              READY   TIER
tier-app-high-…   1/1     high

Events:
  Normal  TierLabelApplied  applied tier=high (policy: policy-high, was: <none>)

$ kubectl patch labeldefinition tier --type=merge \
    -p '{"spec":{"allowedValues":["standard"]}}'
status.conditions: Blocked=True   reason=value_removal
  removal of [high] blocked: referenced by PodLabelerPolicy [policy-high]
status.effectiveValues: [high, standard]
```

Esse último exemplo é consistência: ninguém retira o `high` do vocabulário enquanto ele estiver em uso. Renomear a chave segue a mesma ideia. A nova entra e a antiga sai no mesmo patch, então um Pod nunca carrega as duas.

Os alertas do começo não se aposentam. Foram escritos contra um shell script e agora protegem o controller do resto do mundo: uma ferramenta de GitOps disputando o label, um RBAC revogado, uma mesh que parou de injetar sidecars.

## Rode você mesmo

Você precisa de Docker, kind, kubectl, istioctl e Helm. A primeira parte entrega o cluster, a mesh, os alertas e os dois clientes:

```bash
bash hack/bootstrap.sh
bash hack/install-istio.sh
bash hack/install-monitoring.sh

kubectl label namespace default istio-injection=enabled
kubectl apply -f config/samples/quote-api-service.yaml
kubectl apply -f config/samples/tier-routing.yaml
kubectl apply -f config/samples/traffic-generator.yaml
```

A segunda parte acrescenta o diagnóstico e precisa de uma chave da API da Anthropic:

```bash
kubectl create namespace kagent
kubectl create secret generic kagent-anthropic -n kagent \
  --from-literal=ANTHROPIC_API_KEY=<your-key>

bash hack/install-kagent-platform.sh
bash hack/install-kagent-diagnosis.sh
```

Agora quebre tudo e veja o `TierHighSubsetEmpty` virar uma sessão no dashboard do kagent. O último comando desfaz o estrago:

```bash
kubectl label pod -l app=quote-api,version=high tier- --overwrite
kubectl port-forward -n kagent service/kagent-ui 8090:8080

# put it back
kubectl label pod -l app=quote-api,version=high tier=high --overwrite
```

Cada alerta que dispara é uma chamada real ao modelo, então rode `bash hack/teardown.sh` quando terminar. Para instalar também o controller, siga o `specs/006-label-definition-controller/quickstart.md`.

## LLMOps e o agent harness

Duas ideias amarram tudo isso.

**LLMOps** trata prompts, contexto e configuração de modelo como artefatos versionados, entregues em releases. Esses snapshots são medidos com evals, porque a saída não é determinística e o custo varia. Mantenha o domínio do projeto persistido e garanta que ele sirva de contexto para os seus agentes.

**O agent harness** é a infraestrutura de software e o runtime em volta de um modelo de linguagem de grande porte (LLM), que o transformam de um preditor de texto sem estado em um agente autônomo, de múltiplas etapas. Aqui, esse harness são os CRs de Agent, o tool server MCP, o RBAC, a árvore de decisão no git e os hooks do Spec Kit.

Ele não está pronto. Os achados chegam às specs, mas a constitution ainda enuncia os princípios sem citar o incidente por trás de cada um. Essa ligação ainda é feita por uma pessoa.

> "O futuro já chegou, só não está distribuído por igual."

## Referências

- Código, alertas, agentes e specs: <https://github.com/knabben/istio-qos>
- kagent: <https://kagent.dev>
- kmcp: <https://kagent.dev/docs/kmcp>
- Spec Kit: <https://github.com/github/spec-kit>
- Gerenciamento de tráfego no Istio: <https://istio.io/latest/docs/concepts/traffic-management/>
- Response flags do Envoy: <https://www.envoyproxy.io/docs/envoy/latest/configuration/observability/access_log/usage>
