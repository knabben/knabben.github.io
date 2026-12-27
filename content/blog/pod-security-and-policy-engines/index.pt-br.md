+++
title = "Protegendo Pods: security context, Pod Security Admission e OPA Gatekeeper"
description = "Os campos do securityContext que importam, Pod Security Admission e um controle do CIS no Gatekeeper."
date = 2024-05-31

[taxonomies]
series = ["Kubernetes Under the Hood"]   # tags come from the English version, index.md
+++

Rodar containers é só metade da história; a outra metade é garantir que eles rodem com o menor privilégio necessário. Neste post, passo pelos campos do Pod que controlam esse privilégio, pelo admission controller nativo que aplica uma linha de base em todos os namespaces e por como um policy engine externo, como o Open Policy Agent, consegue expressar regras que os mecanismos nativos não conseguem. No fim, um controle do CIS Benchmark vira uma política funcional do Gatekeeper.

## O campo Security Context do Pod

Um campo essencial para a segurança de um Pod é o spec.securityContext. Ele reúne todos os atributos de segurança no nível do Pod e vale para todos os containers dentro dele. Algumas dessas configurações também podem ser definidas por container. Para começar com um exemplo, o *spec.securityContext.windowsOptions* só pode ser usado em nodes Windows. O campo *hostProcess* determina se o container deve rodar como um container "Host Process" no sistema operacional. O *runAsUserName* força o entry point do container a rodar como um usuário específico, e outros campos, como *gmsaCredentials\**, habilitam o uso de service accounts gMSA dentro de um domínio.

O Linux tem várias configurações e opções de módulos do kernel. O administrador pode configurar a execução sem root e o Discretionary Access Control para o acesso do Pod a um objeto com os campos fsGroup, fsGroupChangePolicy (que define como as permissões dos volumes são alteradas), runAsGroup, runAsNonRoot e *runAsUser*.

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

Outro campo interessante é o seLinuxOptions, que define o contexto do SELinux aplicado a todos os containers. O SELinux é um mecanismo antigo (de dezembro de 2000) que traz uma arquitetura flexível de Mandatory Access Control para os principais subsistemas do kernel. No Kubernetes, a configuração de *SELinux* nos Pods limita os privilégios ao mínimo necessário para os workloads rodarem, reduzindo a capacidade do programa de causar danos ao sistema. O *containerd* precisa estar com a flag enable\_selinux definida como true.

De forma simplificada, o sistema operacional abstrai a interação com o hardware em uma camada de API, exposta aos programas e usuários e conhecida como chamadas de sistema (syscalls). Do ponto de vista de um programa em user space, as syscalls são pontos de entrada usados em todo lugar. O Linux tem cerca de trezentas delas; mesmo escondidas atrás das bibliotecas e dos runtimes de linguagens de mais alto nível (Go, Python), elas continuam sendo o ponto final de interação.

Para se proteger de syscalls indesejadas vindas do container, o Kubernetes suporta o *seccomp*, outra camada de sandbox que pode restringir as chamadas do user space para o kernel por meio do campo *spec.securityContext.seccompProfile*. Com ele, é possível definir o perfil usado por um determinado Pod. As opções são: *Localhost*, que usa um arquivo local; *RuntimeDefault*, que usa o perfil *seccomp* padrão do container runtime e oferece um conjunto robusto de padrões de segurança, preservando as funcionalidades do workload (essa opção é habilitada no kubelet com a flag `--seccomp-default`); e *Unconfined*, sem o perfil *seccomp* padrão.

Ao verificar permissões, as implementações do Linux distinguem duas categorias de processos: os privilegiados (com effective user ID igual a 0) e os não privilegiados, que passam pelas verificações de permissão. A partir do kernel v2.2, as *capabilities* permitem um controle mais preciso e granular dos privilégios de cada processo. Elas são atribuídas a uma thread do processo, e você adiciona uma capability específica ao seu container pela lista *securityContext.capabilities.add*. O kernel Linux tem cerca de 30 capabilities diferentes. Para permitir que o container use pacotes raw (para o ping, por exemplo), defina as capabilities assim:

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

O Kubernetes Security Profiles Operator (SPO) é um bom ponto de partida para gerenciar esses sistemas de segurança. O projeto facilita o uso de SELinux, seccomp e AppArmor em clusters Kubernetes. Além dos campos de proteção, alguns outros podem aumentar a superfície de ataque se forem mal utilizados. As próximas seções analisam diferentes formas de bloquear essas mudanças na especificação do Pod com mecanismos padrão e diminuir a superfície de ataque.

## Políticas do cluster

