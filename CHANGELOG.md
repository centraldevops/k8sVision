# Histórico de versões do K8sVision

Versões seguem o formato MAJOR.MINOR.PATCH: PATCH para correções, MINOR para funções novas, MAJOR para mudanças que quebram compatibilidade.

## 0.5.4 — 29/12/2026

- Shell do nó abre direto ao clicar no ícone de terminal, sem confirmação nem textos. A imagem do pod auxiliar é escolhida sozinha entre as que o nó já tem (alpine, busybox, debian, flannel), o que funciona em cluster sem acesso à internet. Para fixar outra, use Preferências › Shell do nó.
- Copiar e colar nos terminais (shell do nó, shell do pod, terminal local e assistente de IA): Ctrl+C com texto selecionado ou botão direito copia; Ctrl+V ou botão direito cola.
- Shell do nó e do pod: barra limpa, com botão "Encerrar" (o pod auxiliar do nó é apagado) e "Nova sessão" depois de encerrar. No pod, a caixa de contêiner só aparece quando há mais de um.
- Secrets: o ícone de mostrar/ocultar o valor fica logo depois do nome da chave.
- Menu Rede: Gateway API virou um subgrupo destacado que abre e fecha, com os itens recuados.

## 0.5.3 — 29/12/2026

- JVM mais fácil de achar: ícone de xícara na barra lateral do pod, com o nome "JVM" (e "DB") sempre visível mesmo com a barra estreita.
- Painel completo do pod (Workloads › Pods) ganhou o botão JVM, ao lado de Métricas, nos pods Java.

## 0.5.2 — 29/12/2026

- Aba DB: nova coluna Conexão, com a cor do estado de cada banco visto de dentro do pod (conectado, tentando, sem conexão ou n/d). O app lê as conexões TCP já abertas no pod a cada 15 s, sem abrir conexão nova nem usar senha. Texto explicativo trocado por dica ao passar o mouse.
- Correção: na aba JVM, o heap máximo saía dobrado em JVMs com G1 (o app somava as duas gerações). O aviso agora mostra o -Xmx da JVM e diz "igual" quando o heap máximo é igual ao limit do contêiner.
- Correção: o gráfico de memória da aba Detalhes somava todos os contêineres do pod (e séries duplicadas do Prometheus) e comparava com o limit de um só. Agora mostra o contêiner principal, o mesmo do card.

## 0.5.1 — 29/12/2026

- Histórico de eventos: nova seção em Preferências, desligada por padrão. Ligada, o K8sVision guarda a cada minuto os eventos do cluster aberto (todos os namespaces e tipos de objeto, Normal e Warning) por 1 a 90 dias (padrão 7). Os que já saíram do cluster aparecem marcados como "guardado" na aba Eventos dos detalhes, na barra do pod e no Describe. A pasta sugerida é dados\eventos dentro da pasta de instalação, com opção de escolher outra (o histórico vai junto), ver o espaço usado e limpar. O instalador mantém essa pasta ao atualizar.
- Constelações: aglomerados distribuídos para ocupar a tela, com os namespaces críticos primeiro; bolhas pequenas sem texto e com espaço entre elas; alerta de OOMKill recolhido num selo da barra do topo, com os pods clicáveis.
- Barra lateral do pod: largura ajustável arrastando a borda (duplo clique volta ao padrão), com as constelações se reorganizando no espaço livre. Abas Segurança e DB de volta na barra, sem o menu "Mais", e só ícones quando a barra fica estreita.
- Logs: cores ANSI das aplicações exibidas como cores, em vez de códigos.
- JVM: topo da aba mais limpo, detalhes nas dicas, e aviso claro quando o heap máximo passa do limit do contêiner.
- Describe do pod sem eventos explica por que a lista está vazia.
- Removida a importação de clusters do Lens: adicione clusters colando o kubeconfig ou escolhendo um arquivo.

## 0.5.0 — 29/12/2026

- Nós: nova Topologia dos nós abaixo da tabela. O cluster fica no alto, os control-planes logo abaixo e os workers embaixo, ligados por cabos com fluxo animado cuja cor e velocidade seguem a carga. Cada nó é um rack com CPU, memória, LEDs, alerta e uma célula por pod (clicar abre o pod). Em AKS, EKS, GKE e outros gerenciados, o plano de controle aparece como gerenciado e os workers se agrupam por node pool ou zona. Com muitos nós a vista fica compacta.
- Inspeção do nó ao clicar no rack: estado, IP, kubelet, sistema, versão do kernel, condições, pods do nó com filtro Todos | Erros, eventos recentes e Ações rápidas (SRE): Cordon, Drain (sempre com confirmação), Ver Eventos e kubectl describe. O nó inspecionado fica destacado na tabela e racks com pods em erro ganham um selo.
- Painel do nó reorganizado: cabeçalho em uma linha (copiar nome, Ready, papel, Cordon/Uncordon, Drain, shell do nó, excluir) e abas Resumo, Pods, Métricas, Eventos e Editar. O Resumo mostra a memória do nó dividida em pods, fora dos pods e livre, os pods que mais consomem (CPU ou memória) e os metadados recolhidos. O detalhamento fora dos pods continua sendo lido por um pod temporário, com confirmação.
- Correção: com o painel do nó aberto, a topologia não quebra mais a linha dos control-planes nem rola para o lado junto com a tabela.

