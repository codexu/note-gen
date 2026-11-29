'use client'

// Fork（almanac ALMNC-54.8）：審核分頁的就地決定——按下去卡片先收起（動畫），動作做完從清單消失；
// toast 帶「復原 Z」，Z 從復原堆疊拿最後一步。能不能復原看來源（lib/workbench/actions.ts）。
import { useCallback } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { DraftNotApplied } from '@/lib/decide/actions'
import { OrganizeConflict } from '@/lib/organize/transaction'
import { SlotUnavailable } from '@/lib/timeslots/apply'
import { useAgentTaskStore } from '@/lib/agent-tasks'
import { discussProposal, openConversation } from '@/lib/proposals/actions'
import { researchRefusalOf } from '@/lib/research-map/proposal-refusal'
import { researchPublicationNotice } from '@/lib/research-map/publication-errors'
import { dateKey } from '@/lib/today/today-model'
import type { CardAction, WorkbenchCard } from '@/lib/workbench/cards'
import { memberCard, nextCursor } from '@/lib/workbench/cards'
import {
  acceptBatchCard, acceptCard, completeTask, confirmStillValid, removeDomainChoice, confirmToCommander, deleteFailedSource, dropCard, pauseLegacy, processSource, rejectSource,
  resolveLegacyPack, resolveReviewPack, retryCapture, scheduleCardTask, startLegacy, type Undo,
} from '@/lib/workbench/actions'
import { currentUnmarkedLegacy } from '@/lib/workbench/use-workbench'
import type { DeskMaterial } from '@/lib/workbench/desk'
import useWorkbenchStore from '@/stores/workbench'

const LEAVE_MS = 200

export function deskMaterialsOf(card: WorkbenchCard): DeskMaterial[] {
  if (card.notePaths?.length) {
    return card.notePaths.map(path => ({ id: path, kind: 'note' as const, path, title: (path.split('/').pop() ?? path).replace(/\.md$/i, ''), text: '' }))
  }
  if (card.sourceId) return [{ id: `src:${card.sourceId}`, kind: 'source', sourceId: card.sourceId, title: card.title, text: card.summary }]
  if (card.notePath) return [{ id: card.notePath, kind: 'note', path: card.notePath, title: card.title, text: '' }]
  return [{ id: card.key, kind: 'note', title: card.title, text: card.summary }]
}

/** 執行一次復原（Z 或 toast 上的按鈕）。 */
export function useUndo() {
  const t = useTranslations('workbench.toast')
  const opsT = useTranslations('ops.domainUndo')
  const researchT = useTranslations('researchMap.proposal')
  return useCallback(async () => {
    const store = useWorkbenchStore.getState()
    const entry = store.popUndo()
    if (!entry) {
      toast(t('nothing'))
      return
    }
    if (!entry.undo) {
      toast(t('cannotUndo'))
      return
    }
    try {
      const result = await entry.undo()
      if (result === false) {
        toast.error(t('cannotUndo'))
        return
      }
      if (entry.cardKey) {
        if (store.filter !== 'all') store.setFilter('all')
        useWorkbenchStore.getState().setCursor(entry.cardKey)
      }
      toast(t('undone'))
      // Fork（almanac ALMNC-72）：撤回成立領域提案時選了「一起撤回專家」：告知刪了，或為什麼保留。
      const { expertOutcomeOf } = await import('@/lib/ops/domain-undo-runtime')
      const expert = expertOutcomeOf(result)
      if (expert?.status === 'removed') toast(opsT('expertRemoved', { name: expert.expert.name }))
      else if (expert?.status === 'kept') {
        toast(opsT('expertKept', { name: expert.expert.name, reasons: expert.reasons.map(reason => opsT(`reasons.${reason}`)).join('；') }))
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'DomainUndoCancelled') {
        // 詢問時按了取消：什麼都沒動，放回復原堆疊。
        useWorkbenchStore.getState().pushUndo(entry)
        return
      }
      console.error('[workbench] undo failed:', error)
      const research = researchPublicationNotice(error)
      toast.error(research ? researchT(research) : t('cannotUndo'))
    }
  }, [opsT, researchT, t])
}

