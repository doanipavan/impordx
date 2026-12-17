import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { supabase } from '../lib/supabase'
import { Comment } from '../types'
import { useAuth } from './useAuth'

const AUTOR = '*, user:users(id, full_name, email, avatar_url, role, created_at, supplier_id)'

/**
 * The two threads live in one table but in two caches, and a message written in
 * one must not be refetched into the other. Whoever writes says which it was.
 */
function invalidarFio(qc: ReturnType<typeof useQueryClient>, cardId: string, disputeId?: string | null) {
  if (disputeId) qc.invalidateQueries({ queryKey: ['comments', 'dispute', disputeId] })
  else qc.invalidateQueries({ queryKey: ['comments', cardId] })
}

export function useComments(cardId: string) {
  const qc = useQueryClient()

  const query = useQuery({
    queryKey: ['comments', cardId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('comments')
        .select(AUTOR)
        .eq('card_id', cardId)
        // The dispute threads share this table (migration 073). Without this
        // the card's own thread would show them mixed in, out of context.
        .is('dispute_id', null)
        .order('created_at', { ascending: true })
      if (error) throw error
      return data as Comment[]
    },
    enabled: !!cardId,
  })

  useEffect(() => {
    // Same guard as useCards and useNotifications: subscribing twice to one
    // topic tears the page down. Reopening a card fast can overlap the two.
    const channelName = `comments:${cardId}`
    if (supabase.getChannels().some(c => c.topic === `realtime:${channelName}`)) return

    const channel = supabase
      .channel(channelName)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'comments', filter: `card_id=eq.${cardId}` },
        () => qc.invalidateQueries({ queryKey: ['comments', cardId] })
      )
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [cardId, qc])

  return query
}

/**
 * The thread inside one dispute. Same table as the card's comments, so mentions
 * and notifications come for free; the channel is named differently on purpose,
 * because two consumers of one channel name take the page white.
 */
export function useDisputeComments(disputeId: string) {
  const qc = useQueryClient()

  const query = useQuery({
    queryKey: ['comments', 'dispute', disputeId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('comments')
        .select(AUTOR)
        .eq('dispute_id', disputeId)
        .order('created_at', { ascending: true })
      if (error) throw error
      return data as Comment[]
    },
    enabled: !!disputeId,
  })

  useEffect(() => {
    const channelName = `comments:dispute:${disputeId}`
    if (!disputeId) return
    if (supabase.getChannels().some(c => c.topic === `realtime:${channelName}`)) return

    const channel = supabase
      .channel(channelName)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'comments', filter: `dispute_id=eq.${disputeId}` },
        () => qc.invalidateQueries({ queryKey: ['comments', 'dispute', disputeId] })
      )
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [disputeId, qc])

  return query
}

export function useAddComment() {
  const qc = useQueryClient()
  const { user } = useAuth()

  return useMutation({
    mutationFn: async ({ cardId, body, parentId, disputeId, mentionedUserIds = [] }: { cardId: string; body: string; parentId?: string; disputeId?: string; mentionedUserIds?: string[] }) => {
      const { data, error } = await supabase
        .from('comments')
        .insert({ card_id: cardId, user_id: user!.id, body, parent_id: parentId ?? null, dispute_id: disputeId ?? null })
        .select(AUTOR)
        .single()
      if (error) throw error
      return { comment: data as Comment, mentionedUserIds }
    },
    onSuccess: (_data, vars) => {
      invalidarFio(qc, vars.cardId, vars.disputeId)
      supabase.from('activity_logs').insert({ card_id: vars.cardId, user_id: user!.id, action: 'commented' })
      // Notifications are raised by the comments_notify trigger (migration 013).
      // Doing it here meant a fire-and-forget insert that failed silently, and
      // it only ever covered mentions — never a plain comment on your own card.
    },
  })
}

export function useEditComment() {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: async ({ id, cardId: _cardId, body }: { id: string; cardId: string; body: string; disputeId?: string }) => {
      const { error } = await supabase
        .from('comments')
        .update({ body, edited: true, updated_at: new Date().toISOString() })
        .eq('id', id)
      if (error) throw error
    },
    onSuccess: (_d, vars) => {
      invalidarFio(qc, vars.cardId, vars.disputeId)
    },
  })
}

export function useDeleteComment() {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: async ({ id, cardId }: { id: string; cardId: string; disputeId?: string }) => {
      const { error } = await supabase.from('comments').delete().eq('id', id)
      if (error) throw error
      return cardId
    },
    onSuccess: (_d, vars) => {
      invalidarFio(qc, vars.cardId, vars.disputeId)
    },
  })
}
