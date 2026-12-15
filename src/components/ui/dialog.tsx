import { ReactNode, useEffect, useRef } from 'react'
import { X } from 'lucide-react'
import { cn } from '../../lib/utils'
import { Button } from './button'

interface DialogProps {
  open: boolean
  onClose: () => void
  children: ReactNode
  size?: 'sm' | 'md' | 'lg' | 'xl' | 'full'
  title?: string
}

export function Dialog({ open, onClose, children, size = 'md', title }: DialogProps) {
  // `onClose` é quase sempre uma arrow escrita no JSX, ou seja, uma função nova
  // a cada render de quem monta o diálogo. Com ela na lista de dependências o
  // efeito rodava inteiro a cada render — e a limpeza junto, devolvendo
  // `body.overflow` ao normal enquanto o diálogo ainda estava aberto. Guardada
  // numa ref, a tecla Esc continua chamando a versão mais recente e o efeito
  // passa a depender só de abrir e fechar, que é o que ele realmente observa.
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    if (!open) return
    const handleKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeRef.current() }
    document.addEventListener('keydown', handleKey)
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', handleKey)
      document.body.style.overflow = ''
    }
  }, [open])

  if (!open) return null

  const sizeClass = {
    sm: 'max-w-sm',
    md: 'max-w-lg',
    lg: 'max-w-2xl',
    xl: 'max-w-4xl',
    full: 'max-w-[95vw] h-[95vh]',
  }[size]

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="fixed inset-0 bg-black/40 backdrop-blur-sm animate-fade-in"
        onClick={onClose}
      />
      <div
        className={cn(
          'relative z-10 w-full rounded-xl bg-card shadow-modal border border-border animate-slide-up',
          sizeClass,
          size === 'full' ? 'flex flex-col' : 'max-h-[90vh] overflow-y-auto'
        )}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        {children}
      </div>
    </div>
  )
}

export function DialogHeader({ children, onClose }: { children: ReactNode; onClose?: () => void }) {
  return (
    <div className="flex items-center justify-between px-6 py-4 border-b border-border shrink-0">
      <div className="font-semibold text-base">{children}</div>
      {onClose && (
        <Button variant="ghost" size="icon" onClick={onClose} className="h-7 w-7 -mr-1">
          <X className="h-4 w-4" />
        </Button>
      )}
    </div>
  )
}

export function DialogBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('px-6 py-4 overflow-y-auto flex-1', className)}>{children}</div>
}

export function DialogFooter({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex items-center justify-end gap-2 px-6 py-4 border-t border-border shrink-0', className)}>
      {children}
    </div>
  )
}
