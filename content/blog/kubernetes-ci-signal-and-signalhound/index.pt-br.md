+++
title = "Testando o Kubernetes: três testes quebrados, uma Odisseia e o signalhound"
description = "Como o Kubernetes é testado antes de um release, três falhas contadas pela Odisseia e a ferramenta que nasceu."
date = 2025-05-06

[taxonomies]
series = ["Scaling Agents on Kubernetes"]   # tags come from the English version, index.md
+++

O Kubernetes v1.32 recebeu o nome de [Penelope](https://kubernetes.io/blog/2024/12/11/kubernetes-v1-32-release/), a mulher que espera Odisseu voltar para casa na *Odisseia*. Fui shadow de Release Signal nesse release. Shadow é um aprendiz: você faz o trabalho do dia a dia ao lado de um líder e aprende o papel na prática. O meu trabalho era vigiar os testes, e no fim o nome fez sentido para mim.

Este post acompanha a minha palestra na GopherCon Latam 2025, "Por trás dos bastidores: Explorando a suíte de Testes do Kubernetes". Ele mostra como o Kubernetes é testado, como o projeto decide que um commit pode virar release e três testes que quebraram com menos de uma semana de diferença, cada um com a sua cena da *Odisseia*. Termina no [signalhound](https://github.com/kubernetes-sigs/signalhound), a ferramenta que nasceu desse trabalho e hoje mora na kubernetes-sigs.

{{ <site.youtube id="8hx0vJwoICo" title="Por trás dos bastidores: Explorando a suíte de Testes do Kubernetes, GopherCon Latam 2025" caption="A palestra na GopherCon Latam 2025 (30 minutos)." /> }}

## Como o Kubernetes é testado

O Kubernetes é feito por grupos de interesse, os SIGs. A maioria cuida de uma parte do produto, como rede, storage ou nodes. Dois deles servem a todos os outros: o SIG Testing fornece os frameworks e o CI, e o SIG Release transforma o resultado em uma versão.

Os testes seguem a pirâmide de sempre:

| Nível | Contra o que roda | Para que serve |
|---|---|---|
| **Unitário** | Nada fora do teste: sem rede, sem cluster | Checar rápido um pacote, em geral com uma tabela de casos |
| **Integração** | Um etcd de verdade e um API server na mesma máquina | Componentes conversando pela API |
| **End to end** | Um cluster inteiro, com testes escritos em Ginkgo | O que um usuário veria, em vários passos |

Quanto mais alto, mais do sistema você cobre, e mais lento e difícil de depurar o teste fica. As três histórias abaixo vêm de um nível cada.

## O trabalho: go ou no-go

O Kubernetes lança cerca de três versões minor por ano. Cada uma é conduzida por um time de release voluntário, dividido em papéis como Enhancements, Docs, Communications e Release Signal. O Release Signal responde a uma pergunta toda vez que uma versão está para ser cortada: este commit está saudável? A resposta é um "go" ou um "no-go".

As evidências ficam em dois dashboards do [TestGrid](https://testgrid.k8s.io):

| Dashboard | O que tem nele | O que uma falha significa |
|---|---|---|
| **sig-release-master-blocking** | Jobs que precisam ser rápidos, frequentes e estáveis | "Jobs vermelhos, não lance" |
| **sig-release-master-informing** | Jobs úteis que não chegam lá: mais lentos, menos frequentes ou difíceis de manter | Um aviso que ainda pode parar um release |

Um job precisa merecer o lugar no board blocking. Os [critérios publicados](https://github.com/kubernetes/sig-release/blob/master/release-blocking-jobs.md) dizem que ele deve, entre outras coisas:

- rodar pelo menos a cada 3 horas e terminar em até 120 minutos (percentil 75 ao longo de uma semana);
- conseguir passar três vezes seguidas no mesmo commit;
- ter passado em 75% das execuções da semana, sem nunca falhar mais de 10 vezes seguidas;
- pertencer a um SIG que responde quando ele quebra.

Na hora da decisão, um job blocking precisa de três execuções verdes seguidas. Com uma execução a cada três horas, são nove horas de espera por correção, ou umas duas decisões por dia. É por isso que um teste que falha ao acaso custa tão caro no fim de um release.

### Falhando ou oscilando

O TestGrid mostra uma aba para cada job, com os testes nas linhas e as execuções nas colunas. Ele resume cada aba em um status:

- **PASSING**: todas as colunas recentes estão verdes.
- **FLAKY**: pelo menos uma coluna recente tem uma célula com falha.
- **FAILING**: um teste falhou em execuções seguidas o bastante para gerar um alerta.

Um teste que falha sempre costuma apontar para um commit. Um teste flaky passa e falha com o mesmo código, então aponta para uma race, um timeout ou o ambiente. O [handbook do Release Signal](https://github.com/kubernetes/sig-release/tree/master/release-team/role-handbooks/release-signal) transforma os dois boards em uma cor:

| Blocking | Informing | Sinal |
|---|---|---|
| passando | passando ou flaky | 🟢 |
| flaky | passando ou flaky | 🟡 |
| falhando | qualquer um | 🔴 |
| qualquer um | falhando | 🔴 |

O corte de um release só tem duas respostas, então amarelo conta como no-go até que alguém do SIG responsável confirme que aquele flake não bloqueia.

Dá para fazer a mesma pergunta ao TestGrid pelo terminal:

```bash
curl -s https://testgrid.k8s.io/sig-release-master-blocking/summary |
  jq -r 'to_entries[] | select(.value.overall_status != "PASSING")
         | "\(.value.overall_status)  \(.key)  \(.value.status)"'
```

Em 26 de dezembro de 2026, 18 das 22 abas do blocking estavam passando e quatro estavam flaky:

```text
FLAKY  ci-node-crio-conformance  Tab stats: 8 of 9 (88.9%) recent columns passed (3569 of 3571 or 99.9% cells)
FLAKY  gce-cos-master-default  Tab stats: 8 of 9 (88.9%) recent columns passed (13767 of 13770 or 100.0% cells)
FLAKY  integration-master  Tab stats: 8 of 9 (88.9%) recent columns passed (1312 of 1314 or 99.8% cells)
FLAKY  kind-master-beta-features  Tab stats: 9 of 10 (90.0%) recent columns passed (15388 of 15390 or 100.0% cells)
```

Três células com falha em 13.770 bastam para deixar um board amarelo. Alguém precisa abrir aquela aba e descobrir quais três.

## Da célula vermelha à issue

Quatro sistemas ficam entre um teste quebrado e a pessoa que pode consertá-lo:

{% <devlab.diagram id="signal-path" label="De uma execução de teste a uma issue" description="O Prow roda o job e guarda os resultados, o TestGrid os mostra em uma grade, o Triage agrupa falhas parecidas e o Release Signal as transforma em uma issue no GitHub e uma mensagem no Slack"> %}
flowchart LR
  prow["Prow<br/>roda o job<br/>guarda logs e JUnit"] --> tg["TestGrid<br/>testes x execuções<br/>blocking e informing"]
  prow --> tr["Triage<br/>agrupa falhas parecidas<br/>de todos os jobs"]
  tg --> rs["Release Signal<br/>falha ou flake?<br/>desde quando?"]
  tr --> rs
  rs --> gh["Issue no GitHub<br/>labels de kind e SIG"]
  rs --> sl["Slack<br/>#release-ci-signal"]
{% </devlab.diagram> %}

1. O **Prow**, o sistema de CI do projeto, roda o job e guarda os logs e os resultados em JUnit.
2. O **TestGrid** desenha esses resultados como uma grade. É ali que você nota a célula vermelha.
3. O **Triage** agrupa falhas parecidas de todos os jobs, para separar um problema local de um global.
4. **Você** abre uma issue em kubernetes/kubernetes com o job, o teste, quando começou, os links e o erro, marca o SIG responsável e publica no `#release-ci-signal`.

A issue fica aberta até o teste ficar estável, e não só até o merge da correção.

## Três problemas, três cenas

O code freeze da v1.32 foi às 02:00 UTC de 8 de novembro de 2024. Os dias antes de um freeze são quando todo mundo faz merge, então também é quando as coisas quebram. Estes são os três problemas que usei na palestra, cada um ao lado da sua cena:

| Cena | Na *Odisseia* | O problema no Kubernetes | Como foi resolvido |
|---|---|---|---|
| **Canto V** | Zeus manda Calipso libertar Odisseu | Um teste unitário que falhava metade das vezes | Revertido na mesma noite e integrado de novo com o teste corrigido |
| **Canto VIII** | Os feácios lhe dão um navio | Um pacote de integração que estourou o tempo | Quem conhecia o scheduler dividiu o pacote no mesmo dia |
| **Canto XXII** | Ele enfrenta os pretendentes na própria casa | Uma funcionalidade beta que quebrou volumes no Windows | Voltou para alpha e foi corrigida para o release seguinte |

### Unitário: a ilha de Calipso

{{ <site.scene src="images/odyssey-book-5-hermes-calypso.jpg" alt="Hermes chega voando para dizer a Calipso, sentada ao lado de Odisseu, que ela precisa deixá-lo partir" book="Canto V" story="Calipso mantém Odisseu na ilha dela há anos. Zeus envia Hermes para dizer que esse não é o destino dele. Ela precisa deixá-lo ir, e ele constrói uma jangada e parte." ci="Um pull request integrado ainda não chegou em casa. Se ele quebra a main, a ordem vem de cima: é revertido, e o autor constrói uma jangada melhor e tenta de novo." credit="Gerard de Lairesse, Hermes ordena a Calipso que liberte Odisseu, c. 1670. Domínio público." /> }}

**O problema.** Em um cluster grande, milhares de kubelets reportavam o status do node quase no mesmo instante, a cada cinco minutos, e a CPU do API server disparava a cada vez ([#124202](https://github.com/kubernetes/kubernetes/issues/124202)). A correção espalhou a carga com um atraso aleatório de até 50%, para mais ou para menos, depois de uma mudança no status do node:

```go
func (kl *Kubelet) calculateDelay() time.Duration {
	return time.Duration(float64(kl.nodeStatusReportFrequency) * (-0.5 + rand.Float64()))
}
```

O merge foi em 6 de novembro, e o `TestUpdateNodeStatusWithLease` começou a oscilar ([#128633](https://github.com/kubernetes/kubernetes/issues/128633)). O teste definia a frequência em um minuto, avançava um relógio falso em um minuto e esperava uma atualização. Com o novo atraso, a atualização podia vencer em qualquer ponto entre 30 e 90 segundos, então o teste virou um cara ou coroa.

**Como foi resolvido.** A mudança foi [revertida](https://github.com/kubernetes/kubernetes/pull/128629) em menos de oito horas e [voltou](https://github.com/kubernetes/kubernetes/pull/128640) dez horas depois, com mais uma linha alterada, no teste:

```diff
-	kubelet.nodeStatusReportFrequency = time.Minute
+	kubelet.nodeStatusReportFrequency = 30 * time.Second
```

Com 30 segundos, a maior espera possível é de 45 segundos, sempre dentro do passo de um minuto. A funcionalidade estava certa, e o teste supunha algo que tinha deixado de ser verdade.

A ferramenta que resolve esse tipo de discussão é o [stress](https://pkg.go.dev/golang.org/x/tools/cmd/stress). Ele roda um teste compilado em loop até você enxergar a taxa de falha:

```bash
go install golang.org/x/tools/cmd/stress@latest
go test ./pkg/kubelet -race -c
stress ./kubelet.test -test.run TestUpdateNodeStatusWithLease
```

### Integração: o navio dos feácios

{{ <site.scene src="images/odyssey-book-8-phaeacians.jpg" alt="Um porto ao amanhecer com grandes navios, na partida de Odisseu da terra dos feácios" book="Canto VIII" story="Odisseu chega à terra dos feácios e conta a sua história ao rei. O rei lhe dá um navio, e a tripulação o leva para casa enquanto ele dorme." ci="Nem sempre dá para achar a causa raiz sozinho. Conte bem a história, com os logs e as datas, e quem conhece aquela parte do código assume dali." credit="Claude Lorrain, Porto com a partida de Odisseu da terra dos feácios, 1646. Domínio público." /> }}

**O problema.** Em 7 de novembro, o `integration-master` ficou vermelho no board blocking com `TestMultipleSchedulers` no erro ([#128660](https://github.com/kubernetes/kubernetes/issues/128660)):

```text
panic: test timed out after 10m0s
	running tests:
		TestMultipleSchedulers (10s)
```

O `TestMultipleSchedulers` estava rodando havia só 10 segundos. Os 10 minutos são o timeout padrão do Go para um binário de teste inteiro, e há um binário por pacote. O pacote do scheduler vinha crescendo fazia um tempo, um [novo conjunto de testes](https://github.com/kubernetes/kubernetes/pull/127946) que entrou naquela manhã passou do limite, e o teste que por acaso estava rodando levou a culpa.

**Como foi resolvido.** As primeiras respostas na issue mataram a charada em menos de vinte minutos: um mantenedor do scheduler suspeitou de um timeout por pacote, outro contribuidor confirmou, e o mantenedor se ofereceu para dividir os testes. [A correção](https://github.com/kubernetes/kubernetes/pull/128661) moveu os testes de queueing para um pacote próprio, com os seus próprios 10 minutos. A issue foi aberta às 11:49 UTC, e a correção entrou às 21:07 do mesmo dia.

### End to end: os pretendentes

{{ <site.scene src="images/odyssey-book-22-suitors.jpg" alt="Penélope trabalha no tear de costas para os pretendentes, que se debruçam nas janelas" book="Canto XXII" story="Enfim em casa, Odisseu encontra os pretendentes instalados nela. Ele os derrota com a ajuda do filho Telêmaco e de alguns servos leais." ci="A última luta é em casa: mais cobertura de testes para funcionalidades alpha e beta, antes que algo que ninguém esperava se instale." credit="John William Waterhouse, Penélope e os pretendentes, 1912. Domínio público." /> }}

**O problema.** O in-place Pod vertical scaling virou beta em 12 de novembro, com uma extensão do freeze, e passou a vir ligado por padrão. O `capz-windows-master`, do board informing, teve a última execução boa naquela noite. Abri a [#128783](https://github.com/kubernetes/kubernetes/issues/128783) no dia seguinte.

As falhas pareciam não ter relação com a funcionalidade: secrets e ConfigMaps montados em Pods Windows estavam com as permissões erradas. A ligação estava a três passos dali. A funcionalidade salva o estado em um arquivo e cria o diretório dele com modo `0755`. Esse diretório era o diretório raiz do kubelet, que já existia. No Linux, o `MkdirAll` não mexe em um diretório existente. A versão do kubelet para Windows mudava as permissões mesmo assim, e os volumes abaixo dele eram afetados.

**Como foi resolvido.** A [promoção foi revertida](https://github.com/kubernetes/kubernetes/pull/128875) em 20 de novembro, três semanas antes do release, então a v1.32 saiu com a funcionalidade ainda em alpha. A [correção de verdade](https://github.com/kubernetes/kubernetes/pull/129242) veio em janeiro: se o diretório existe, não faça nada. A funcionalidade chegou a beta na v1.33.

Nenhum teste cobria essa combinação enquanto a funcionalidade estava em alpha. Quem pegou o problema foi um job do board informing, aquele que "só" informa.

## O retorno

{{ <site.scene src="images/odyssey-book-23-penelope.jpg" alt="Euricleia se inclina sobre Penélope, que dorme, para acordá-la" book="Canto XXIII" story="Acorda, Penélope, minha filha, e vê com os teus próprios olhos aquilo que desejas há tanto tempo." ci="O release sai. Depois de meses de enhancements, freezes, reverts e células vermelhas, a v1.32 está no ar." credit="Angelica Kauffman, Penélope acordada por Euricleia, século XVIII. Domínio público. Texto: a partir da tradução inglesa de Samuel Butler." /> }}

A v1.32 saiu em 11 de dezembro de 2024, o último release do ano em que o projeto fez dez anos. Dez anos também é o tempo que Odisseu levou para voltar de Troia. O time de release escolheu Penélope pelo que ela tecia: como ela, cada release acrescenta algumas coisas e desfaz outras. Àquela altura, eu já tinha visto bastante das duas.

Os problemas que listei no fim da palestra continuam aí:

- **Flakes sobrevivem aos releases.** Quando um flake não bloqueia, ele tende a ficar. Cada uma dessas três falhas tinha uma causa exata: um atraso aleatório, um timeout compartilhado, um diretório. Dizer "é só um flake" teria escondido pelo menos a primeira.
- **Todo mundo faz merge antes do freeze.** As quebras chegam todas juntas, quando há menos tempo para olhar.
- **Funcionalidades novas chegam com lacunas.** É no código alpha e beta que a cobertura é menor.

Alguém precisa estar olhando quando isso acontece, e essa parte era o meu trabalho.

## O trabalho chato

Nenhuma dessas três histórias é sobre preencher formulário, mas era aí que o meu tempo ia embora. Para cada célula vermelha, eu abria o TestGrid, clicava até o Prow, copiava o erro, montava o link do Triage, colava tudo no template da issue e depois escrevia a mesma coisa de novo para o Slack. No fim do ciclo da v1.32, isso levava umas duas horas de cada final de semana, e eu estava quase desistindo do papel.

Então, em 27 de outubro de 2024, comecei uma ferramenta de linha de comando, que no início se chamava `stalker`. No fim do dia ela já tinha dois painéis de texto formatado, e uma semana depois criava o rascunho da issue no GitHub. Pela minha estimativa, ela cortou de 60 a 70% do tempo que eu gastava com isso.

## A resposta: signalhound

O `signalhound abstract` abre uma interface no terminal com tudo o que não está passando nos dois boards:

{{ <site.figure src="images/signalhound-tui.png" alt="O signalhound em um terminal: uma lista de abas do TestGrid flaky ou falhando, os testes da aba escolhida, uma mensagem de Slack e uma issue do GitHub" caption="O signalhound em outubro de 2025. Roxo é flaky, vermelho é falha. O atalho de cópia do rodapé mudou desde então: agora é yy." /> }}

Escolha uma aba, escolha um teste, e os dois painéis de baixo são preenchidos:

- **Slack Message**: uma linha com o estado, o board, o teste e os links do Prow e do Triage.
- **GitHub Issue**: o template do próprio projeto para teste falhando ou flaky, já preenchido.

Aperte `yy` em um painel para copiar o conteúdo. No painel do GitHub, `Ctrl-B` cria a issue como rascunho no [board do CI Signal](https://github.com/orgs/kubernetes/projects/68). É um rascunho de propósito: a ferramenta junta os fatos, e uma pessoa ainda decide se eles valem o tempo de alguém.

### Como ele lê o TestGrid

O TestGrid responde em JSON, então não há scraping. Duas requisições bastam:

{% <devlab.diagram id="signalhound-flow" label="Como o signalhound monta um aviso" description="O signalhound pede o resumo do dashboard, fica com as abas falhando e flaky, pede a tabela de cada aba e monta a mensagem de Slack e o rascunho no GitHub"> %}
sequenceDiagram
  participant U as Você
  participant S as signalhound
  participant T as TestGrid
  participant G as GitHub
  U->>S: signalhound abstract
  S->>T: GET /{dashboard}/summary
  T-->>S: um status por aba
  S->>S: fica com FAILING e FLAKY
  S->>T: GET /{dashboard}/table?tab={tab}
  T-->>S: testes com falha, mensagens, horários
  S-->>U: linha do Slack e texto da issue
  U->>S: Ctrl-B
  S->>G: rascunho no board do CI Signal
{% </devlab.diagram> %}

A primeira requisição é a do exemplo com `curl`. A segunda devolve os testes de uma aba e, para cada um, um texto curto por execução, vazio quando a execução passou. É o suficiente para contar as falhas e achar a mais recente:

```go
for i, shortText := range te.ShortTexts {
	if shortText == "" {
		continue
	}

	if firstFailureIndex < 0 {
		firstFailureIndex = i
	}

	formattedStatus := formatTestStatus(shortText, timestamps[i], te.Messages[i])
	output.WriteString(formattedStatus)
	failureCount++
}
```

As colunas vão da mais nova para a mais antiga, então a primeira falha da lista é a última que aconteceu. O índice dela também dá o número do build, a peça que falta na URL do Prow.

### Experimente

Você precisa do Go 1.26 ou mais novo. Ler os boards não exige credencial, e o token só serve para criar rascunhos:

```bash
git clone https://github.com/kubernetes-sigs/signalhound.git
cd signalhound
export SIGNALHOUND_GITHUB_TOKEN=<your token>   # optional, for Ctrl-B
make run
```

Por padrão, ele lista todos os flakes e falhas. As flags reduzem a lista ou apontam para outro release:

```bash
go run . abstract --min-failure 2 --min-flake 3 --refresh-interval 300
go run . abstract --dashboards sig-release-1.35-blocking,sig-release-1.35-informing
```

Também há um controller, para acompanhar um board sem ninguém na frente dele. Um recurso `Dashboard` diz qual é o board e quais são os limites, e o controller exporta o que encontra como métricas `testgrid_*` para o Prometheus:

```yaml
apiVersion: testgrid.holdmybeer.io/v1alpha1
kind: Dashboard
metadata:
  name: dashboard-sample
spec:
  dashboardTab: sig-release-master-blocking
  minFailures: 2
  minFlakes: 3
```

### Da minha conta para a kubernetes-sigs

Quando voltei como shadow na v1.35, a ferramenta veio comigo, e o resto do time de signal começou a usá-la. Ela mudou rápido. ChengHao Yang ([tico88612](https://github.com/tico88612)), que liderava o time na v1.35, passou todos os horários para UTC. [Ben Petersen](https://github.com/benjaminapetersen) fez a cópia funcionar no macOS e no Linux, porque até então ela só funcionava no meu ambiente, o WSL. [Prajyot Parab](https://github.com/Prajyot-Parab) corrigiu os links do Triage e incluiu os labels de kind nos templates de issue.

Uma ferramenta da qual um time de release depende não deveria morar na conta de uma pessoa. Em 29 de outubro de 2025, pedi um repositório em [kubernetes/org#5960](https://github.com/kubernetes/org/issues/5960). O processo é público e curto: diga o que é o projeto, qual SIG o patrocina e quem o mantém, e espere as aprovações. O SIG Release aceitou, o `kubernetes-sigs/signalhound` foi criado em 5 de novembro, e o código mudou de casa no mesmo dia.

O melhor sinal de que deu certo é que a maior parte das mudanças já não vem de mim. Em 2026, [Keisuke Ishigami](https://github.com/kei01234kei) incluiu os atalhos no estilo do vim, ChengHao Yang incluiu a flag para outros dashboards, e [Sean McGinnis](https://github.com/stmcginnis) vem mantendo o CI e as dependências em dia. O último commit, enquanto escrevo isto em dezembro de 2026, tem três dias.

### O que ele ainda não faz

- **Ele pode perder um flake.** Em um job que roda de hora em hora, um flake sai da janela recente do TestGrid depois de umas nove execuções boas, a aba volta para PASSING, e o signalhound a ignora ([#22](https://github.com/kubernetes-sigs/signalhound/issues/22)).
- **"First failure" não é a primeira falha.** O template da issue é preenchido com a execução mais antiga da janela, tenha ela falhado ou não. A minha própria #128783 diz que o teste do Windows falhava desde 29 de outubro, quando a última execução boa foi em 12 de novembro. Confira a grade antes de confiar nessa linha.
- **Ele não sabe de quem é o teste.** A linha `/sig` sai vazia, mesmo quando o nome do teste traz o SIG ([#24](https://github.com/kubernetes-sigs/signalhound/issues/24)).
- **O controller atualiza devagar.** Ele pode ficar cerca de dez horas sem ler um board de novo ([#143](https://github.com/kubernetes-sigs/signalhound/issues/143)).

Os quatro estão abertos a contribuições.

## O próximo passo: um agente que lê tudo

O signalhound para onde a leitura começa. Ele diz qual célula está vermelha e escreve o rascunho do aviso. Depois disso, uma pessoa abre o log, procura a mesma falha em outros jobs, compara os commits entre a última execução verde e a primeira vermelha, confere se alguém já abriu a issue e descobre a quem perguntar. As três histórias acima foram resolvidas por alguém fazendo exatamente isso.

A maior parte disso é leitura, espalhada por dezenas de abas. Então o próximo passo é um agente que percorra tudo: cada board, cada teste falhando, os logs por trás deles e os commits no meio do caminho, e que volte com uma causa provável e as evidências dela. A regra continua a mesma do signalhound: o agente traz os fatos, e uma pessoa decide o que vira issue.

Eu ainda não o construí. A primeira versão da ferramenta sabia enviar um erro para um modelo de linguagem e mostrar a resposta, e mostrei isso na palestra, mas um erro sem o seu contexto não dá muito sobre o que raciocinar. Dar a um agente a visão completa, e um lugar seguro para rodar enquanto lê, é o assunto do resto desta série.

## Referências

- A palestra: <https://www.youtube.com/watch?v=8hx0vJwoICo>
- Kubernetes v1.32, Penelope: <https://kubernetes.io/blog/2024/12/11/kubernetes-v1-32-release/>
- A *Odisseia*, na tradução de Samuel Butler (em inglês): <https://www.gutenberg.org/ebooks/1727>
- signalhound: <https://github.com/kubernetes-sigs/signalhound>
- O pedido de doação: <https://github.com/kubernetes/org/issues/5960>
- Handbook do Release Signal: <https://github.com/kubernetes/sig-release/tree/master/release-team/role-handbooks/release-signal>
- Jobs que bloqueiam o release e critérios: <https://github.com/kubernetes/sig-release/blob/master/release-blocking-jobs.md>
- TestGrid: <https://testgrid.k8s.io>
- Triage: <https://go.k8s.io/triage>
- Prow: <https://docs.prow.k8s.io>
