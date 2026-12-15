import { useState, useRef, useEffect } from 'react'
import { Plus, Trash2, ShoppingCart, Check, X, BookOpen, Download, Paperclip, Package, User } from 'lucide-react'
import { useCardItems, useAddCardItem, useUpdateCardItem, useDeleteCardItem, CardItem } from '../../hooks/useCardItems'
import { usePromoteToOrder, usePromoteToSample } from '../../hooks/useCards'
import { useToast } from '../ui/toast'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { cn, formatFileSize, errorText, COLLECTION_SIZES } from '../../lib/utils'
import { Card, BoardType } from '../../types'
import { Destination, DESTINATIONS, DESTINATION_LABEL, DESTINATION_CHIP } from '../../lib/itemDestination'
import { CatalogPicker } from './CatalogPicker'
import { ExportRFQ } from './ExportRFQ'
import { CatalogItem, CATALOG } from '../../lib/catalog'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../hooks/useAuth'
import { getSignedUrl } from '../../hooks/useAttachments'
import { useItemFunding, useSaveItemFunding } from '../../hooks/useCardFunding'

const isImageName = (name?: string) => /\.(jpe?g|png|webp|gif)$/i.test(name ?? '')

// The uploaded file wins over the catalogue picture: it is the reference for
// this specific line, while the catalogue image is only the generic insert.
function ItemThumbnail({ code, fileName, signedUrl, onOpen }: {
  code?: string
  fileName?: string
  signedUrl?: string
  onOpen?: () => void
}) {
  const catalogue = code ? CATALOG.find(c => c.code.toLowerCase() === code.toLowerCase()) : null
  const hasUpload = !!fileName

  let visual
  if (hasUpload && isImageName(fileName) && signedUrl) {
    // contain, never cover: these are technical drawings, and cropping one
    // silently removes the annotation that made it worth attaching.
    visual = <img src={signedUrl} alt={fileName} title={fileName}
      className="h-10 w-10 object-contain bg-white rounded border border-primary/40 p-0.5" />
  } else if (hasUpload) {
    // A PDF has no preview here, but it must still be visibly attached.
    visual = (
      <div title={fileName}
        className="h-10 w-10 rounded border border-primary/40 bg-primary/5 flex items-center justify-center">
        <span className="text-[8px] font-bold text-primary">PDF</span>
      </div>
    )
  } else if (catalogue) {
    visual = <img src={catalogue.image} alt={catalogue.code}
      className="h-10 w-10 object-contain rounded border border-border bg-white p-0.5" />
  } else {
    visual = <div className="h-10 w-10 rounded border border-dashed border-border bg-muted/40 flex items-center justify-center text-[9px] text-muted-foreground">—</div>
  }

  return (
    <div className="flex flex-col items-center gap-1">
      {hasUpload && onOpen
        ? <button type="button" onClick={onOpen} title={`Open ${fileName}`}>{visual}</button>
        : visual}
      <span className="font-mono text-[10px] font-semibold">{code || '—'}</span>
    </div>
  )
}

interface LineItemsTableProps {
  card: Card
  readonly?: boolean
}

const EMPTY_ITEM = {
  reference_code: '',
  erp_code: '',
  collection: '',
  description: '',
  outside_color: '',
  inside_color: '',
  size: '',
  quantity: 1,
  // Kept as typed, parsed only on save. Holding it as a number meant "1.190"
  // round-tripped to 1.19 mid-keystroke and ate the zero you were typing.
  unit_price_input: '',
  sale_price_input: '',
  notes: '',
  // Client marcado de saída: é a esmagadora maioria, e estoque é a exceção
  // que vale um clique. Nenhum item novo nasce sem destino por esquecimento.
  destination: 'client' as Destination,
}

type NewItem = typeof EMPTY_ITEM

// DEQI quotes to three decimals, and types the comma a Brazilian keyboard gives.
function parsePrice(raw: string): number | undefined {
  const text = raw.trim().replace(',', '.')
  if (!text) return undefined
  const value = Number(text)
  return Number.isFinite(value) ? value : undefined
}

// Duas casas é o normal. A terceira só aparece quando o preço de fato tem uma:
// a coluna é numeric(12,4) porque DEQI cota no milésimo de dólar, e fixar em
// três enchia 127 dos 178 itens de um zero inútil. Cortar em duas, por outro
// lado, esconderia o milésimo — foi o bug que a migração de numeric(10,2)
// consertou, e não vale repeti-lo na tela.
function formatPrice(value: number | null | undefined): string {
  if (value == null) return '—'
  const three = value.toFixed(3)
  return `$${three.endsWith('0') ? value.toFixed(2) : three}`
}

// Kept to two places: a sale price is quoted in centavos, not in tenths of one.
function formatBrl(value: number | null | undefined): string {
  return value == null ? '—' : `R$ ${value.toFixed(2).replace('.', ',')}`
}

// A imagem de um item é para ser vista na tabela, então só os formatos que o
// navegador desenha. Vídeo não entra aqui — instrução vai em Attachments.
const ITEM_FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
const ITEM_FILE_MAX = 20 * 1024 * 1024

