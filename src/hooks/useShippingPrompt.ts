import { useEffect, useState } from 'react'

/**
 * Qual card está esperando as datas do embarque.
 *
 * Mora fora do React porque quem dispara é a mutação de mover o card — que
 * roda tanto do arrastar no quadro quanto do seletor dentro do card — e quem
 * mostra é um diálogo montado uma única vez no Layout. Sem isto seriam dois
 * diálogos iguais em dois lugares, que é como duas telas começam a divergir.
 *
 * Mesmo mecanismo de `useSupplierFilter`, `useHideArrived` e `useDensity`.
 */
let atual: string | null = null
const listeners = new Set<(v: string | null) => void>()

export function askShipping(cardId: string | null) {
  atual = cardId
  listeners.forEach((fn) => fn(atual))
}

export function useShippingPrompt(): string | null {
  const [value, setValue] = useState(atual)
  useEffect(() => {
    listeners.add(setValue)
    if (atual !== value) setValue(atual)
    return () => { listeners.delete(setValue) }
  }, [value])
  return value
}