## 0.4.9 — 28/12/2026

- Constelações mais vivas: bolhas com brilho, halo e respiração, que surgem agrupadas e se acomodam com movimento suave; cada namespace ganha uma nebulosa de cor própria (laranja ou vermelha quando há pods em alerta). Bolhas mais juntas, em cacho, e selo vermelho com o número de reinícios. Quem usa "reduzir movimento" no sistema vê tudo parado.
- O card do pod abre ao passar o mouse e fixa ao clicar.
- Nova barra lateral do pod, aberta em "Clique para detalhes": abas Detalhes (CPU e memória com histórico, recursos, nó, IP, imagem), Describe, Logs, Eventos, Segurança, JVM (heap, GC e threads para pods Java) e DB (bancos que o pod usa, lidos das variáveis e ConfigMaps, sem usuários nem senhas). No topo, copiar nome, terminal, editar, reiniciar e remover.
- Correção: os botões do card ("Clique para detalhes" e Describe) não respondiam ao clique.

## 0.4.8 — 27/12/2026

- Aplicações: novo modo Constelações, padrão da página. Cada namespace é um aglomerado e cada pod uma bolha cuja cor e tamanho mostram o consumo real de CPU ou memória contra o limit do contêiner principal (request na falta dele): verde abaixo de 60%, laranja de 60% a 85%, vermelho acima de 85%, fora de Running ou com mais de 5 reinícios em 24 h. Sem metrics-server, as bolhas ficam cinza com aviso.
- Card do pod ao clicar na bolha (namespace, nó, CPU, memória, reinícios, status, idade) com Describe no formato do kubectl describe, com busca e copiar; valores de variáveis sensíveis ficam ocultos.
- Alerta de risco de OOMKill, zoom, arrastar, enquadrar, foco por namespace, atualização a cada 10, 15 ou 30 s sem mudar as posições, e seletor Cards | Constelações para voltar à tela anterior.

## 0.4.7 — 24/12/2026

- Gateway API: os diagramas do HTTP Route e do Gateway agora são dinâmicos. Cartões em cascata ligados por curvas com fluxo animado e cor pela saúde; arrastar cartões e a vista, zoom, enquadrar, organizar, tela cheia e exportar PNG. Painel lateral com os dados do objeto e chaves para tráfego ao vivo, atualização automática (5, 10 ou 30 s), backends e pods, annotations e condições.
- Métricas reais nos diagramas: CPU dos pods pelo metrics-server; req/s, latência e erros 5xx pelas métricas do Istio no Prometheus do cluster. Sem fonte, o valor aparece como "n/d" com o motivo.
- Namespace: o seletor do topo aceita vários namespaces ao mesmo tempo, com busca e "Todos os namespaces". Vale para as listas de recursos, Aplicações e Helm Releases.

## 0.4.6 — 24/12/2026

- Gateway API: o detalhe do Gateway mostra Gateway Class com link, endereços, condições em selos, um bloco por listener (protocolo, porta, hostname, rotas anexadas, namespaces permitidos, modo TLS, certificados com link e condições) e a tabela das rotas de todos os namespaces ligadas a ele. Conflicted aparece apagado quando é False, que é o estado bom.
- Gateway API: aba Diagrama no Gateway, com clientes, gateway, listeners e a grade de rotas, com filtro. Clicar num listener mostra só as rotas dele; clicar numa rota abre o detalhe dela.

## 0.4.5 — 24/12/2026

- Gateway API: o detalhe das rotas mostra namespace, hostnames, condições em selos, a tabela de gateways (parent refs) com o estado de cada um e as regras, com correspondências, filtros e backends com porta e peso. Gateway, Service e namespace abrem o detalhe ao clicar.
- Gateway API: nova aba Diagrama, com ícone de veleiro, que desenha o caminho do tráfego da rota: cliente, gateways e listeners, a rota, as regras, os Services e os pods com a saúde de cada um. Tem zoom, tela cheia e legenda.
- O namespace aparece com link no resumo de todos os recursos.

## 0.4.4 — 23/12/2026

- Pods: novo detalhe do pod com cartões de status, uso de CPU e memória, infraestrutura, lista de contêineres com barras de uso, metadados, condições e últimos eventos.
- Pods: aba Métricas com gráficos de CPU, memória, rede e disco de 1, 6 ou 24 horas, lidos do Prometheus do cluster.
- Pods: ao abrir o Shell ou os Logs de um pod com mais de um contêiner, um menu pergunta qual contêiner usar.
- Pods: cada contêiner mostra o logotipo da tecnologia detectada pela imagem (WildFly, Redis, PostgreSQL, Nginx, Java, entre outras).
- O botão Visualizar YAML foi retirado; fica só o Editar, com o ícone de lápis.
- Editor YAML: botões Localizar (Ctrl+F) e Substituir (Ctrl+H), com os ícones da caixa de busca e os textos do editor em português.
- Gateway API: o detalhe das rotas (HTTP, gRPC, TLS, TCP, UDP) mostra as condições de cada gateway como selos, em verde quando Accepted e ResolvedRefs estão True. A lista ganhou a coluna "Refs resolvidas".
- Nós: quando o pod da análise de memória não consegue baixar a imagem, o erro mostra o nó e o motivo e explica como trocar a imagem.