export function LineItemsTable({ card, readonly }: LineItemsTableProps) {
  const { user } = useAuth()
  // The sale price is the sell side of the margin. DEQI must never see it —
  // hidden here, though the row itself is still readable through the API.
  const showSale = user?.role !== 'viewer'
  // Para onde a peça vai é assunto da Redantex: o fornecedor produz igual nos
  // dois casos, e saber que um pedido é da linha própria não ajuda a fábrica.
  const showDestination = user?.role !== 'viewer'
  // A divisão entre o que sai pela proforma e o que é acertado na China. Fica
  // em tabela separada por isso mesmo — aqui o `false` só poupa as colunas,
  // quem recusa a leitura é a política de `card_item_funding`.
  const showFunding = user?.role !== 'viewer'

  const { data: items = [], isLoading } = useCardItems(card.id)
  const { data: itemFunding = {} } = useItemFunding(
    showFunding ? card.id : undefined, items.map(i => i.id))
  const addItem = useAddCardItem()
  const updateItem = useUpdateCardItem()
  const saveItemFunding = useSaveItemFunding()
  const deleteItem = useDeleteCardItem()
  const promoteToOrder = usePromoteToOrder()
  const promoteToSample = usePromoteToSample()
  const toast = useToast()

  const [adding, setAdding] = useState(false)
  const [showCatalog, setShowCatalog] = useState(false)
  const [showExport, setShowExport] = useState(false)
  const [selectedCatalogImage, setSelectedCatalogImage] = useState<string | null>(null)
  const [customFile, setCustomFile] = useState<File | null>(null)
  const [uploadingFile, setUploadingFile] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const [newItem, setNewItem] = useState<NewItem>({ ...EMPTY_ITEM })
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editValues, setEditValues] = useState<Partial<CardItem>>({})
  const [editPrice, setEditPrice] = useState('')
  const [editSale, setEditSale] = useState('')
  const [editBank, setEditBank] = useState('')
  const [editPrepaid, setEditPrepaid] = useState(false)
  // A foto do item só podia ser escolhida ao criar: no modo de edição a célula
  // da miniatura virava um campo de texto e não sobrava por onde anexar, então
  // um item lançado sem foto ficava sem foto para sempre.
  const [editFile, setEditFile] = useState<File | null>(null)
  const [removeFile, setRemoveFile] = useState(false)
  const editFileRef = useRef<HTMLInputElement>(null)
  const [generatingOrder, setGeneratingOrder] = useState(false)
  const [generatingSample, setGeneratingSample] = useState(false)
  const [customSize, setCustomSize] = useState(false)

  // Item files live in private storage, so each needs its own signed URL
  // before it can be shown. The ref stops re-signing on every render.
  const [itemUrls, setItemUrls] = useState<Record<string, string>>({})
  const signed = useRef<Set<string>>(new Set())

  useEffect(() => {
    const pending = items.filter(i => i.file_url && !signed.current.has(i.id))
    if (pending.length === 0) return
    pending.forEach(i => signed.current.add(i.id))

    let cancelled = false
    Promise.all(pending.map(async i => {
      try { return [i.id, await getSignedUrl(i.file_url!)] as const }
      catch { return null }  // a missing file just falls back to the icon
    })).then(entries => {
      if (cancelled) return
      const ok = entries.filter((e): e is readonly [string, string] => e !== null)
      if (ok.length) setItemUrls(prev => ({ ...prev, ...Object.fromEntries(ok) }))
    })
    return () => { cancelled = true }
  }, [items])

  // The card's collection decides whether Size is a fixed list or free text.
  const sizeOptions = card.collection ? COLLECTION_SIZES[card.collection] ?? null : null
  const sizeListId = `sizes-${card.id}`

  const totalQty = items.reduce((s, i) => s + i.quantity, 0)
  const totalValue = items.reduce((s, i) => s + (i.quantity * (i.unit_price_usd ?? 0)), 0)
  const totalSale = items.reduce((s, i) => s + (i.quantity * (i.sale_price_brl ?? 0)), 0)
  // O rodapé soma o que a coluna mostra, e nada mais: o numerário de verdade —
  // comissão, crédito do que já foi pago, câmbio — é `fundingTotals`, no painel
  // abaixo. Duas telas somando cada uma o seu total é como dois "+120"
  // diferentes tiraram dois pedidos do gráfico.
  const totalBank = items.reduce((s, i) =>
    s + (i.quantity * (itemFunding[i.id]?.bank_price_usd ?? 0)), 0)
  const totalChina = items.reduce((s, i) => {
    const f = itemFunding[i.id]
    if (!f || f.prepaid || f.bank_price_usd == null || i.unit_price_usd == null) return s
    return s + i.quantity * (i.unit_price_usd - f.bank_price_usd)
  }, 0)

  function handleCatalogSelect(item: CatalogItem | null) {
    setShowCatalog(false)
    setAdding(true)
    // "Other…" belongs to the item you typed it for. Left standing, one custom
    // measurement hid the collection's list from every item added after it.
    setCustomSize(false)
    if (item) {
      setNewItem(v => ({
        ...v,
        reference_code: item.code,
        description: item.label + ' — ' + item.category,
      }))
      setSelectedCatalogImage(item.image)
    } else {
      setNewItem({ ...EMPTY_ITEM })
      setSelectedCatalogImage(null)
    }
  }

  /**
   * Sobe o arquivo de um item e devolve caminho e nome, ou `null` quando algo
   * barrou — o aviso já foi dado a quem clicou.
   *
   * Saiu de `handleAdd` quando a edição passou a aceitar anexo: duas cópias
   * das mesmas checagens seriam duas chances de uma delas deixar passar um
   * HEIC, que o bucket recusa depois do upload inteiro.
   */
  async function uploadItemFile(file: File): Promise<{ file_url: string; file_name: string } | null> {
    // O seletor pede "image/*", que inclui o HEIC das fotos de iPhone. O
    // bucket agora recusa o que não sabe mostrar (migração 034), e sem esta
    // checagem a recusa chegaria como erro cru depois do upload inteiro.
    if (!ITEM_FILE_TYPES.includes(file.type)) {
      const kind = file.name.split('.').pop()?.toUpperCase() || 'this'
      toast(`${kind} files are not accepted — send JPG, PNG, WEBP or PDF`, 'error')
      return null
    }
    if (file.size > ITEM_FILE_MAX) {
      toast(`"${file.name}" is ${formatFileSize(file.size)} — the limit is `
        + `${formatFileSize(ITEM_FILE_MAX)}`, 'error')
      return null
    }
    setUploadingFile(true)
    try {
      // Keep the original name in file_name only — the storage key is derived
      // so spaces and accents in the filename can't break the upload.
      const ext = file.name.split('.').pop()
      const path = `${card.id}/items/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`
      const { error } = await supabase.storage.from('attachments').upload(path, file, { contentType: file.type })
      if (error) {
        console.error('Item file upload failed:', error)
        toast('Could not upload the file', 'error')
        return null
      }
      return { file_url: path, file_name: file.name }
    } finally {
      setUploadingFile(false)
    }
  }

  async function handleAdd() {
    if (!newItem.reference_code && !newItem.description) {
      toast('Enter at least a reference or description', 'error')
      return
    }
    try {
      let file_url: string | undefined
      let file_name: string | undefined

      if (customFile) {
        const up = await uploadItemFile(customFile)
        if (!up) return            // o aviso já saiu; não cria o item pela metade
        file_url = up.file_url
        file_name = up.file_name
      }

      const { unit_price_input, sale_price_input, ...fields } = newItem
      await addItem.mutateAsync({
        card_id: card.id,
        ...fields,
        unit_price_usd: parsePrice(unit_price_input),
        sale_price_brl: parsePrice(sale_price_input),
        file_url,
        file_name,
        sort_order: items.length,
      })
      setNewItem({ ...EMPTY_ITEM })
      setAdding(false)
      setCustomFile(null)
      setSelectedCatalogImage(null)
      setCustomSize(false)
      toast('Item added', 'success')
    } catch (err) {
      // Swallowing this is why a missing column looked like a generic failure.
      console.error('Failed to add item:', err)
      setUploadingFile(false)
      toast('Failed to add item', 'error')
    }
  }

  async function handleUpdate(id: string) {
    try {
      // `undefined` desaparece na serialização e não limparia coluna nenhuma:
      // para apagar o anexo de verdade é preciso mandar null.
      let fileFields: Record<string, string | null> = {}
      if (editFile) {
        const up = await uploadItemFile(editFile)
        if (!up) return            // o aviso já saiu; não salva metade da edição
        fileFields = up
      } else if (removeFile) {
        fileFields = { file_url: null, file_name: null }
      }

      // Campo em branco vira `null`, não `undefined`. `undefined` some no
      // JSON e o apagar não acontecia: era impossível tirar um preço depois de
      // pôr. E quando a edição não mexia em mais nada — o caso comum numa
      // linha sem preço de compra — o corpo do PATCH saía vazio, e um PATCH
      // vazio é recusado antes de chegar à tabela.
      const updates: Record<string, unknown> = {
        ...editValues, ...fileFields,
        unit_price_usd: parsePrice(editPrice) ?? null,
      }

      // O preço de venda mora em `card_item_pricing`, tabela própria e política
      // própria. Só é tocado quando há o que gravar ou o que corrigir: escrever
      // um nulo em toda edição encheria a tabela de linhas vazias e faria cada
      // salvamento depender de uma política que a edição nem precisava.
      const anterior = items.find(i => i.id === id)
      const mexeuNaVenda = editSale.trim() !== '' || anterior?.sale_price_brl != null

      try {
        await updateItem.mutateAsync({ id, cardId: card.id, ...(updates as Partial<CardItem>),
          ...(mexeuNaVenda ? { sale_price_brl: parsePrice(editSale) ?? null } : {}) })
      } catch (err) {
        // Três escritas em três tabelas, cada uma com a sua política: dizer
        // qual delas recusou é a diferença entre consertar e adivinhar.
        throw new Error(`item: ${errorText(err) ?? 'recusado sem mensagem'}`)
      }

      // A divisão vai para a tabela separada, nunca para `card_items`: lá a
      // política de SELECT deixa o fornecedor ler a linha inteira.
      const temDivisao = parsePrice(editBank) !== undefined || editPrepaid
      if (showFunding && (temDivisao || itemFunding[id])) {
        try {
          await saveItemFunding.mutateAsync({
            cardId: card.id, itemId: id,
            bank_price_usd: parsePrice(editBank) ?? null,
            prepaid: editPrepaid,
          })
        } catch (err) {
          throw new Error(`divisão bancária: ${errorText(err) ?? 'recusada sem mensagem'}`)
        }
      }

      // A URL assinada é guardada por id do item e só é pedida uma vez. Sem
      // limpar as duas, a miniatura seguiria mostrando a foto antiga até
      // alguém recarregar a página — e a troca pareceria não ter funcionado.
      if (editFile || removeFile) {
        signed.current.delete(id)
        setItemUrls(prev => {
          const copy = { ...prev }
          delete copy[id]
          return copy
        })
      }
      closeEdit()
    } catch (err) {
      // Era `catch { toast('Failed to update item') }`. A mensagem de verdade
      // ia para o lixo, e com ela a única pista de por que a linha não salva —
      // é a armadilha que o CLAUDE.md descreve, e custou uma sessão inteira de
      // chute aqui.
      console.error('Failed to update item:', err)
      toast(errorText(err) ?? 'Failed to update item', 'error')
    }
  }

  /** Sai da edição sem deixar o anexo escolhido vazando para a próxima linha. */
  function closeEdit() {
    setEditingId(null)
    setEditFile(null)
    setRemoveFile(false)
    if (editFileRef.current) editFileRef.current.value = ''
  }

  // Um clique troca o destino. Abrir o item inteiro para mudar um campo de
  // dois valores é o tipo de atrito que faz ninguém classificar nada.
  async function setDestination(item: CardItem, destination: Destination) {
    try {
      await updateItem.mutateAsync({ id: item.id, cardId: card.id, destination })
    } catch (err) {
      toast(errorText(err) ?? 'Could not change where this item goes', 'error')
    }
  }

  async function handleDelete(id: string) {
    try {
      await deleteItem.mutateAsync({ id, cardId: card.id })
    } catch {
      toast('Failed to delete item', 'error')
    }
  }

  async function handleGenerateOrder() {
    if (items.length === 0) { toast('Add at least one item first', 'error'); return }
    setGeneratingOrder(true)
    try {
      const order = await promoteToOrder.mutateAsync({ id: card.id, fromBoard: card.board as BoardType })
      toast(`Moved to Orders as ${order.ref_number ?? 'a new order'}`, 'success')
    } catch (err) {
      console.error('Failed to move card to Orders:', err)
      toast('Failed to move to Orders', 'error')
    } finally {
      setGeneratingOrder(false)
    }
  }

  async function handleGenerateSample() {
    setGeneratingSample(true)
    try {
      const sample = await promoteToSample.mutateAsync({ id: card.id })
      toast(`Moved to Samples as ${sample.ref_number ?? 'a new sample'}`, 'success')
    } catch (err) {
      console.error('Failed to move card to Samples:', err)
      toast(errorText(err) ?? 'Failed to move to Samples', 'error')
    } finally {
      setGeneratingSample(false)
    }
  }

  if (isLoading) return <p className="text-xs text-muted-foreground">Loading items...</p>

  const canGenerateOrder = (card.board === 'samples' && card.status === 'Approved') ||
    (card.board === 'quotes' && card.status === 'Confirmed')
  // Uma cotação confirmada tem dois caminhos: fazer a amostra antes, que é o
  // normal desde que o pedido passou a exigir uma amostra aprovada, ou ir
  // direto a pedido quando a peça já é conhecida. Sem itens não há o que
  // pedir ao fornecedor, então a amostra não depende deles.
  const canGenerateSample = card.board === 'quotes' && card.status === 'Confirmed'

  return (
    <div className="space-y-3">
      {/* Mounted once for the whole table: the chips are only offered on the
          add form, and every other size field is a plain input. */}
      {sizeOptions && (
        <datalist id={sizeListId}>
          {sizeOptions.map(size => <option key={size} value={size} />)}
        </datalist>
      )}
      <div className="flex items-center justify-between">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
          Product Line Items {items.length > 0 && `(${items.length})`}
        </p>
        <div className="flex items-center gap-2">
          {items.length > 0 && (
            <Button size="sm" variant="outline" onClick={() => setShowExport(true)}>
              <Download className="h-3.5 w-3.5" />
              Export RFQ
            </Button>
          )}
          {canGenerateSample && (
            <Button size="sm" variant="outline" onClick={handleGenerateSample} loading={generatingSample}
              className="gap-1.5" title="Move this quote to the Samples board as a new sample request">
              <Package className="h-3.5 w-3.5" />
              Generate Sample
            </Button>
          )}
          {canGenerateOrder && (
            <Button size="sm" onClick={handleGenerateOrder} loading={generatingOrder} className="gap-1.5"
              title={card.board === 'quotes'
                ? 'Skip the sample and move straight to Orders'
                : 'Move this approved sample to Orders'}>
              <ShoppingCart className="h-3.5 w-3.5" />
              Generate Order
            </Button>
          )}
        </div>
      </div>

      {/* Table. Eight columns in a 600px lane squeeze the text to nothing, so it
          scrolls sideways instead and keeps the sizes and prices readable. */}
      {items.length > 0 && (
        <div className="border border-border rounded-lg overflow-x-auto text-xs scrollbar-thin">
          <table className="w-full min-w-[640px]">
            <thead className="bg-muted/50">
              <tr>
                {['Internal', 'ERP (DEV)', 'Description', 'Size', 'Qty', 'Original $',
                  ...(showFunding ? ['Bank $', 'China $'] : []),
                  ...(showSale ? ['Sale R$'] : []),
                  ...(showDestination ? ['For'] : []), ''].map(h => (
                  <th key={h} className="px-2 py-2 text-left text-[10px] font-semibold text-muted-foreground uppercase">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {items.map((item) => (
                <tr key={item.id} className={cn('group hover:bg-muted/30', editingId === item.id && 'bg-blue-50/50')}>
                  {editingId === item.id ? (
                    <>
                      {/* INTERNAL — o código e o anexo. A miniatura vive nesta
                          célula quando a linha está em repouso; ao editar, ela
                          dava lugar ao campo de texto e levava junto a única
                          forma de mexer na foto. */}
                      <td className="px-1 py-1 w-24 align-top">
                        <Input className="h-6 text-xs px-1"
                          value={String(editValues.reference_code ?? item.reference_code ?? '')}
                          onChange={e => setEditValues(v => ({ ...v, reference_code: e.target.value }))} />
                        <EditFileField
                          current={item.file_name}
                          picked={editFile}
                          removing={removeFile}
                          inputRef={editFileRef}
                          onPick={f => { setEditFile(f); setRemoveFile(false) }}
                          onClear={() => {
                            setEditFile(null)
                            setRemoveFile(!!item.file_url)
                            if (editFileRef.current) editFileRef.current.value = ''
                          }}
                        />
                      </td>
                      {(['erp_code', 'description', 'size'] as const).map(field => (
                        <td key={field} className="px-1 py-1">
                          {/* Size is a list on a collection that has one, but a
                              typed one still saves: correcting a measurement
                              should not mean abandoning the list. */}
                          <Input className="h-6 text-xs px-1" value={String(editValues[field] ?? item[field] ?? '')}
                            list={field === 'size' && sizeOptions ? sizeListId : undefined}
                            onChange={e => setEditValues(v => ({ ...v, [field]: e.target.value }))} />
                        </td>
                      ))}
                      <td className="px-1 py-1 w-12">
                        <Input type="number" className="h-6 text-xs px-1" value={editValues.quantity ?? item.quantity}
                          onChange={e => setEditValues(v => ({ ...v, quantity: Number(e.target.value) }))} />
                      </td>
                      <td className="px-1 py-1 w-16">
                        <Input type="text" inputMode="decimal" className="h-6 text-xs px-1"
                          value={editPrice}
                          onChange={e => setEditPrice(e.target.value)} />
                      </td>
                      {showFunding && (
                        <>
                          <td className="px-1 py-1 w-16">
                            <Input type="text" inputMode="decimal" className="h-6 text-xs px-1"
                              value={editBank}
                              onChange={e => setEditBank(e.target.value)} />
                          </td>
                          {/* CHINA é a subtração, então não se digita. O que
                              se marca aqui é se a peça já foi paga fora do
                              acerto — a caixa muda a conta inteira. */}
                          <td className="px-1 py-1 w-16">
                            <label className="flex items-center gap-1 text-[10px] text-muted-foreground">
                              <input type="checkbox" checked={editPrepaid}
                                onChange={e => setEditPrepaid(e.target.checked)} />
                              paid
                            </label>
                          </td>
                        </>
                      )}
                      {showSale && (
                        <td className="px-1 py-1 w-16">
                          <Input type="text" inputMode="decimal" className="h-6 text-xs px-1"
                            value={editSale}
                            onChange={e => setEditSale(e.target.value)} />
                        </td>
                      )}
                      {showDestination && (
                        <td className="px-2 py-1">
                          <DestinationChip value={item.destination}
                            onChange={readonly ? undefined : d => setDestination(item, d)} />
                        </td>
                      )}
                      <td className="px-1 py-1">
                        <div className="flex gap-1">
                          <button onClick={() => handleUpdate(item.id)} disabled={uploadingFile}
                            title={uploadingFile ? 'Uploading…' : 'Save'}
                            className="p-0.5 text-green-600 hover:bg-green-50 rounded disabled:opacity-40"><Check className="h-3.5 w-3.5" /></button>
                          <button onClick={closeEdit} className="p-0.5 text-muted-foreground hover:bg-muted rounded"><X className="h-3.5 w-3.5" /></button>
                        </div>
                      </td>
                    </>
                  ) : (
                    <>
                      {/* INTERNAL — code + catalog thumbnail */}
                      <td className="px-2 py-1.5 w-24">
                        <ItemThumbnail
                          code={item.reference_code}
                          fileName={item.file_name}
                          signedUrl={itemUrls[item.id]}
                          onOpen={item.file_url ? () => window.open(itemUrls[item.id], '_blank') : undefined}
                        />
                      </td>
                      {/* ERP code in DEV */}
                      <td className="px-2 py-1.5">
                        {item.erp_code
                          ? <span className="font-mono text-[11px]">{item.erp_code}</span>
                          : <span className="text-muted-foreground">—</span>}
                      </td>
                      {/* DESCRIPTION */}
                      <td className="px-2 py-1.5 max-w-[160px]">
                        <span className="line-clamp-2">{item.description || '—'}</span>
                      </td>
                      <td className="px-2 py-1.5">{item.size || '—'}</td>
                      <td className="px-2 py-1.5 font-semibold">{item.quantity}</td>
                      <td className="px-2 py-1.5">{formatPrice(item.unit_price_usd)}</td>
                      {showFunding && (() => {
                        const f = itemFunding[item.id]
                        // CHINA não é coluna no banco: é ORIGINAL menos BANCO,
                        // e some quando a mercadoria já foi paga fora do acerto.
                        const china = f?.bank_price_usd != null && item.unit_price_usd != null
                          && !f.prepaid
                          ? item.unit_price_usd - f.bank_price_usd
                          : null
                        return (
                          <>
                            <td className={cn('px-2 py-1.5',
                              f?.bank_price_usd == null && 'text-muted-foreground')}>
                              {formatPrice(f?.bank_price_usd)}
                            </td>
                            <td className={cn('px-2 py-1.5',
                              china == null && 'text-muted-foreground')}>
                              {f?.prepaid
                                ? <span className="text-[10px] uppercase tracking-wide">paid</span>
                                : formatPrice(china)}
                            </td>
                          </>
                        )
                      })()}
                      {showSale && (
                        <td className={cn('px-2 py-1.5',
                          item.sale_price_brl == null && 'text-muted-foreground')}>
                          {formatBrl(item.sale_price_brl)}
                        </td>
                      )}
                      {showDestination && (
                        <td className="px-2 py-1.5">
                          <DestinationChip value={item.destination}
                            onChange={readonly ? undefined : d => setDestination(item, d)} />
                        </td>
                      )}
                      <td className="px-2 py-1.5">
                        {!readonly && (
                          <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                            <button onClick={() => { setEditingId(item.id); setEditValues({}); setEditPrice(item.unit_price_usd != null ? String(item.unit_price_usd) : '');
                              setEditSale(item.sale_price_brl != null ? String(item.sale_price_brl) : '');
                              setEditBank(itemFunding[item.id]?.bank_price_usd != null ? String(itemFunding[item.id]!.bank_price_usd) : '');
                              setEditPrepaid(itemFunding[item.id]?.prepaid ?? false);
                              // Abrir outra linha não herda o arquivo escolhido na anterior.
                              setEditFile(null); setRemoveFile(false)
                              if (editFileRef.current) editFileRef.current.value = '' }}
                              className="p-0.5 text-muted-foreground hover:text-foreground rounded hover:bg-muted">
                              <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                            </button>
                            <button onClick={() => handleDelete(item.id)}
                              className="p-0.5 text-muted-foreground hover:text-destructive rounded hover:bg-destructive/10">
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        )}
                      </td>
                    </>
                  )}
                </tr>
              ))}

              {/* Totals */}
              {items.length > 1 && (
                <tr className="bg-muted/40 font-semibold">
                  <td colSpan={4} className="px-2 py-1.5 text-right text-muted-foreground text-[10px] uppercase tracking-wide">Total</td>
                  <td className="px-2 py-1.5">{totalQty}</td>
                  <td className="px-2 py-1.5">{totalValue > 0 ? `$${totalValue.toFixed(2)}` : '—'}</td>
                  {showFunding && (
                    <>
                      <td className="px-2 py-1.5">{totalBank > 0 ? `$${totalBank.toFixed(2)}` : '—'}</td>
                      <td className="px-2 py-1.5">{totalChina > 0 ? `$${totalChina.toFixed(2)}` : '—'}</td>
                    </>
                  )}
                  {showSale && (
                    <td className="px-2 py-1.5">
                      {totalSale > 0 ? `R$ ${totalSale.toFixed(2).replace('.', ',')}` : '—'}
                    </td>
                  )}
                  {showDestination && <td />}
                  <td />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Add row */}
      {!readonly && !adding && (
        <button onClick={() => setShowCatalog(true)}
          className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors py-1">
          <BookOpen className="h-3.5 w-3.5" /> Browse catalog / Add item
        </button>
      )}

      {showCatalog && <CatalogPicker onSelect={handleCatalogSelect} onClose={() => setShowCatalog(false)} />}

      {adding && (
        <div className="border border-dashed border-border rounded-lg p-3 space-y-2 bg-muted/20">
          <div className="flex items-center gap-3 mb-1">
            {selectedCatalogImage ? (
              <img src={selectedCatalogImage} alt="" className="h-12 w-12 object-contain rounded-lg border border-border bg-white p-1 shrink-0" />
            ) : (
              <div className="h-12 w-12 rounded-lg border-2 border-dashed border-border flex items-center justify-center shrink-0 text-muted-foreground">
                <Plus className="h-5 w-5" />
              </div>
            )}
            <div>
              <p className="text-xs font-medium">{selectedCatalogImage ? 'Catalog item selected' : 'Custom item'}</p>
              <button type="button" className="text-[10px] text-primary hover:underline" onClick={() => setShowCatalog(true)}>
                {selectedCatalogImage ? 'Change product' : 'Browse catalog'}
              </button>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div><label className="text-[10px] text-muted-foreground">Reference</label>
              <Input className="h-7 text-xs" value={newItem.reference_code} onChange={e => setNewItem(v => ({ ...v, reference_code: e.target.value }))} />
            </div>
            <div><label className="text-[10px] text-muted-foreground">ERP (DEV)</label>
              <Input className="h-7 text-xs font-mono" placeholder="code in DEV" value={newItem.erp_code} onChange={e => setNewItem(v => ({ ...v, erp_code: e.target.value }))} />
            </div>
            <div><label className="text-[10px] text-muted-foreground">Description</label>
              <Input className="h-7 text-xs" placeholder="e.g. Parma — Navy Blue" value={newItem.description} onChange={e => setNewItem(v => ({ ...v, description: e.target.value }))} />
            </div>
          </div>
          {sizeOptions && !customSize ? (
            <div>
              <label className="text-[10px] text-muted-foreground">
                Size <span className="text-muted-foreground/70">· {card.collection}</span>
              </label>
              <div className="flex flex-wrap gap-1.5 mt-0.5">
                {sizeOptions.map(size => (
                  <button
                    key={size}
                    type="button"
                    onClick={() => setNewItem(v => ({ ...v, size }))}
                    className={cn(
                      'text-xs px-2.5 py-1 rounded-full border transition-colors tabular-nums',
                      newItem.size === size
                        ? 'bg-primary text-primary-foreground border-primary font-semibold'
                        : 'bg-muted/50 border-border hover:bg-accent'
                    )}
                  >
                    {size}
                  </button>
                ))}
                {/* A closed table would trap you the day a new measurement shows up. */}
                <button type="button"
                  onClick={() => { setCustomSize(true); setNewItem(v => ({ ...v, size: '' })) }}
                  className="text-xs px-2.5 py-1 rounded-full border border-border bg-card text-muted-foreground italic hover:bg-accent transition-colors">
                  Other…
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-4 gap-2">
              <div className="col-span-2"><label className="text-[10px] text-muted-foreground">Size</label>
                <Input className="h-7 text-xs" placeholder="16 x 16 x 3,5 cm" value={newItem.size}
                  list={sizeOptions ? sizeListId : undefined}
                  onChange={e => setNewItem(v => ({ ...v, size: e.target.value }))} autoFocus={customSize} />
              </div>
              {sizeOptions && (
                <div className="flex items-end">
                  <button type="button" onClick={() => { setCustomSize(false); setNewItem(v => ({ ...v, size: '' })) }}
                    className="h-7 text-xs px-2 rounded text-muted-foreground hover:bg-accent transition-colors">
                    ← list
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-4 gap-2">
            <div><label className="text-[10px] text-muted-foreground">Qty *</label>
              <Input type="number" className="h-7 text-xs" value={newItem.quantity} onChange={e => setNewItem(v => ({ ...v, quantity: Number(e.target.value) }))} />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div><label className="text-[10px] text-muted-foreground">Unit price (USD)</label>
              <Input type="text" inputMode="decimal" placeholder="1.195" className="h-7 text-xs"
                value={newItem.unit_price_input}
                onChange={e => setNewItem(v => ({ ...v, unit_price_input: e.target.value }))} />
            </div>
            {showSale && (
              <div><label className="text-[10px] text-muted-foreground">Sale price (BRL)</label>
                <Input type="text" inputMode="decimal" placeholder="12,90" className="h-7 text-xs"
                  value={newItem.sale_price_input}
                  onChange={e => setNewItem(v => ({ ...v, sale_price_input: e.target.value }))} />
              </div>
            )}
            <div className={showSale ? '' : 'col-span-2'}><label className="text-[10px] text-muted-foreground">Notes</label>
              <Input className="h-7 text-xs" value={newItem.notes} onChange={e => setNewItem(v => ({ ...v, notes: e.target.value }))} />
            </div>
          </div>

          {/* Ao lado do preço, não escondido num "avançado": é a pergunta que
              decide se a peça vira estoque da Redantex ou vai para um cliente,
              e ela precisa ser respondida antes de o item existir. */}
          {showDestination && (
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="text-[10px] font-semibold text-foreground">Goes to</label>
                <div className="flex h-7 rounded-md border border-input bg-background overflow-hidden">
                  {DESTINATIONS.map(d => (
                    <button key={d} type="button"
                      onClick={() => setNewItem(v => ({ ...v, destination: d }))}
                      className={cn('flex-1 flex items-center justify-center gap-1 text-[11px] font-semibold',
                        'border-l border-input first:border-l-0 transition-colors',
                        newItem.destination === d
                          ? d === 'stock' ? 'bg-indigo-600 text-white' : 'bg-foreground text-background'
                          : 'text-muted-foreground hover:bg-accent')}>
                      {d === 'stock' ? <Package className="h-3 w-3" /> : <User className="h-3 w-3" />}
                      {DESTINATION_LABEL[d]}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
          <div className="flex gap-2">
            <Button size="sm" onClick={handleAdd} loading={addItem.isPending || uploadingFile}>
              {uploadingFile ? 'Uploading...' : 'Add item'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setAdding(false); setNewItem({ ...EMPTY_ITEM }); setSelectedCatalogImage(null); setCustomFile(null); setCustomSize(false) }}>Cancel</Button>
          </div>

          {/* File upload for custom items only */}
          {!selectedCatalogImage && (
            <div className="border-t border-border pt-2">
              {customFile ? (
                <div className="flex items-center gap-2 bg-muted rounded px-2 py-1.5 text-xs">
                  <Paperclip className="h-3.5 w-3.5 text-muted-foreground" />
                  <span className="flex-1 truncate">{customFile.name}</span>
                  <span className="text-muted-foreground">{formatFileSize(customFile.size)}</span>
                  <button onClick={() => setCustomFile(null)} className="text-muted-foreground hover:text-destructive"><X className="h-3 w-3" /></button>
                </div>
              ) : (
                <button onClick={() => fileRef.current?.click()}
                  className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground py-1 transition-colors">
                  <Paperclip className="h-3.5 w-3.5" /> Attach reference image or PDF
                </button>
              )}
              <input ref={fileRef} type="file" className="hidden" accept="image/*,application/pdf"
                onChange={e => setCustomFile(e.target.files?.[0] ?? null)} />
            </div>
          )}
        </div>
      )}

      {!canGenerateOrder && items.length > 0 && card.board === 'samples' && (
        <p className="text-[10px] text-muted-foreground">
          "Generate Order" will appear when this sample reaches <strong>Approved</strong> status.
        </p>
      )}

      {showCatalog && <CatalogPicker onSelect={handleCatalogSelect} onClose={() => setShowCatalog(false)} />}
      {showExport && <ExportRFQ card={card} items={items} onClose={() => setShowExport(false)} />}
    </div>
  )
}

/**
 * Anexar, trocar ou tirar a foto de um item já lançado.
 *
 * Mora na célula do código porque é onde a miniatura aparece quando a linha
 * está em repouso: o lugar onde a foto está é o lugar onde se procura mexer
 * nela. Diz em palavras o que vai acontecer ao salvar — "will be removed" é a
 * diferença entre tirar a foto e achar que o clique não pegou.
 */
function EditFileField({ current, picked, removing, inputRef, onPick, onClear }: {
  /** O nome do arquivo que o item já tem, se tiver. */
  current?: string
  /** O arquivo escolhido agora, que ainda não subiu. */
  picked: File | null
  /** O anexo atual sai ao salvar. Diferente de nunca ter havido um. */
  removing: boolean
  inputRef: React.RefObject<HTMLInputElement | null>
  onPick: (f: File | null) => void
  onClear: () => void
}) {
  const nome = picked?.name ?? (removing ? undefined : current)
  const label = picked ? 'Change' : nome ? 'Replace' : 'Add photo'

  return (
    <div className="mt-1">
      <input ref={inputRef} type="file" className="hidden" accept="image/*,application/pdf"
        onChange={e => onPick(e.target.files?.[0] ?? null)} />
      <div className="flex items-center gap-1.5">
        <button type="button" onClick={() => inputRef.current?.click()}
          className="inline-flex items-center gap-1 text-[10px] text-primary hover:underline">
          <Paperclip className="h-2.5 w-2.5" /> {label}
        </button>
        {nome && (
          <button type="button" onClick={onClear} title="Remove the photo"
            className="text-[10px] text-muted-foreground hover:text-destructive">×</button>
        )}
      </div>
      {nome && <p className="text-[9px] text-muted-foreground truncate mt-0.5" title={nome}>{nome}</p>}
      {removing && !picked && <p className="text-[9px] text-destructive mt-0.5">photo will be removed</p>}
    </div>
  )
}

/**
 * Para onde o produto vai, em uma etiqueta que também é o botão de trocar.
 *
 * Sem destino ela aparece tracejada e escrita "Set": um item que ninguém
 * classificou não é um item de cliente, e preencher a lacuna sozinho seria
 * inventar a resposta. Cotações e amostras ficam assim até alguém escolher.
 */
function DestinationChip({ value, onChange }: {
  value?: Destination | null
  onChange?: (d: Destination) => void
}) {
  const next: Destination = value === 'client' ? 'stock' : 'client'
  const Icon = value === 'stock' ? Package : User

  return (
    <button type="button" disabled={!onChange} onClick={() => onChange?.(next)}
      title={onChange ? `Click to mark as ${DESTINATION_LABEL[next]}` : undefined}
      className={cn('inline-flex items-center gap-1 px-1.5 py-0.5 rounded border',
        'text-[10px] font-semibold whitespace-nowrap',
        value ? DESTINATION_CHIP[value] : 'border-dashed border-border text-muted-foreground',
        onChange && 'hover:ring-1 hover:ring-ring cursor-pointer')}>
      <Icon className="h-2.5 w-2.5" />
      {value ? DESTINATION_LABEL[value] : 'Set'}
    </button>
  )
}
