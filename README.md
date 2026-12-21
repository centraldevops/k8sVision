# K8sVision

IDE desktop para gerenciar clusters Kubernetes, feita com Electron, React e TypeScript.

## Funções

- **Clusters:** lê o kubeconfig padrão (`~/.kube/config` ou `KUBECONFIG`), permite adicionar outros arquivos e trocar de contexto e namespace.
- **Visão geral:** nós prontos, contagem de pods por estado, uso de CPU e memória (com metrics-server) e avisos recentes.
- **Navegador de recursos:** Pods, Deployments, StatefulSets, DaemonSets, ReplicaSets, Jobs, CronJobs, Services, Ingresses, EndpointSlices, NetworkPolicies, ConfigMaps, Secrets, HPAs, PVCs, PVs, StorageClasses, RBAC, Nós, Namespaces, Eventos e qualquer recurso customizado (CRD), com filtro e ordenação.
- **Detalhes:** resumo, labels, condições, containers, dados de ConfigMaps e Secrets (decodificados sob demanda) e eventos do objeto.
- **Edição de YAML** com Monaco, aplicando direto no cluster.
- **Ações:** escalar, reiniciar (rollout restart), excluir, executar CronJob agora, suspender/retomar CronJob, cordon/uncordon de nós.
- **Logs em tempo real** com escolha de container, logs anteriores, horários, busca e download.
- **Shell no pod** (terminal xterm.js via exec).
- **Importar clusters:** botão + em Clusters para colar um kubeconfig ou abrir um arquivo; os clusters ficam agrupados e guardados pelo app, sem alterar ~/.kube/config.
- **Criar recursos** a partir de YAML com modelos (Deployment, Service, Ingress, ConfigMap, Secret, Job, CronJob, PVC, Namespace), vários documentos de uma vez.
- **Helm:** releases (values, histórico, manifesto, upgrade, rollback, desinstalar), charts e repositórios (buscar, instalar, adicionar/remover repositório). Requer o Helm 3 instalado.
- **Terminal local** em painel inferior com abas, com kubectl e helm apontando para o cluster selecionado.
- **Nós:** uso de CPU e memória em barras, papéis, taints, condições, IP e drain.
- **Tabelas:** seleção múltipla com exclusão em lote e escolha de colunas.
- **Paleta de comandos** (Ctrl+K): navegar, criar, trocar de cluster e de namespace.
- **Port-forward** com um clique a partir das portas do container, e lista de encaminhamentos ativos.

## Requisitos

- Node.js 22 ou mais novo
- Acesso a um cluster Kubernetes via kubeconfig

## Desenvolvimento

```bash
npm install
npm run dev        # abre o app com recarga automática
npm run typecheck  # checagem de tipos
npm run build      # gera o bundle em out/
```

## Gerar instaladores

```bash
npm run dist:win    # instalador .exe (NSIS)
npm run dist:mac    # .dmg
npm run dist:linux  # AppImage e .deb
```

Os arquivos saem em `release/`. Cada instalador deve ser gerado no sistema operacional correspondente (ou em CI).

## Estrutura

```
src/
  main/      processo principal: acesso ao cluster (@kubernetes/client-node), logs, exec, port-forward
  preload/   ponte segura (contextBridge) entre a interface e o processo principal
  renderer/  interface React
  shared/    tipos e catálogo de recursos usados pelos dois lados
```

## Próximos passos

- Terminal com PTY real (node-pty) para programas interativos
- Métricas detalhadas via Prometheus
- Atualização por watch em vez de polling
- Levar logs e shells de pods para o painel inferior com abas
