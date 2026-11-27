// ALMNC-96.9（P09）：工作台上的收錄卡，以及接受／復原沒成功時畫面怎麼說。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderV3, screen, waitFor, within } from '@/test/render-v3'
import { projectDecisions, type DecideItem } from '@/lib/decide/project'
import { commanderPublication, membershipStep, researchCollectItem } from '@/lib/research-map/proposal.test-data'
import { ResearchEditorBusy, ResearchPublishRefused, ResearchTargetReadonly, ResearchUndoRefused, ResearchUndoUnavailable } from '@/lib/research-map/publication-errors'
import { ResearchError } from '@/lib/research-map/errors'
import { actionForKey, buildReviewCards, type WorkbenchCard } from '@/lib/workbench/cards'
import useWorkbenchStore from '@/stores/workbench'
import { ReviewCard } from './review-card'
import { useCardActions, useUndo } from './use-card-actions'
import { useDecideActions } from './decide-parts'

const fake = vi.hoisted(() => ({
  toast: vi.fn(), toastError: vi.fn(), accept: vi.fn(), open: vi.fn(), discuss: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: Object.assign(fake.toast, { error: fake.toastError, success: fake.toast }) }))
vi.mock('@/lib/workbench/actions', async original => ({ ...await original<typeof import('@/lib/workbench/actions')>(), acceptCard: fake.accept }))
vi.mock('@/lib/research-map/open-workbench', () => ({ openResearchInWorkbench: fake.open }))
vi.mock('@/lib/proposals/actions', () => ({ discussProposal: fake.discuss }))

const scope = { vaultIdentity: 'vault' }
const publication = commanderPublication(scope, 'pub', 'run', { steps: [membershipStep('pub')] })
const items = [researchCollectItem(publication, 'm1', Date.now())]
const decide = (): DecideItem => projectDecisions({ items, tasks: [], journal: null, currentResearchScope: scope, reconciliationReady: true })[0]
const card = (): WorkbenchCard => buildReviewCards({ proposals: [decide()], now: Date.now() })[0]

beforeEach(() => {
  for (const mock of Object.values(fake)) mock.mockReset()
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState())
})

describe('工作台的收錄卡', () => {
  it('membership_card_offers_only_accept_or_drop', () => {
    const membership = card()
    expect(membership.actions).toEqual(['accept', 'drop'])
    expect(actionForKey(membership, 'D')).toBeUndefined()
    renderV3(
      <ReviewCard card={membership} now={Date.now()} current expanded leaving={false} onDesk={false} commanderName="Mia"
        onToggle={() => {}} onAction={() => {}} onPutAside={() => {}} />,
    )
    expect(screen.getByRole('button', { name: /^接受/ })).toBeEnabled()
    expect(screen.getByRole('button', { name: /^放棄/ })).toBeEnabled()
    expect(screen.queryByRole('button', { name: /^再次討論/ })).not.toBeInTheDocument()
  })

  it('membership_preview_shows_the_moc_and_marks_only_the_inserted_line', () => {
    renderV3(
      <ReviewCard card={card()} now={Date.now()} current expanded leaving={false} onDesk={false} commanderName="Mia"
        onToggle={() => {}} onAction={() => {}} onPutAside={() => {}} />,
    )
    const preview = screen.getByRole('region', { name: '研究提案預覽' })
    const affected = within(preview).getByRole('list', { name: '影響筆記' })
    expect(affected).toHaveTextContent('把「10 Inbox/步行與心血管風險.md」收錄到「健康.md」的章節「運動」：研究整理')
    expect(affected).not.toHaveTextContent('後面補充')
    expect(affected).not.toHaveTextContent('接受後另外提出收錄')
    const diff = within(preview).getByRole('region', { name: '完整差異' })
    const added = within(diff).getAllByRole('insertion')
    expect(added.map(node => node.textContent)).toEqual(['+ - [[10 Inbox/步行與心血管風險]] ── 研究整理'])
    expect(diff).toHaveTextContent('先留著。')
    expect(preview).toHaveTextContent('收錄只能接受或放棄。放棄後筆記保留，不會收進這個領域。')
    expect(preview).not.toHaveTextContent('要改內容請用「再次討論」')
  })
})

