+++
title = "Quem é você? Autenticação no Kubernetes com OIDC, Active Directory e Pinniped"
description = "Certificados de cliente, OIDC com kubelogin, Pinniped com Active Directory, RBAC e logs de auditoria."
date = 2024-06-05

[taxonomies]
series = ["Kubernetes Under the Hood"]   # tags come from the English version, index.md
+++

O Kubernetes não tem um objeto User. Ele confia em quem consegue provar uma identidade por meio de um dos seus autenticadores e depois pergunta ao RBAC o que essa identidade pode fazer. Neste post, mostro como o API server autentica uma requisição, comparo certificados de cliente com tokens OIDC, faço a federação de clusters com o Pinniped sobre o Microsoft Active Directory e fecho com RBAC e logs de auditoria, tanto do lado do Kubernetes quanto do Windows. Os exemplos usam um domínio de laboratório, corp.beer.

## Autenticação

Autenticação é verificar a identidade de um sujeito (usuário, serviço etc.) com base em algo que ele sabe, é ou tem e consegue provar. Os clusters Kubernetes têm duas categorias de sujeitos: usuários humanos, que normalmente acessam o cluster com o *kubectl*, e Service Accounts, usadas por máquinas e Pods. Um dos aspectos mais difíceis de entender na autenticação do Kubernetes é que o projeto não oferece uma API direta para adicionar um objeto User. Em vez disso, ao acessar qualquer recurso do API server, os usuários podem apresentar um certificado assinado pela *Certificate Authority* do cluster. O Kubernetes lê o sujeito do certificado (campo *CN*) e usa o RBAC para analisar suas permissões. O uso de certificados X.509, como nesse cenário, é a estratégia de autenticação mais comum.