## 0.4.3 — 22/12/2026

- Nós: o detalhe do nó mostra os pods que mais consomem CPU ou memória, com a parte do uso do nó que fica fora dos pods.
- Nós: análise sob demanda da memória do servidor (processos, cache de arquivos, kernel, serviços), lida por um pod temporário que pede confirmação antes de ser criado.
- Barra lateral: arraste os clusters para mudar a ordem e escolha a cor de cada um no menu ⋯. A ordem e as cores ficam salvas.

## 0.4.2 — 22/12/2026

- Secrets: cada chave tem um campo de texto com um ícone de olho. Aberto, mostra o valor e permite editar; fechado, mostra o valor em base64. O Salvar pede confirmação e grava só as chaves alteradas. Valores binários aparecem só em base64.
- A aba de edição do YAML agora tem o ícone de lápis e a descrição "Editar", em todos os tipos de recurso.
- Barra lateral: o menu do cluster (Visão geral, Nodes, Workloads, Rede…) abre logo abaixo do cluster conectado, e clicar nele recolhe ou expande o menu.

## 0.4.1 — 21/12/2026

- Instaladores para Windows (.exe), macOS (.dmg para Apple Silicon e Intel) e Linux (.AppImage e .deb), gerados pelo GitHub Actions a cada versão.
- O código público agora compila: o arquivo src/main/kubeconfig.ts estava fora do repositório por causa de uma regra do .gitignore (kubeconfigs reais continuam bloqueados).

## 0.4.0 — 21/12/2026

- Nova Visão geral: faixa de status, cartões de saúde, CPU, memória e pods com anéis e minigráficos, matriz de nós (control-plane e workers), uso na última hora (amostrado pelo app a cada 30 s), resumo de workloads e tabela de alertas e eventos com filtro por severidade, busca e ordenação.
- Segurança: lê os relatórios do Trivy Operator (vulnerabilidades das imagens, configuração, RBAC e segredos expostos, sem mostrar o valor); quando ele não está instalado, mostra como instalar.
- Aplicações: tecnologia de cada aplicação por namespace (Java, Python, Node.js, Go, .NET e outras), consumo, reinícios e OOMKilled; CPU e memória da última hora pelo Prometheus do cluster, quando existe.
- Java: heap, gerações, metaspace, GC e threads lidos direto do pod (os mesmos contadores do jstat), sem Prometheus, com alerta quando o heap máximo passa do limit do contêiner.
- Services: aba de port-forward por porta, com abrir no navegador, copiar endereço e parar.

## 0.3.2 — 21/12/2026

- Versão do app no título da janela (ex.: K8sVision v0.3.2).

## 0.3.1 — 21/12/2026

- O app começa vazio: o kubeconfig do computador (~/.kube/config ou KUBECONFIG) só é lido se você ligar a opção em Preferências > Clusters.

## 0.3.0 — 21/12/2026

- Visão geral com painel de Saúde e capacidade: alocável, reservado (requests), uso real e limits de CPU, memória e pods.
- Validação da saúde por semáforo, checklist ou selo, com 11 verificações: nós, pressão, capacidade, pods pendentes, memória acima do reservado (por nó e por pod), memória perto do limit, desperdício de CPU, tolerância à perda de um nó e equilíbrio entre nós.
- Gráficos de capacidade por nó: barras, anéis (CPU e RAM), mapa de calor, folga e bolhas animadas; em clusters grandes, mostra os 10 nós mais carregados.
- Detalhe do pod: gráficos de CPU e memória por container (uso, request e limit, com cores) e abas com ícones.
- Botão de excluir virou ícone de lixeira.

## 0.2.0 — 21/12/2026

- Nome e visual K8sVision, com logo próprio (timão).
- Clusters em cartões com avatar e status; importação de kubeconfig colado, de arquivo ou do Lens.
- Barra lateral com ícones; Rede com Endpoints, IngressClasses, Port-forwards e Gateway API; Recursos personalizados agrupados por API.
- Nós: aba de pods do nó e shell no nó (pod privilegiado com confirmação, apagado ao fim).
- Logs de pods sem erro de AbortError.
- Ferramentas externas de IA: detecção e instalação das CLIs, assistente integrado num painel lateral e servidor MCP local (desligado por padrão).
- Helm, terminal local, criação por YAML, métricas e drain de nós, paleta de comandos.

## 0.1.0

- Versão inicial (Kubora).
