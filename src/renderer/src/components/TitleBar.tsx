import { Minus, Square, X } from 'lucide-react'

export function TitleBar({ version }: { version: string }): React.JSX.Element {
  return <header className="titlebar">
    <span className="titlebar-label">Vinheim Launcher{version && ` · v${version}`}</span>
    <div className="window-actions">
      <button type="button" aria-label="Réduire" onClick={() => window.vinheim.window.minimize()}><Minus size={16}/></button>
      <button type="button" aria-label="Agrandir" onClick={() => window.vinheim.window.toggleMaximize()}><Square size={13}/></button>
      <button type="button" className="close" aria-label="Fermer" onClick={() => window.vinheim.window.close()}><X size={17}/></button>
    </div>
  </header>
}