Todas as requisições ao API server do Kubernetes passam por uma cadeia de filtros registrada em *DefaultBuildHandlerChain()*, no arquivo [k8s.io/apiserver/pkg/server/config.go](https://github.com/kubernetes/apiserver/blob/master/pkg/server/config.go) do código-fonte do Kubernetes. Nas etapas de autenticação, os filtros são estes:

```go
failedHandler = genericapifilters.WithFailedAuthenticationAudit(failedHandler, c.AuditBackend, c.AuditPolicyChecker)
handler = genericapifilters.WithAuthentication(handler, c.Authentication.Authenticator, failedHandler, c.Authentication.APIAudiences)
return handler
```

O filtro Authenticator cria um handler HTTP que tenta autenticar a requisição como um usuário e guarda o usuário encontrado no contexto da requisição. Em caso de sucesso, o header "Authorization" é removido da requisição e o *handler* é chamado para atendê-la. Se a autenticação falha ou retorna um erro, o *failedHandler* é usado e a resposta recebe o status HTTP 401. Quem não se autentica é considerado *anônimo* no Kubernetes e recebe o nome de usuário *system:anonymous*, no grupo *system:unauthenticated*. Em clusters mais novos, esse acesso vem habilitado por padrão. O Kubernetes permite vários outros mecanismos de gerenciamento de identidade e estratégias de autenticação no API server:

- Certificados de cliente X.509
- Bootstrap tokens
- Tokens de Service Account
- Tokens OpenID Connect
- Autenticação de tokens por webhook
- Proxy de autenticação

Nas próximas subseções, vamos examinar essas alternativas, com exemplos práticos e uma explicação das mais usadas.

### Certificados de cliente X.509

Para habilitar essa opção, é preciso passar o caminho do certificado da CA de clientes como argumento na configuração do API server. A sintaxe correta é `--client-ca-file=/etc/kubernetes/pki/ca.crt`. Normalmente, isso pode ser encontrado e alterado na máquina do control plane; em instalações com *kubeadm*, a configuração já vem com um arquivo de CA gerado. O certificado de cliente X.509 usa um formato bem conhecido, que permite ao API server detectar e validar a identidade do usuário por uma cadeia de confiança. Se um certificado de cliente é apresentado e verificado, o common name do sujeito (campo CN) é usado como nome de usuário da requisição. É necessário criar uma Certificate Signing Request (CSR) e tê-la aceita, com validação manual, pelo operador do cluster. A partir do Kubernetes v1.22, o campo *spec.signerName* é obrigatório; no exemplo, *kubernetes.io/kube-apiserver-client* assina um certificado aceito pelo API Server como certificado de cliente. O exemplo mostra a usuária *alice* pedindo a assinatura de um certificado ao administrador do cluster:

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

Como dá para ver nesses passos, adicionar e gerenciar vários usuários e grupos é trabalhoso. Vamos examinar outra opção, mais acessível, com um IdP centralizado e tokens OIDC.

### Tokens OpenID Connect

O OAuth 2.0 é um protocolo de delegação que gera tokens, em vez de entregar as credenciais do usuário diretamente à aplicação de terceiros ou de gerenciar certificados diretamente. Empresas conhecidas e seus produtos usam muito esse método, por ser uma forma mais segura de autenticação. A especificação OpenID Connect é outro protocolo de autenticação interoperável, baseado no framework OAuth 2.0. Ela simplifica a verificação da identidade dos usuários, com base na autenticação feita por um Authorization Server, para obter o perfil do usuário de forma RESTful. Graças a essa simplificação, ela se tornou predominante e é uma das estratégias de autenticação disponíveis no Kubernetes.

Na verdade, o OpenID Connect (OIDC) é um framework (de autenticação) construído sobre o framework OAuth 2.0 (de autorização). O Kubernetes permite usar o OIDC como framework de identidade. Essa camada devolve um JSON Web Token (JWT), mais especificamente um ID Token chamado *id\_token*, com campos bem conhecidos usados para identificação, como o e-mail do usuário, chamados de *claims*. Esse token JWT é enviado pelo *kubectl* ao API server, que autentica e autoriza o usuário.

O API server é um autenticador de JWT; ele não sabe executar o fluxo de autenticação OIDC no provider e espera que o token já tenha sido gerado. No exemplo, usamos o plugin do kubectl *int128/kubelogin*, como detalha o diagrama abaixo, com o Authorization Code Flow do OIDC. O endpoint público de descoberta dos emissores OIDC, */.well-known/openid-configuration*, contém todas as informações de que o plugin precisa para iniciar o fluxo. Esta configuração parte do princípio de que você já tem uma aplicação OIDC nativa configurada e não entra em detalhes de como fazer isso no Okta. O único requisito é definir as Sign-in redirect URIs e as Sign-out redirect URIs como *http://localhost:8000*, para o fluxo completo de autenticação do plugin.

{% <devlab.diagram id="oidc-flow" label="Login OIDC com kubelogin" description="O kubectl chama o kubelogin, que executa o authorization code flow e passa o ID token para o API server"> %}
sequenceDiagram
  participant K as kubectl
  participant L as kubelogin
  participant P as Provider OIDC
  participant A as API server
  K->>L: chama o plugin oidc-login
  L->>P: authorization code flow (navegador)
  P-->>L: id_token, access_token
  L-->>K: token
  K->>A: requisição com o bearer token JWT
  A->>A: verifica os claims do JWT, depois autoriza
  A-->>K: resposta
{% </devlab.diagram> %}

Configure o fluxo de autenticação OIDC com o escopo extra de e-mail:

```bash
$ kubectl oidc-login setup       \
 --oidc-extra-scope=email       \
 --oidc-issuer-url=https://<your-okta-domain>.okta.com  \
 --oidc-client-id=<oidc-client-id>
```

O navegador abre uma sessão do Okta para autenticar o usuário. O último passo é configurar o API server para tratar o token JWT, acrescentando estes valores ao manifesto */etc/kubernetes/manifests/kube-apiserver.yaml*:

```
--oidc-issuer-url=https://<your-okta-domain>.okta.com
--oidc-client-id=<oidc-client-id>
--oidc-username-claim=email
--oidc-groups-claim=groups
```

Configure o *kubeconfig* para sempre usar as credenciais do usuário do Okta e rode o comando a seguir (observe que o usuário está autenticado e que o erro se deve à falta de permissão; falo mais disso adiante):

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

Um claim é uma declaração de atributos feita por alguém, que afirma que uma determinada pessoa tem determinados atributos. Os mais importantes são: *iss*, o emissor do ID Token, passado como uma URL; *email*, um escopo extra, usado depois pelo Kubernetes como identificador do usuário; *aud*, o Client ID do provider OIDC; *exp*, a data de expiração do token JWT; *iat*, a data em que o token foi emitido; e *sub*, neste caso, um ID globalmente único. No JWT *id\_token*, temos o seguinte:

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

O Kubernetes não tem Identity Providers OpenID nativos. Por isso, é possível integrar Identity Providers OIDC externos e públicos ou usar o seu próprio IdP em ambientes isolados da internet (air-gapped). Essa configuração funciona bem na maior parte do tempo, mas o que acontece se você precisar se conectar a vários IdPs ou quiser reutilizar o mesmo IdP em outro cluster Kubernetes?

## Clusters com autenticação federada

Como já vimos, o gerenciamento de acesso é crucial em várias partes da infraestrutura para garantir a segurança e verificar a identidade dos usuários do sistema. O gerenciamento de acesso moderno, muitas vezes chamado de Identity and Access Management (IdM), usa o conceito de identidade para resolver problemas de gerenciamento de computadores e usuários. Os administradores do cluster podem atribuir identidades a serviços ou pessoas de uma organização. Essas identidades são usadas depois na autenticação, que confirma que o serviço é quem diz ser. Elas também são usadas na autorização, que determina se o serviço tem permissão para acessar o recurso solicitado.

Um sistema que implementa esses conceitos precisa de:

- Um diretório para armazenar as informações de identidade de usuários e serviços
- Ferramentas para gerenciar essas identidades
- Gerenciamento de serviços privilegiados, com políticas e fluxos de trabalho adequados
- Um subsistema de auditoria

Outro conceito importante nos sistemas modernos de IdM é o single sign-on. Esse método centralizado de controle de acesso permite que um sujeito se autentique uma única vez no sistema e reutilize esse acesso várias vezes. Isso nos leva à autenticação federada: nesse ponto, além de estar autenticado com SSO, o usuário tem acesso aos recursos de outras organizações no mesmo domínio federado. A X.1250 define federação como "uma associação que compreende qualquer número de provedores de serviço e provedores de identidade".

O projeto Pinniped é uma solução poderosa para autenticação federada e reconhecimento de identidade entre clusters Kubernetes, e permite até usar vários provedores de identidade como fonte. Isso é crucial, porque o Kubernetes suporta apenas um provedor de identidade nas suas opções de configuração; ao atuar como um agregador OIDC, o Pinniped oferece muita flexibilidade e controle sobre a autenticação no Kubernetes. Com ele, é possível configurar um domínio federado em um ambiente on-premises com o Active Directory, emulando sites em diferentes locais. As próximas seções se aprofundam na configuração desse cenário.

### Active Directory

O Microsoft Active Directory é uma solução centralizada bem conhecida de gerenciamento de identidade, que permite aos administradores gerenciar os recursos corporativos a partir de um serviço de diretório central, com suporte a vários sites e arquiteturas distribuídas. Desenvolvido pela Microsoft para redes de domínio Windows, ele existe há cerca de 24 anos e foi lançado no Windows 2000 Server Edition. Embora não seja um sistema completo de Identity and Access Management (IAM), o Active Directory tem fortes características de IAM. O Azure lidera, até aqui, a oferta de Identity as a Service (IDaaS); consulte os materiais do provedor de nuvem para mais informações. Esta seção trata apenas da instalação local do serviço on-premises conhecido como Active Directory Domain Services.

Um serviço de diretório é uma estrutura hierárquica que guarda informações sobre objetos (contêineres e não contêineres, também chamados de nós folha) em uma estrutura de dados em árvore. Com suas relações estruturadas, esses objetos formam um *domínio*, com características, limites e recursos próprios, que pode aplicar políticas específicas aos objetos dentro dele. Se a empresa tem subdomínios ou outras separações por sites ou regiões, é possível criar uma *árvore de domínios* para acomodá-los: um conjunto de domínios que reflete a estrutura da organização. O domínio filho também é chamado de subdomínio. O último agrupamento do Active Directory são as "florestas", formadas por um ou mais domínios e árvores de domínios. A criação do primeiro domínio inicia uma floresta e é conhecida como o domínio raiz da floresta. As Organizational Units (OUs) são subgrupos ou suborganizações dentro de um domínio, parecidas com uma unidade de negócio. Elas permitem uma hierarquia extensa de contêineres e objetos, já que o domínio pode aplicar políticas de grupo específicas aos objetos da OU.

Cada novo objeto criado recebe identificadores globalmente únicos, como o GUID, e identificadores de segurança, como o SID. Os Distinguished Names (DN) definem um caminho único para um objeto e são mais fáceis de lembrar do que os GUIDs.

O schema do AD implementa o Lightweight Directory Access Protocol (LDAP) v3, em que muitos atributos podem fazer parte do distinguished name; alguns exemplos são *commonName* (CN), *domainComponent* (DC) e *userid* (UID). Outro conceito essencial é o controlador de domínio, um servidor que responde às requisições de autenticação dentro do domínio Windows. A implantação de um controlador de domínio cria uma estrutura padrão de OUs para separar os tipos de objeto mais comuns, como usuários, computadores e controladores de domínio. É recomendável verificar e copiar as políticas de grupo da OU padrão antes de removê-las e substituí-las por uma OU própria.

O servidor do Active Directory tem várias funções (roles) disponíveis. A que usamos aqui é a Domain Services. A Federation Services pode ser usada para SSO e autenticação federada com SAML entre diferentes controladores AD. No momento, porém, nem o Kubernetes nem qualquer provedor de identidade open source a suporta. Estas são as funções disponíveis:

- Active Directory Domain Services
- Active Directory Federation Services
- Active Directory Lightweight Directory Services
- Active Directory Rights Management Services
- Active Directory Certificate Service

O primeiro passo é instalar a função ADDS e promover o servidor a controlador de domínio. Isso pode ser feito pelo assistente de configuração na interface gráfica (GUI) ou pelo cmdlet *Install-ADDSForest* do PowerShell, assim:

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

Não haverá outro controlador de domínio neste cenário, então garanta que a máquina virtual tenha um endereço IP dedicado. Para conferir se tudo está funcionando depois da instalação, rode no PowerShell:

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

Agora, confira a configuração do controlador de domínio do AD:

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

Use o Active Directory Administrative Center do Windows para começar a montar a estrutura de usuários, grupos e Organizational Units. Não cubro o procedimento completo aqui; neste exemplo, o DN usado é *CN=Bob Pale,OU=Users,OU=Developers,DC=corp,DC=beer*. O diagrama abaixo mostra a estrutura do domínio corp.beer.

{% <devlab.diagram id="ad-tree" label="Árvore do diretório" description="O domínio corp.beer com as unidades organizacionais Sales e Developers e um usuário em cada uma"> %}
flowchart TB
  root["DC=corp,DC=beer"] --> sales["OU=Sales"]
  root --> dev["OU=Developers"]
  sales --> su["OU=Users"] --> alice["CN=Alice IPA"]
  dev --> du["OU=Users"] --> bob["CN=Bob Pale"]
{% </devlab.diagram> %}

Alguns pontos essenciais de segurança: use a função Active Directory Certificate Services e garanta que o seu Windows Server esteja servindo TLS \>=1.2. Conecte-se apenas via Secure LDAP, na porta TCP 636. Se o serviço de certificados não estiver instalado, o Windows envia um pacote RST sem mais detalhes. Para testar, use o comando ldp.exe no host. Se você tem um certificado autoassinado, é essencial exportar a CA raiz, usada para a confiança do cliente na próxima seção; esse passo é obrigatório. Para fazer isso no Windows Server 2022, vá em *Console Root \> Certificate Authority (Local) -\> \<Domain\> -\> Issued Certificates*; no painel da direita, abra a CA existente e copie para um arquivo, exportando como X.509 codificado em Base-64.

{{ <site.figure src="images/ad-ca-export.png" alt="Exportando o certificado do controlador de domínio pelo console Certification Authority como X.509 codificado em Base-64" /> }}

A expiração de usuários só é possível pelo Active Directory, e o logout de clientes externos não é suportado. Para contornar isso, você pode criar algumas políticas. A primeira reduz o tempo de vida do Ticket-Granting-Ticket do Kerberos e limpa a sessão, com o cmdlet New-ADAuthenticationPolicy e a opção -UserTGTLifetimeMins, e depois é aplicada aos objetos. Também é essencial criar uma política que controle a idade da senha, forçando os usuários a renová-la depois de um período específico. Isso pode ser feito com o cmdlet *New-ADFineGrainedPasswordPolicy*.

### Autenticação de usuários com o Pinniped

Neste ponto, o Active Directory está rodando, e conectá-lo ao Kubernetes exige um projeto de terceiros, já que, como vimos, o Kubernetes não oferece um IdP nativo. O Pinniped é um projeto da VMware que permite aos usuários acessar vários clusters a partir de um controller centralizado; ele tem três componentes principais:

1.  O Pinniped Supervisor é um servidor OIDC que permite aos usuários se autenticarem com IdPs externos (neste exemplo, o Active Directory). Com base nas informações do usuário vindas do IdP, ele emite o seu próprio ID token de federação, que é passado para outros clusters.

2.  O Pinniped Concierge é uma API de troca de credenciais que recebe como entrada uma credencial de uma fonte de identidade (o Pinniped Supervisor) e autentica o usuário com ela.

3.  O pinniped é uma ferramenta de linha de comando para gerenciar credenciais e o *kubeconfig* (ela substitui o plugin oidc-login).

No diagrama a seguir, os usuários se autenticam no Active Directory com a ajuda do Supervisor e confirmam sua identidade. Esse processo emite tokens internos, compartilhados com o Concierge via OIDC; como veremos nas configurações, o Concierge tem o Supervisor como emissor OIDC.

{% <devlab.diagram id="pinniped-flow" label="Login com o Pinniped" description="A CLI do Pinniped faz login pelo Supervisor, que faz o bind do usuário no Active Directory via LDAPS e devolve um token específico do cluster, aceito pelo Concierge"> %}
sequenceDiagram
  participant C as CLI pinniped (kubectl)
  participant S as Supervisor
  participant AD as Active Directory (LDAPS)
  participant Co as Concierge
  C->>S: inicia um login federado
  S->>S: encontra o FederationDomain do emissor
  S->>AD: busca o usuário e faz o bind
  alt credenciais inválidas
    AD-->>S: o bind falha
    S-->>C: falha na autenticação
  else válidas
    AD-->>S: usuário e grupos
    S-->>C: ID token específico do cluster
    C->>Co: TokenCredentialRequest (ID token do cluster)
    Co-->>C: credencial do cluster
    C->>Co: kubectl get pods
  end
{% </devlab.diagram> %}

Este post usa o Pinniped v0.29.0. O primeiro passo é instalar o Concierge e o Supervisor com o *kapp*. É possível mudar valores como o número de réplicas de cada deployment e o nível de log para depuração:

```bash
$ kapp deploy --app pinniped-concierge --file \
 https://get.pinniped.dev/v0.29.0/install-pinniped-concierge.yaml
$ kapp deploy --app pinniped-supervisor --file \
 https://get.pinniped.dev/v0.29.0/install-pinniped-supervisor.yaml
```

Com os dois componentes rodando no cluster CAPV, configure o Supervisor como emissor OIDC; isso exige um Load Balancer (com TLS) ou um Ingress. Se você usar um certificado autoassinado no Supervisor, precisa salvar a CA raiz.

O load balancer externo é registrado no DNS como *issuer.corp.beer*, que será o CN do certificado e o subjectAltName, pelo parâmetro addext do comando OpenSSL. Em seguida, crie o Secret usado pelo Supervisor.

```bash
$ openssl req -x509 -newkey rsa:4096 -sha256 -days 365 \
  -nodes -keyout server.key -out server.crt \
  -subj "/CN=issuer.corp.beer" \
  -addext "subjectAltName=DNS:issuer.corp.beer" \
  -CA ca-cert.pem -CAkey ca-key.pem
$ kubectl create secret -n pinniped-supervisor \
 tls credentials --key server.key --cert server.crt
```

O certificado é usado no objeto FederationDomain, que dá acesso a um conjunto de clusters para usuários de provedores de identidade específicos. Os usuários se autenticam nos clusters que confiam no FederationDomain, que oferece isolamento e segmentação da autenticação. Um único Supervisor pode manter vários Federation Domains, cada um com uma string de emissor única, e é possível aplicar pipelines de transformação e políticas nesses casos. Ao configurar o primeiro FederationDomain, haverá apenas um IdP, o do Active Directory.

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

Os Secrets são do tipo TLS, criados a partir dos certificados gerados antes, e o emissor é um nome de DNS resolvível (pode ser interno) que aponta para o LoadBalancer ou o Ingress. Agora crie o *ActiveDirectoryIdentityProvider* no namespace *pinniped-supervisor* e o Secret com as credenciais do AD:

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

A configuração do bind usa as credenciais do Secret. O servidor do Active Directory tem o hostname *windows.corp.beer*; só TLS e LDAPS estão disponíveis. O campo *tls.certificateAuthorityData* guarda a CA raiz extraída antes do AD no Windows; codifique o arquivo com `cat server.crt | base64 -w0` e cole o resultado. O último campo é o userSearch, em que definimos o nome de usuário como o atributo givenName e a base DN apenas como os Users da Organizational Unit Developers. É possível criar consultas muito mais complexas com o campo *filters*. Depois de aplicar os objetos, temos um servidor OIDC rodando com o Active Directory como IdP. A peça que falta nesse quebra-cabeça é usar o Concierge em um novo cluster (ou até no mesmo do Supervisor, se necessário) para fazer a autenticação.

Digamos que o Supervisor esteja instalado no cluster de gerenciamento do CAPI e que os usuários vão se autenticar no cluster de workload; nesse caso, basta instalar o Concierge no cluster de workload. Aplique o *JWTAuthenticator* a seguir e garanta que o audience seja único para cada cluster.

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

No contexto do cluster de workload, rode *pinniped get kubeconfig* para gerar um novo arquivo *kubeconfig*, que pode ser usado e compartilhado com os desenvolvedores. Os tokens expiram diariamente, e os desenvolvedores precisam fazer login na primeira requisição ou quando o acesso expira. Neste exemplo, Bob tenta acessar o cluster.

```bash
$ kubectl get pods
Log in to AD
Username: Bob
Password:
Error from server (Forbidden): pods is forbidden: User "Bob" cannot list resource "pods" in API group "" in the namespace "default"
```

Para forçar o logout do lado do cliente, limpe a pasta `${HOME}/.config/pinniped`.

## Autorização

O outro aspecto importante da segurança de identidade é autorizar o usuário a acessar recursos específicos. Isso é interno ao Kubernetes; o IdP, neste caso, cuida apenas da autenticação. Nesta seção, trato só da autorização do Kubernetes, em termos das APIs e dos recursos existentes. Policy engines externos são o assunto do [post sobre segurança de Pods](@/blog/pod-security-and-policy-engines/index.pt-br.md).

No Kubernetes, a API avalia todos os atributos da requisição em relação a um conjunto predefinido de objetos de autorização e permite ou nega a requisição. Como vimos nos exemplos anteriores, Bob não tem acesso para listar Pods no namespace atual. Como podemos dar essa permissão a ele?

### Permissões RBAC

O Role-Based Access Control (RBAC) é um mecanismo nativo do Kubernetes, definido pelo seguinte grupo de objetos:

- Uma Role define permissões dentro de um namespace específico, que precisa ser informado.
- Uma ClusterRole é um recurso sem namespace, com ações mais amplas. Considere essas diferenças ao usar cada uma.
- RoleBinding e ClusterRoleBinding concedem as permissões definidas na role a um usuário ou grupo de usuários.

Vamos ver na prática como adicionar essa permissão:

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

Os sujeitos podem ser usuários, grupos ou service accounts, e cada binding pode ter um ou mais sujeitos. As Roles são definidas por verbos, que correspondem aos verbos HTTP (POST, GET, PATCH etc.), de acordo com a ação que o usuário quer realizar. No nosso exemplo, permitimos o GET (get para recursos individuais, list para coleções de objetos) sobre o recurso pods no namespace default.

## Auditoria

Auditar eventos em ordem cronológica nas partes críticas do sistema é uma boa prática de longo prazo; isso ajuda a entender os cenários e os componentes afetados em caso de ameaça. Uma auditoria de eventos de segurança busca detectar incidentes e responder a eles o mais rápido possível, para minimizar danos ou perdas. Ela ajuda as organizações a manter a segurança dos seus sistemas e dados, ao dar visibilidade sobre possíveis violações e permitir que tomem as medidas adequadas.

### Eventos do Kubernetes

O Kubernetes tem um mecanismo para registrar os eventos do cluster, com detalhes de quem os causou e quando. São quatro estágios:

1.  RequestReceived - eventos gerados quando o handler de auditoria recebe a requisição.

2.  ResponseStarted - depois que os headers da resposta são enviados, mas antes do envio do corpo.

3.  ResponseComplete - o corpo da resposta foi concluído, e nenhum outro byte será enviado.

4.  Panic - eventos gerados quando ocorre um panic.

E quatro níveis:

1.  None - não registra os eventos que correspondem a essa regra.

2.  Metadata - registra os metadados da requisição (usuário, timestamp, recurso, verbo etc.), mas não o corpo da requisição nem o da resposta.

3.  Request - registra os metadados do evento e o corpo da requisição, mas não o da resposta.

4.  RequestResponse - registra os metadados do evento e os corpos da requisição e da resposta.

É possível iniciar o API server com os parâmetros a seguir e habilitar o Log Backend; todo o conteúdo é gravado no arquivo como registros JSON, e webhooks podem ser configurados para enviar os logs para fora. Não se esqueça de montar os volumes das duas pastas na especificação do API server:

```yaml
# kube-apiserver flags
  - --audit-policy-file=/etc/kubernetes/audit-policy.yaml
  - --audit-log-path=/var/log/kubernetes/audit/audit.log
```

O arquivo de política de auditoria abaixo registra todas as requisições no nível Metadata:

```yaml
apiVersion: audit.k8s.io/v1
kind: Policy
rules:
- level: Metadata
```

E este é o evento de auditoria do usuário tentando buscar um recurso não permitido, neste caso, listar os Pods do namespace *kube-system*:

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

Infelizmente, registrar falhas de autenticação com esse mecanismo é mais complicado, porque ainda não existe um usuário: os logs das requisições ficam associados a um usuário já identificado. Isso significa que essa camada precisa existir no Pinniped. A proposta *1141 Audit Logging* já foi aceita, mas ainda não foi implementada nesta versão.

Uma forma de registrar essas falhas é habilitar o nível DEBUG e enviar os logs para fora do servidor, assunto do post sobre observabilidade desta série. O log de uma falha aparece assim:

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

### Eventos do Windows

Do lado do Windows e do Active Directory, todos os eventos (incluindo falhas e sucessos de login) podem ser acompanhados em *Event Viewer -\> Windows Logs -\> Security*. As falhas de auditoria têm o Event ID 4625.

{{ <site.figure src="images/windows-events.png" alt="Visualizador de Eventos do Windows mostrando uma falha de logon, evento 4625, do usuário bob no domínio CORP" /> }}

## Resumo

- O Kubernetes autentica cada requisição na cadeia de handlers do API server; não existe um objeto User, só identidades provadas por um autenticador.
- Certificados de cliente funcionam, mas são difíceis de gerenciar em escala; o OIDC leva a identidade para um provedor central e dá ao API server um JWT para verificar.
- O Pinniped faz a federação da autenticação entre clusters e pode usar o Active Directory via LDAPS como fonte de identidade.
- O RBAC decide o que um usuário autenticado pode fazer, e os logs de auditoria, tanto no Kubernetes quanto no Windows, registram quem fez o quê.

## Leitura complementar

- [Autenticação no Kubernetes](https://kubernetes.io/docs/reference/access-authn-authz/authentication/)
- [kubelogin](https://github.com/int128/kubelogin)
- [Documentação do Pinniped](https://pinniped.dev/docs/)
- [Auditoria no Kubernetes](https://kubernetes.io/docs/tasks/debug/debug-cluster/audit/)
