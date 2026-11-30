import { useEffect, useState } from 'react'
import { Ship, Loader2 } from 'lucide-react'
import { Dialog, DialogHeader, DialogBody, DialogFooter } from '../ui/dialog'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import { useToast } from '../ui/toast'
import { useCard, useSaveShipping } from '../../hooks/useCards'
import { useShippingPrompt, askShipping } from '../../hooks/useShippingPrompt'
import { errorText, formatDate, orderSchedule } from '../../lib/utils'
import { shipmentOf } from '../../types'

/**
 * As datas do embarque, pedidas assim que o card chega a Shipped.
 *
 * Montado uma única vez, no Layout: o movimento acontece de dois lugares — o
 * arrastar no quadro e o seletor dentro do card — e dois diálogos iguais em
 * dois lugares é como duas telas começam a discordar.
 *
 * Não trava nada. Fechar sem responder deixa o pedido na régua com a previsão
 * de sempre e a marca de ETA faltando; obrigar um número que às vezes ainda
 * não chegou pararia o trabalho por causa do formulário.
 */
export function ShippingDialog() {
  const cardId = useShippingPrompt()
  const { data: card } = useCard(cardId ?? undefined)
  const save = useSaveShipping()
  const toast = useToast()

  const [etd, setEtd] = useState('')
  const [eta, setEta] = useState('')
  const [vessel, setVessel] = useState('')
  const [booking, setBooking] = useState('')

  // Reabrir num card diferente não pode herdar o que foi digitado no anterior.
  useEffect(() => {
    const s = shipmentOf(card)
    setEtd(s?.etd?.slice(0, 10) ?? '')
    setEta(s?.eta?.slice(0, 10) ?? '')
    setVessel(s?.vessel ?? '')
    setBooking(s?.booking ?? '')
  }, [card?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!cardId) return null

  const fechar = () => { if (!save.isPending) askShipping(null) }

  // O que o cliente ouve hoje, para a pessoa ver o que está prestes a mudar.
  const sched = card ? orderSchedule(card) : null
  const atual = sched?.arrival ?? null

  async function salvar() {
    try {
      await save.mutateAsync({ id: cardId!, etd, eta, vessel, booking })
      toast(eta ? 'Shipping dates saved' : 'Saved without an ETA', 'success')
      askShipping(null)
    } catch (err) {
      toast(errorText(err) ?? 'Could not save the shipping dates', 'error')
    }
  }

  return (
    <Dialog open onClose={fechar} size="md" title="Shipping dates">
      <DialogHeader onClose={fechar}>
        <span className="flex items-center gap-2">
          <Ship className="h-4 w-4 text-primary" />
          Shipping dates
        </span>
      </DialogHeader>

      <DialogBody className="space-y-4">
        <p className="text-xs text-muted-foreground leading-relaxed">
          {card?.client_name ? <b className="text-foreground">{card.client_name}</b> : null}
          {card?.ref_number ? <span className="font-mono ml-1.5">{card.ref_number}</span> : null}
          <span className="block mt-1.5">
            Until the forwarder gives a date, every screen and every client email
            answers with the {sched?.arrivalKind === 'forecast' ? 'forecast' : 'plan'}
            {atual ? <> — currently <b className="text-foreground">{formatDate(atual)}</b></> : null}.
            An ETA replaces that estimate everywhere at once.
          </span>
        </p>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="etd">ETD — leaves</Label>
            <Input id="etd" type="date" className="mt-1"
              value={etd} onChange={(e) => setEtd(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="eta">ETA — lands</Label>
            <Input id="eta" type="date" className="mt-1" autoFocus
              value={eta} onChange={(e) => setEta(e.target.value)} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="vessel">Vessel or flight</Label>
            <Input id="vessel" className="mt-1" placeholder="optional"
              value={vessel} onChange={(e) => setVessel(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="booking">Booking or BL</Label>
            <Input id="booking" className="mt-1" placeholder="optional"
              value={booking} onChange={(e) => setBooking(e.target.value)} />
          </div>
        </div>

        {/* O aviso é o ponto da tela: a data não fica guardada aqui dentro. */}
        {eta && (
          <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-2 leading-relaxed">
            If this moves the client's ten-day window, they get an email about it.
            The supplier never sees these dates.
          </p>
        )}
      </DialogBody>

      <DialogFooter>
        <Button variant="outline" onClick={fechar} disabled={save.isPending}>
          Not yet
        </Button>
        <Button onClick={salvar} disabled={save.isPending}>
          {save.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
          Save
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
