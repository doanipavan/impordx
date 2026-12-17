import { useState } from 'react'
import { Factory, Plus, Check, AlertCircle } from 'lucide-react'
import { useSuppliers, useCreateSupplier, useUpdateSupplier } from '../../hooks/useSupplierFilter'
import { useAuth } from '../../hooks/useAuth'
import { useToast } from '../ui/toast'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Supplier } from '../../types'
import { supplierAccent } from '../../lib/utils'

/**
 * Quem fabrica. Até aqui os dois eram criados à mão no painel do Supabase.
 *
 * Duas coisas que esta tela NÃO faz, e é melhor que não faça em silêncio:
 *
 * Criar fornecedor não cria login. A linha aqui serve para marcar, filtrar e
 * colorir o card; quem decide o que uma conta de fornecedor enxerga é
 * `users.supplier_id`, e isso só existe depois que alguém cria a conta. Um
 * fornecedor sem conta é um rótulo — que é exatamente o que um fornecedor
 * brasileiro de acompanhamento precisa ser por enquanto.
 *
 * E o relógio da entrega continua sendo o da China: 60 dias de produção mais
 * 60 até o Brasil, contados da aprovação da amostra. `SUPPLIER_CLOCKS` em
 * `src/lib/utils.ts` só conhece DEQI e Sconcept, e quem não está lá herda o
 * da DEQI. Para fornecedor nacional isso está errado por construção — não há
 * perna de navio —, e o aviso abaixo existe para que ninguém descubra isso
 * pelo Gantt.
 */
export function Suppliers() {
  const { user } = useAuth()
  const { data: suppliers, isLoading } = useSuppliers()
  const create = useCreateSupplier()
  const toast = useToast()
  const [nome, setNome] = useState('')
  const [curto, setCurto] = useState('')

  const isAdmin = user?.role === 'admin'
  const active = suppliers?.filter((s) => s.active !== false) ?? []
  const off = suppliers?.filter((s) => s.active === false) ?? []

  async function add() {
    const name = nome.trim()
    const shortName = curto.trim() || name
    if (name.length < 2) { toast('Type the name first', 'error'); return }
    if (shortName.length > 16) { toast('The short name has to be short — 16 characters at most', 'error'); return }
    try {
      await create.mutateAsync({ name, shortName })
      setNome(''); setCurto('')
      toast(`${shortName} added`, 'success')
    } catch (err) {
      toast((err as Error).message, 'error')
    }
  }

  return (
    <div className="rounded-lg border border-border bg-card p-5">
      <div className="flex items-start gap-3">
        <Factory className="h-5 w-5 text-primary mt-0.5" />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold">Suppliers</p>
          <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
            Who makes the pieces. The short name is what the board, the Gantt and the filter
            show, and it has to be unique.
          </p>
        </div>
        <span className="text-[11px] text-muted-foreground shrink-0">
          {active.length} active
        </span>
      </div>

      {isLoading && <p className="text-xs text-muted-foreground mt-4">Loading…</p>}

      <div className="mt-4 divide-y divide-border">
        {active.map((s) => <Linha key={s.id} supplier={s} canEdit={isAdmin} />)}
      </div>

      {off.length > 0 && (
        <div className="mt-4 pt-3 border-t border-border">
          <p className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold">
            Switched off
          </p>
          <div className="mt-1 divide-y divide-border">
            {off.map((s) => <Linha key={s.id} supplier={s} canEdit={isAdmin} />)}
          </div>
        </div>
      )}

      {isAdmin ? (
        <>
          <div className="mt-4 pt-4 border-t border-border flex items-end gap-2">
            <div className="flex-[2]">
              <Input placeholder="Company name" value={nome}
                onChange={(e) => setNome(e.target.value)} />
            </div>
            <div className="flex-1">
              <Input placeholder="Short name" value={curto}
                onChange={(e) => setCurto(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') add() }} />
            </div>
            <Button size="sm" onClick={add} loading={create.isPending}>
              <Plus className="h-3.5 w-3.5 mr-1" /> Add
            </Button>
          </div>

          <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md
            px-2.5 py-2 mt-3 flex items-start gap-1.5 leading-relaxed">
            <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            <span>
              Adding a supplier here does not create a login for them, and it does not change the
              delivery clock: a new supplier is read with the China rule — 60 days in production
              and 60 more to Brazil, counted from sample approval.
            </span>
          </p>
        </>
      ) : (
        <p className="text-[11px] text-muted-foreground mt-4 pt-4 border-t border-border">
          Only an admin can add or change a supplier.
        </p>
      )}
    </div>
  )
}

function Linha({ supplier, canEdit }: { supplier: Supplier; canEdit: boolean }) {
  const update = useUpdateSupplier()
  const toast = useToast()
  const [name, setName] = useState(supplier.name)
  const [shortName, setShortName] = useState(supplier.short_name)
  const [saved, setSaved] = useState(false)
  const accent = supplierAccent(supplier.short_name)

  const dirty = name.trim() !== supplier.name || shortName.trim() !== supplier.short_name

  async function save() {
    if (!dirty) return
    if (name.trim().length < 2 || shortName.trim().length < 1) {
      setName(supplier.name); setShortName(supplier.short_name)
      return
    }
    try {
      await update.mutateAsync({ id: supplier.id, name, short_name: shortName })
      setSaved(true)
      setTimeout(() => setSaved(false), 1600)
    } catch (err) {
      // Volta ao gravado: campo com valor recusado faz a tela mentir.
      setName(supplier.name)
      setShortName(supplier.short_name)
      toast((err as Error).message, 'error')
    }
  }

  async function toggle() {
    try {
      await update.mutateAsync({ id: supplier.id, active: supplier.active === false })
    } catch (err) {
      toast((err as Error).message, 'error')
    }
  }

  return (
    <div className="py-2 flex items-center gap-2">
      <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${accent.dot}`} />
      <Input className="h-8 text-xs flex-[2]" value={name} disabled={!canEdit}
        onChange={(e) => setName(e.target.value)} onBlur={save}
        onKeyDown={(e) => { if (e.key === 'Enter') save() }} />
      <Input className="h-8 text-xs flex-1" value={shortName} disabled={!canEdit}
        onChange={(e) => setShortName(e.target.value)} onBlur={save}
        onKeyDown={(e) => { if (e.key === 'Enter') save() }} />
      {saved && <Check className="h-3.5 w-3.5 text-green-600 shrink-0" />}
      {canEdit && (
        <button onClick={toggle}
          className="text-[10px] text-muted-foreground hover:text-foreground shrink-0 w-14 text-right">
          {supplier.active === false ? 'Switch on' : 'Switch off'}
        </button>
      )}
    </div>
  )
}