export function useCardActions({ visible, commanderName }: { visible: readonly WorkbenchCard[], commanderName: string }) {
  const t = useTranslations('workbench')
  const decideT = useTranslations('decide')
  const week = useTranslations('week')
  const organize = useTranslations('organize')
  const researchT = useTranslations('researchMap.proposal')
  const undo = useUndo()

  const record = useCallback((message: string, undoFn: Undo, cardKey: string) => {
    useWorkbenchStore.getState().pushUndo({ message, undo: undoFn, cardKey })
    toast(message, { action: { label: `${t('toast.undo')} Z`, onClick: () => void undo() } })
  }, [t, undo])

  const fail = useCallback((error: unknown) => {
    // Fork（almanac ALMNC-96.8）：研究提案改版被拒絕時說明原因。
    const research = researchRefusalOf(error)
    const publication = researchPublicationNotice(error)
    if (research) {
      toast.error(researchT(`refused.${research}`))
    } else if (publication) {
      console.warn('[workbench] research publication refused:', error)
      toast.error(researchT(publication))
    } else if (error instanceof DraftNotApplied) {
      const taskId = error.taskId
      toast.error(error.conflict ? decideT('conflict') : decideT('failed'), { action: { label: decideT('openReview'), onClick: () => useAgentTaskStore.getState().openSheet(taskId) } })
    } else if (error instanceof OrganizeConflict) {
      toast.error(organize('conflict'))
    } else if (error instanceof SlotUnavailable) {
      toast.error(week('slotUnavailable'))
    } else if (error instanceof Error && error.name === 'MocBatchStale') {
      // Fork（almanac ALMNC-69.10）：整批檢查卡按下去前 MOC 又被改過：卡片已重新比對，請 Scott 再確認。
      toast.error(t('toast.mocBatchStale'))
    } else {
      console.error('[workbench] action failed:', error)
      toast.error(t('toast.failed'))
    }
  }, [decideT, organize, researchT, t, week])

  /** 收起、做動作、記復原。失敗就把卡片放回來。 */
  const settle = useCallback(async (card: WorkbenchCard, run: () => Promise<Undo>, message: string | (() => string)) => {
    const store = useWorkbenchStore.getState()
    const next = nextCursor(visible, card.key)
    store.setLeaving(card.key, true)
    try {
      await new Promise(resolve => setTimeout(resolve, LEAVE_MS))
      const undoFn = await run()
      const state = useWorkbenchStore.getState()
      if (state.cursor === card.key || state.cursor === null) state.setCursor(next)
      if (state.expanded === card.key) state.setExpanded(next && state.expanded ? next : null)
      record(typeof message === 'function' ? message() : message, undoFn, card.key)
    } catch (error) {
      fail(error)
    } finally {
      useWorkbenchStore.getState().setLeaving(card.key, false)
    }
  }, [fail, record, visible])

  /**
   * Fork（almanac ALMNC-65.2）：批次卡「全部接受」。逐則寫入，某一則失敗不影響其他則；成功的記一筆可以 Z 復原，
   * 失敗的另外報錯並留在清單上（剩兩則以上仍是批次卡，剩一則就變回單卡）。
   */
  const settleBatch = useCallback(async (card: WorkbenchCard) => {
    const store = useWorkbenchStore.getState()
    const next = nextCursor(visible, card.key)
    store.setLeaving(card.key, true)
    try {
      await new Promise(resolve => setTimeout(resolve, LEAVE_MS))
      const result = await acceptBatchCard(card)
      const titles = result.failed.map(entry => `「${entry.item.title}」`).join('、')
      for (const entry of result.failed) console.error('[workbench] batch item failed:', entry.item.key, entry.error)
      if (!result.accepted.length) {
        toast.error(t('toast.batchFailed', { titles }))
        return
      }
      const state = useWorkbenchStore.getState()
      if (!result.failed.length) {
        if (state.cursor === card.key || state.cursor === null) state.setCursor(next)
        if (state.expanded === card.key) state.setExpanded(next && state.expanded ? next : null)
      }
      record(t('toast.batchAccepted', { count: result.accepted.length }), result.undo, card.key)
      if (result.failed.length) toast.error(t('toast.batchPartial', { count: result.failed.length, titles }))
    } catch (error) {
      fail(error)
    } finally {
      useWorkbenchStore.getState().setLeaving(card.key, false)
    }
  }, [fail, record, t, visible])

  const putAside = useCallback((card: WorkbenchCard, until?: string) => {
    const store = useWorkbenchStore.getState()
    const next = nextCursor(visible, card.key)
    store.putAside(card, until)
    if (store.cursor === card.key) store.setCursor(next)
    if (store.expanded === card.key) store.setExpanded(null)
    record(until ? t('toast.asidedUntil', { title: card.title, date: until }) : t('toast.asided', { title: card.title }), async () => {
      useWorkbenchStore.getState().takeBack(card.key)
    }, card.key)
  }, [record, t, visible])

  const openDesk = useCallback((card: WorkbenchCard, materials = deskMaterialsOf(card)) => {
    useWorkbenchStore.getState().openDesk(materials, card.key)
  }, [])

  const run = useCallback(async (card: WorkbenchCard, action: CardAction, payload?: { note?: string, time?: string, choice?: string, itemKey?: string }): Promise<unknown> => {
    // Fork（almanac ALMNC-96.8）：看得到但現在不能做的動作（研究卡的接受）。
    if (card.disabledActions?.includes(action)) return
    // Fork（almanac ALMNC-65.2）：批次卡裡逐則接受／退回：組回那一則的單卡，走原本的動作（toast、復原都一樣）。
    if (card.kind === 'batch' && payload?.itemKey) {
      const member = memberCard(card, payload.itemKey, Date.now())
      if (!member || (action !== 'accept' && action !== 'drop')) return
      return action === 'accept'
        ? settle(member, () => acceptCard(member), t('toast.accepted', { title: member.title }))
        : settle(member, () => dropCard(member), t('toast.dropped', { title: member.title }))
    }
    const title = card.title
    // Fork（almanac ALMNC-69.10）：整批檢查卡：全部接受（卡上取消的那幾條不套用）／全部取消（MOC 收錄改回上次的狀態）。
    if (card.kind === 'mocBatch' && (action === 'accept' || action === 'drop')) {
      let message = ''
      return settle(card, async () => {
        const { settleMocBatch } = await import('@/lib/moc/reconcile-runtime')
        const result = await settleMocBatch(action === 'accept' ? 'accept' : 'reject')
        message = action === 'accept' ? t('toast.mocBatchAccepted', { applied: result.applied, cancelled: result.cancelled }) : t('toast.mocBatchRestored')
        return result.undo
      }, () => message)
    }
    switch (action) {
      case 'accept':
        if (card.kind === 'batch') return settleBatch(card)
        return settle(card, () => acceptCard(card), t('toast.accepted', { title }))
      case 'drop':
        return settle(card, () => dropCard(card), t('toast.dropped', { title }))
      case 'discuss': {
        const note = payload?.note ?? ''
        const key = card.decide?.key ?? card.key
        try {
          const id = await discussProposal({ key, conversationId: card.conversationId }, note,
            text => decideT('discuss.message', { title, note: text }),
            revised => decideT('discuss.revised', { title: revised }))
          if (id !== null) toast(decideT('discuss.done', { title }))
          return true
        } catch (error) {
          // 再次討論表單看到 false 就留著、不清掉輸入的文字（ALMNC-56 重跑稽核）
          fail(error)
          return false
        }
      }
      case 'done':
        if (!card.task) return
        return settle(card, () => completeTask(card.task!), t('toast.done', { title }))
      case 'schedule':
        if (!card.task || !payload?.time) return
        return settle(card, () => scheduleCardTask(card.task!, payload.time!), t('toast.scheduled', { title, time: payload.time }))
      case 'stillValid':
        if (!card.notePath) return
        return settle(card, () => confirmStillValid(card.notePath!, dateKey(new Date())), t('toast.stillValid', { title }))
      case 'toCommander':
        if (!card.notePath) return
        return settle(card, () => confirmToCommander(card.notePath!), t('toast.toCommander', { title, name: commanderName }))
      // Fork（almanac ALMNC-54.10）：照建議處理帶著初步判斷交給指揮官；處理不帶建議。兩者都交給指揮官、無法復原。
      case 'process':
      case 'handle':
        if (!card.sourceId) return
        return settle(card, async () => {
          await processSource(card.sourceId!, { followSuggestion: action === 'process' && Boolean(card.hasSuggestion) })
          return undefined
        }, t('toast.processed', { title, name: commanderName }))
      case 'retry':
        if (!card.sourceId) return
        try {
          const judgement = await retryCapture(card.sourceId)
          toast(judgement?.status === 'capture_failed' ? t('toast.retryFailed', { title }) : t('toast.retried', { title }))
        } catch (error) {
          fail(error)
        }
        return
      case 'delete':
        if (!card.sourceId) return
        return settle(card, async () => { await deleteFailedSource(card.sourceId!); return undefined }, t('toast.deleted', { title }))
      case 'reject':
        if (!card.sourceId) return
        return settle(card, () => rejectSource(card.sourceId!), t('toast.rejected', { title }))
      case 'selfProcess':
      case 'desk':
        openDesk(card)
        return
      // Fork（almanac ALMNC-54.14）：舊筆記批次卡。開始／繼續處理：標記還沒標的舊筆記，分批交給指揮官；卡片留在清單上顯示進度。
      case 'migrate':
      case 'resume': {
        toast(t('legacy.toast.started', { name: commanderName }))
        try {
          const summary = await startLegacy(currentUnmarkedLegacy())
          if (summary.reason === 'all_undecided') toast.error(t('legacy.toast.allUndecided', { name: commanderName }))
          else if (summary.reason === 'all_failed') toast.error(t('legacy.toast.allFailed'))
          else if (summary.reason === 'finished') toast(t('legacy.toast.finished', { count: summary.done, packs: summary.packs }))
        } catch (error) {
          fail(error)
        }
        return
      }
      case 'pause':
        await pauseLegacy()
        toast(t('legacy.toast.pausing'))
        return
      case 'packDone':
        // Fork（almanac ALMNC-88）：專家回顧產生的親手整理卡。
        if (card.reviewPackId) return settle(card, () => resolveReviewPack(card.reviewPackId!), t('reviewPack.toast.done', { title }))
        if (!card.packId) return
        return settle(card, () => resolveLegacyPack(card.packId!), t('legacy.toast.packDone', { title }))
      case 'pick':
        // Fork（almanac ALMNC-69.7）：超過上限卡：選的是要拿掉的領域。
        if (card.kind === 'domainLimit') {
          const domain = payload?.note
          if (!card.notePath || !domain) return
          return settle(card, () => removeDomainChoice(card.notePath!, domain), t('toast.domainRemoved', { title, domain }))
        }
        if (card.conversationId !== undefined) await openConversation(card.conversationId)
        return
      case 'answer':
        if (card.conversationId !== undefined) await openConversation(card.conversationId)
        return
    }
  }, [commanderName, decideT, fail, openDesk, settle, settleBatch, t])

  return { run, putAside, undo, openDesk }
}
