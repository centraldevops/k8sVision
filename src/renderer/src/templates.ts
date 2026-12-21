/** Modelos de YAML para criar recursos. NAMESPACE é trocado pelo namespace escolhido. */
export interface Template {
  id: string
  label: string
  kind: string
  yaml: string
}

export const TEMPLATES: Template[] = [
  {
    id: 'deployment',
    label: 'Deployment',
    kind: 'Deployment',
    yaml: `apiVersion: apps/v1
kind: Deployment
metadata:
  name: minha-app
  namespace: NAMESPACE
  labels:
    app: minha-app
spec:
  replicas: 1
  selector:
    matchLabels:
      app: minha-app
  template:
    metadata:
      labels:
        app: minha-app
    spec:
      containers:
        - name: app
          image: nginx:1.27
          ports:
            - containerPort: 80
          resources:
            requests:
              cpu: 100m
              memory: 128Mi
            limits:
              memory: 256Mi
`
  },
  {
    id: 'service',
    label: 'Service',
    kind: 'Service',
    yaml: `apiVersion: v1
kind: Service
metadata:
  name: minha-app
  namespace: NAMESPACE
spec:
  type: ClusterIP
  selector:
    app: minha-app
  ports:
    - name: http
      port: 80
      targetPort: 80
`
  },
  {
    id: 'ingress',
    label: 'Ingress',
    kind: 'Ingress',
    yaml: `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: minha-app
  namespace: NAMESPACE
spec:
  rules:
    - host: minha-app.exemplo.local
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: minha-app
                port:
                  number: 80
`
  },
  {
    id: 'configmap',
    label: 'ConfigMap',
    kind: 'ConfigMap',
    yaml: `apiVersion: v1
kind: ConfigMap
metadata:
  name: minha-config
  namespace: NAMESPACE
data:
  CHAVE: valor
`
  },
  {
    id: 'secret',
    label: 'Secret',
    kind: 'Secret',
    yaml: `apiVersion: v1
kind: Secret
metadata:
  name: meu-secret
  namespace: NAMESPACE
type: Opaque
# stringData aceita texto puro; o Kubernetes converte para base64.
stringData:
  USUARIO: troque-aqui
`
  },
  {
    id: 'job',
    label: 'Job',
    kind: 'Job',
    yaml: `apiVersion: batch/v1
kind: Job
metadata:
  name: meu-job
  namespace: NAMESPACE
spec:
  backoffLimit: 2
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: job
          image: busybox:1.36
          command: ["sh", "-c", "echo ola && sleep 5"]
`
  },
  {
    id: 'cronjob',
    label: 'CronJob',
    kind: 'CronJob',
    yaml: `apiVersion: batch/v1
kind: CronJob
metadata:
  name: meu-cronjob
  namespace: NAMESPACE
spec:
  schedule: "0 3 * * *"
  jobTemplate:
    spec:
      template:
        spec:
          restartPolicy: OnFailure
          containers:
            - name: job
              image: busybox:1.36
              command: ["sh", "-c", "date"]
`
  },
  {
    id: 'pvc',
    label: 'PersistentVolumeClaim',
    kind: 'PersistentVolumeClaim',
    yaml: `apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: meus-dados
  namespace: NAMESPACE
spec:
  accessModes: ["ReadWriteOnce"]
  resources:
    requests:
      storage: 1Gi
`
  },
  {
    id: 'namespace',
    label: 'Namespace',
    kind: 'Namespace',
    yaml: `apiVersion: v1
kind: Namespace
metadata:
  name: novo-namespace
`
  },
  { id: 'blank', label: 'Em branco', kind: '', yaml: '' }
]

export function templateFor(kind?: string): Template {
  return TEMPLATES.find((t) => t.kind === kind) ?? TEMPLATES[0]
}

export function fillTemplate(t: Template, namespace: string): string {
  return t.yaml.replace(/NAMESPACE/g, namespace || 'default')
}