As organizações têm sistemas de informação e dados que precisam ser protegidos; uma forma de fazer isso é criar políticas e padrões de segurança que definam claramente os mecanismos de proteção para um alvo específico (os ativos). Criar políticas previne resultados indesejados. Em um cluster, você pode pensar nas políticas do Kubernetes como custom resources, que permitem controlar o container runtime e o comportamento dos usuários por meio de configurações de objetos específicos. É possível estabelecer vários níveis de políticas, em áreas como rede, runtime e armazenamento, mas é importante lembrar que o Kubernetes não traz nenhuma política por padrão. Por isso, é fundamental criar um plano e se familiarizar com as ferramentas e os mecanismos disponíveis para construir e proteger seu cluster com eficácia.

A política de segurança multinível (Multi-Level Security, MLS) usa níveis de habilitação e de acesso; usuários e processos são chamados de *sujeitos*, e o nível de sensibilidade define a habilitação de cada um. A MLS tem uma classificação hierárquica de dados, conforme o modelo *Bell-La Padula (BLP)*, que vai do nível mais baixo, Unclassified (s0), ao mais alto (s15). O SELinux é uma forma de implementá-la: o nível é formado pela sensibilidade (um dos níveis já definidos), seguida de ":" e da categoria, um campo opcional que define uma lista, sem ordem nem relação entre os itens, de "compartimentos":

```yaml
spec:
  securityContext:
    seLinuxOptions:
      level: "s0:c123,c456"
```

Por padrão, o Kubernetes permite diferentes tipos de implementação de políticas, com mecanismos internos e externos. É possível aplicar políticas em um cluster usando admission controllers. Eles rodam no API Server, validando e modificando requisições, e podem atuar na aplicação de políticas. Outro mecanismo poderoso é o objeto ValidatingAdmissionPolicy, que permite verificações de validação configuráveis dentro do API server usando a Common Expression Language. A última forma de aplicar políticas é por meio de dynamic admission controllers, que permitem uma integração flexível com policy engines externos.

Antes de chegar a um exemplo mais complexo com o OPA Gatekeeper, mais adiante neste post, vamos examinar um admission controller nativo usado para definir políticas padrão no Kubernetes.

### O admission controller Pod Security

O admission controller PodSecurity verifica os Pods recém-criados antes de aplicar a especificação no cluster. Ele analisa o security context do Pod e verifica se ele atende aos Pod Security Standards permitidos no namespace de destino. Com base nessa avaliação, o controller aprova ou rejeita o Pod. O mecanismo anterior era o Pod Security Policy (PSP), removido no Kubernetes v1.25. Ele tinha alguns problemas que justificaram a substituição, como uma API inconsistente e sem limites claros, um modelo duplo de autorização e dificuldades na implantação.

Há três definições de níveis de segurança: *privileged*, uma política sem restrições, que permite escalações de privilégio conhecidas; *baseline*, uma política com restrições mínimas, pensada para facilitar a adoção em workloads comuns; e *restricted*, uma política bastante restritiva, que aplica as melhores práticas de hardening de Pods. Os três formam uma progressão linear clara, do perfil menos seguro ao mais seguro.

O admission controller que aplica esse padrão de segurança é nativo, e as restrições valem no nível do namespace, para todos os Pods criados nele. A única ação necessária para habilitar a funcionalidade é adicionar um label ao namespace, e todos os Pods dele passam a seguir o padrão declarado. O label tem um prefixo fixo, como em *pod-security.kubernetes.io/enforce*, com alguns modos possíveis: *enforce*, em que violações fazem o Pod ser rejeitado; *audit*, em que o Pod é criado, mas a violação é registrada no log de auditoria; e *warn*, em que o Pod é criado e o usuário recebe um aviso na CLI.

Este exemplo mostra uma configuração restricted no namespace default e uma especificação de Pod compatível.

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

É essencial escolher o melhor perfil para evitar problemas inesperados na criação dos Pods. Tão importante quanto isso é determinar o nível de aplicação para o namespace e os workloads planejados. Esse padrão descreve os requisitos do security context e oferece um primeiro nível de política que os usuários devem seguir. Nas próximas seções, vamos analisar, com exemplos, soluções de policy engine mais complexas e dinâmicas.

### Policy engines no Kubernetes

O Open Policy Agent (OPA) é um policy engine open source, de uso geral, que desacopla as decisões de política da aplicação e da lógica de negócio. Com ele, os usuários podem consultar políticas, que por sua vez podem restringir o comportamento desse agente. Esses policy engines costumam ter três parâmetros para a tomada de decisão: uma *política* (no nosso caso, consumida como um Custom Resource Definition), um *input* a ser avaliado contra essa política e uma *query* a ser usada e avaliada contra a política. O OPA, em particular, é genérico o bastante para aplicar políticas a microsserviços, Kubernetes, pipelines de CI/CD, API Gateways etc.

