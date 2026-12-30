import { useState } from 'react'

const IMAGE_KEY = 'k8svision.nodeShellImage'
/** Valor que versões anteriores gravavam sozinhas; vale como "automática". */
const OLD_DEFAULT = 'docker.io/alpine:3.19'

function stored(): string {
  const v = localStorage.getItem(IMAGE_KEY)?.trim() ?? ''
  return v === OLD_DEFAULT ? '' : v
}

/** Imagem do pod auxiliar do nó (Shell do nó e análise de memória). Vazio = automática. */
export function nodeShellImage(): string {
  return stored()
}

/** Preferência: imagem do pod do Shell do nó. */
export function NodeShellPrefs() {
  const [image, setImage] = useState(stored)
  const save = (v: string) => {
    setImage(v)
    if (v.trim()) localStorage.setItem(IMAGE_KEY, v.trim())
    else localStorage.removeItem(IMAGE_KEY)
  }
  return (
    <div className="prefs">
      <h2>Shell do nó</h2>
      <section>
        <label
          className="field"
          title="Imagem do pod temporário e privilegiado criado em kube-system para o shell e a análise de memória do nó. Precisa ter nsenter. Vazio: usa um alpine ou busybox que o nó já tenha; se não houver, docker.io/alpine:3.19."
        >
          <span>Imagem do pod</span>
          <input
            value={image}
            onChange={(e) => save(e.target.value)}
            placeholder="automática (alpine/busybox já presente no nó)"
            spellCheck={false}
            style={{ width: 380, maxWidth: '100%' }}
          />
        </label>
      </section>
    </div>
  )
}
