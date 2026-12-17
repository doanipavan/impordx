import { useEffect, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { Supplier } from '../types'

const STORAGE_KEY = 'rdx.supplierFilter'

/** 'all', or a supplier id. */
export type SupplierFilter = string

/**
 * The supplier scope, shared by every view that shows cards.
 *
 * It lives outside React so the board, the Gantt and the page header all read
 * one value and re-render together — a filter that means one thing above the
 * chart and another inside it is worse than no filter. Subscribers are held in
 * a plain Set rather than a context provider, which keeps this usable from any
 * component without threading a provider through the tree.
 *
 * This is convenience, not protection. What a supplier account may read is
 * decided by the database (migration 031); hiding rows here would do nothing
 * for someone calling the API directly, exactly as with value_brl.
 */
let current: SupplierFilter = (() => {
  try {
    return localStorage.getItem(STORAGE_KEY) || 'all'
  } catch {
    return 'all'
  }
})()

const listeners = new Set<(v: SupplierFilter) => void>()

export function setSupplierFilter(value: SupplierFilter) {
  current = value
  try {
    localStorage.setItem(STORAGE_KEY, value)
  } catch {
    // Private windows and blocked site data both throw here. The filter still
    // works for this session; it just will not be remembered.
  }
  listeners.forEach((fn) => fn(value))
}

export function useSupplierFilter(): [SupplierFilter, (v: SupplierFilter) => void] {
  const [value, setValue] = useState(current)
  useEffect(() => {
    listeners.add(setValue)
    // Another component may have changed it between render and effect.
    if (current !== value) setValue(current)
    return () => { listeners.delete(setValue) }
  }, [value])
  return [value, setSupplierFilter]
}

/**
 * Every supplier this account can see.
 *
 * A supplier login gets exactly one row back — its own — because of the
 * suppliers policy in migration 032. That is what hides the switch for Ashley
 * and Carlos: with one supplier there is nothing to switch between.
 */
const CAMPOS = 'id, name, short_name, active'

export function useSuppliers() {
  return useQuery({
    queryKey: ['suppliers'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('suppliers')
        .select(CAMPOS)
        .order('short_name')
      if (error) throw error
      return (data ?? []) as Supplier[]
    },
    staleTime: 5 * 60 * 1000,
  })
}

/**
 * Um fornecedor novo.
 *
 * Só `admin` passa — a política de `suppliers` (032) exige o papel, e um
 * `member` recebe de volta zero linhas em vez de um erro, que é como o
 * PostgREST recusa um insert. Daí o `maybeSingle` seguido da checagem: sem
 * ela, cadastrar sem permissão pareceria ter funcionado.
 *
 * O nome curto é único sem olhar maiúsculas (índice em `lower(short_name)`),
 * e é ele que aparece no quadro, no Gantt e no filtro. "Deqi" e "DEQI" seriam
 * o mesmo fornecedor duas vezes.
 */
export function useCreateSupplier() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ name, shortName }: { name: string; shortName: string }) => {
      const { data, error } = await supabase
        .from('suppliers')
        .insert({ name: name.trim(), short_name: shortName.trim() })
        .select(CAMPOS)
        .maybeSingle()
      // As duas recusas não chegam do mesmo jeito. O insert bate no WITH CHECK
      // da política e levanta 42501, que viria à tela como "new row violates
      // row-level security policy for table suppliers"; o `!data` é a rede
      // para a recusa que volta vazia, sem erro.
      if (error) {
        throw new Error(
          error.code === '23505' ? 'There is already a supplier with that short name'
          : error.code === '42501' ? 'Only an admin can add a supplier'
          : error.message)
      }
      if (!data) throw new Error('Only an admin can add a supplier')
      return data as Supplier
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['suppliers'] }),
  })
}

/**
 * Renomear, ou ligar e desligar.
 *
 * Não há apagar, de propósito: `cards.supplier_id` aponta para cá sem cascata,
 * então o banco recusaria o delete do fornecedor que tem pedido — e aceitaria
 * o do fornecedor recém-criado por engano, que é justamente o caso em que
 * alguém clicaria. Desligar tira do seletor e deixa o histórico de pé.
 */
export function useUpdateSupplier() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ id, ...patch }: Partial<Supplier> & { id: string }) => {
      const body: Record<string, unknown> = {}
      if (patch.name !== undefined) body.name = patch.name.trim()
      if (patch.short_name !== undefined) body.short_name = patch.short_name.trim()
      if (patch.active !== undefined) body.active = patch.active

      const { data, error } = await supabase
        .from('suppliers')
        .update(body)
        .eq('id', id)
        .select(CAMPOS)
        .maybeSingle()
      // Aqui o caminho normal da recusa é o vazio: um update que não encontra
      // linha permitida não levanta nada, devolve nenhuma linha.
      if (error) {
        throw new Error(error.code === '23505'
          ? 'There is already a supplier with that short name'
          : error.message)
      }
      if (!data) throw new Error('Only an admin can change a supplier')
      return data as Supplier
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['suppliers'] })
      // O nome curto viaja embutido no card (`supplier:suppliers(short_name)`),
      // que é de onde saem a cor e o relógio de entrega. Sem reler, o quadro
      // segue mostrando a grafia velha até alguém recarregar a página.
      queryClient.invalidateQueries({ queryKey: ['cards'] })
    },
  })
}

/** Keeps the cards a filter admits. */
export function matchesSupplier(card: { supplier_id?: string }, filter: SupplierFilter): boolean {
  return filter === 'all' || card.supplier_id === filter
}