A política é escrita em uma linguagem chamada Rego, inspirada no Datalog. A lógica de validação escrita nessa linguagem é usada para criar uma query e definir as políticas de um objeto e as possíveis violações das regras. Rego é uma linguagem declarativa simples, com suporte a documentos aninhados e à criação de queries robustas. A forma mais fácil de experimentar o Rego é o Rego Playground, uma aplicação web gratuita; aqui, usamos a CLI para facilitar a apresentação. Para instalar, rode:

```bash
# Install the Open Policy Agent client
$ wget -L \
https://github.com/open-policy-agent/opa/releases/download/v0.64.1/opa_linux_amd64
$ sudo install opa_linux_amd64 /usr/local/bin/opa
```

Use o comando `opa capabilities --current` para listar todas as funcionalidades da linguagem em uma versão específica e entender o que está disponível; nesta demo, uso a v0.64.1. Outro recurso interessante é o read-eval-print loop (REPL) do OPA, um console interativo para depurar o schema e os dados em tempo de execução. Aqui usamos o comando *opa eval*; este exemplo mostra um grupo de usuários listados pelo papel que têm na empresa.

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

O OPA Gatekeeper é um admission controller webhook (na categoria de dynamic admission) executado toda vez que um recurso é criado, atualizado ou removido. As políticas do OPA podem ser criadas no Kubernetes usando objetos Custom Resource Definition, que o webhook interpreta para tomar decisões. Para instalar o OPA Gatekeeper:

```bash
$ kubectl apply -f \
https://raw.githubusercontent.com/open-policy-agent/gatekeeper/v3.16.0/deploy/gatekeeper.yaml
```

O OPA Gatekeeper usa o OPA Constraint Framework; nesse contexto, uma constraint é uma declaração da intenção do sistema de atender a um conjunto de requisitos. As constraints são associadas aos alvos pelo objeto *ConstraintTemplate*. Parâmetros podem ser definidos no template pelo campo *spec.crd.spec.validation.openAPIV3Schema*; o valor é passado no objeto *Constraint* e pode ser usado no Rego como parte da avaliação da política. Também é possível definir *matches* para as constraints, filtrando pelo kind do objeto ou por namespaces.

O CIS Kubernetes Benchmark v1.10.0 tem uma seção de controle de políticas, a 5.7 *General Policies*, e nela um controle chamado 5.7.1 *Create administrative boundaries between resources using namespaces*. A descrição do controle diz, em tradução livre:

> Limitar o escopo das permissões dos usuários pode reduzir o impacto de erros ou de atividades maliciosas. Um namespace do Kubernetes permite particionar os recursos criados em grupos com nomes lógicos. Os recursos criados em um namespace podem ficar ocultos para outros namespaces. Por padrão, cada recurso criado por um usuário em um cluster Kubernetes roda em um namespace padrão, chamado default. Você pode criar outros namespaces e associar recursos e usuários a eles. Você pode usar os plugins de autorização do Kubernetes para criar políticas que separem o acesso aos recursos dos namespaces entre diferentes usuários.

A declaração de impacto diz que o usuário precisa alternar entre namespaces para a administração; a remediação é seguir a documentação e criar namespaces para os objetos da sua implantação conforme a necessidade. Com base nesse controle, vamos criar uma política que NEGA aos usuários a criação de Pods e workloads no namespace default.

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


Para uma política que valida assinaturas de imagens OCI antes da admissão, veja o post sobre o [policy controller do Sigstore](@/blog/sigstore-policy-controller-validation/index.md).

## Resumo

- O campo `securityContext` reúne os atributos de segurança do Pod e do container: usuários e grupos, SELinux, seccomp e capabilities do Linux.
- O Pod Security Admission é nativo e aplicado por namespace com um label, usando os níveis *privileged*, *baseline* e *restricted*.
- O Open Policy Agent desacopla as decisões de política da aplicação, e o Gatekeeper o leva para o Kubernetes como um dynamic admission webhook com políticas em Rego.
- Os controles do CIS Benchmark podem ser traduzidos em políticas e aplicados no momento da admissão.

## Leitura complementar

- [Security Context no Kubernetes](https://kubernetes.io/docs/tasks/configure-pod-container/security-context/)
- [Pod Security Standards](https://kubernetes.io/docs/concepts/security/pod-security-standards/)
- [OPA Gatekeeper](https://open-policy-agent.github.io/gatekeeper/website/)