function Probe({ target }: { target: WorkbenchCard }) {
  const { run } = useCardActions({ visible: [target], commanderName: 'Mia' })
  const undo = useUndo()
  return <div>
    <button onClick={() => void run(target, 'accept')}>執行接受</button>
    <button onClick={() => void undo()}>執行復原</button>
  </div>
}

describe('研究卡沒成功時的說明', () => {
  it.each([
    [new ResearchEditorBusy(), '請先保存並關閉目標筆記的分頁或獨立編輯視窗，再按一次。'],
    [new ResearchTargetReadonly(), '目標筆記設成唯讀，沒有寫入。'],
    [new ResearchPublishRefused('conflict'), '目標在提案後改過，沒有寫入。可以放棄這張卡。'],
    [new ResearchPublishRefused('interrupted'), '上次寫入中斷，沒有確認寫進去。請再按一次接受，或放棄。'],
    [new ResearchError('STALE_REVISION'), '這張卡的狀態已經改變，沒有寫入。'],
    [new ResearchError('WORKSPACE_FROZEN'), '這份研究的工作稿是唯讀的（匯入未驗證或版本衝突），不能接受。'],
  ])('接受失敗：%s', async (error, message) => {
    fake.accept.mockRejectedValueOnce(error)
    const { user } = renderV3(<Probe target={card()} />)
    await user.click(screen.getByRole('button', { name: '執行接受' }))
    await waitFor(() => expect(fake.toastError).toHaveBeenCalledWith(message))
    expect(useWorkbenchStore.getState().history).toHaveLength(0)
  })

  it.each([
    ['conflict', '之後又改過，沒有復原。'],
    ['expired', '超過可以復原的期限，沒有復原。'],
    ['dependent', '請先復原這則筆記的收錄，再復原筆記。'],
    ['not-found', '找不到可以復原的寫入紀錄。'],
  ] as const)('復原沒成功（%s）不能說已復原', async (status, message) => {
    useWorkbenchStore.getState().pushUndo({ message: 'x', undo: async () => { throw new ResearchUndoRefused(status) } })
    const { user } = renderV3(<Probe target={card()} />)
    await user.click(screen.getByRole('button', { name: '執行復原' }))
    await waitFor(() => expect(fake.toastError).toHaveBeenCalledWith(message))
    expect(fake.toast).not.toHaveBeenCalled()
  })

  it('unavailable_research_undo_is_explained_in_workbench_toast', async () => {
    useWorkbenchStore.getState().pushUndo({ message: 'x', undo: async () => { throw new ResearchUndoUnavailable() } })
    const { user } = renderV3(<Probe target={card()} />)
    await user.click(screen.getByRole('button', { name: '執行復原' }))
    await waitFor(() => expect(fake.toastError).toHaveBeenCalledWith('這筆變更來自研究發表，請開啟研究功能並等待載入完成後再復原。'))
    expect(fake.toastError).toHaveBeenCalledOnce()
    expect(fake.toast).not.toHaveBeenCalled()
  })

  it('復原回傳 false 時說無法復原，不說已復原', async () => {
    useWorkbenchStore.getState().pushUndo({ message: 'x', undo: async () => false })
    const { user } = renderV3(<Probe target={card()} />)
    await user.click(screen.getByRole('button', { name: '執行復原' }))
    await waitFor(() => expect(fake.toastError).toHaveBeenCalled())
    expect(fake.toast).not.toHaveBeenCalled()
  })
})

describe('非工作台的再次討論', () => {
  it('nonworkbench_discuss_only_opens_workbench', async () => {
    const item = decide()
    function Discuss() {
      const actions = useDecideActions()
      return <button onClick={() => void actions.discuss(item, '寫保守一點')}>討論研究</button>
    }
    const { user } = renderV3(<Discuss />)
    await user.click(screen.getByRole('button', { name: '討論研究' }))
    expect(fake.open).toHaveBeenCalledWith(item.key)
    expect(fake.discuss).not.toHaveBeenCalled()
  })
})
