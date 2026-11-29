import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DecideItem } from '@/lib/decide/project'
import { renderV3, screen } from '@/test/render-v3'
import useCollectStore from '@/stores/collect'
import useDailySettingsStore from '@/stores/daily-settings'
import { researchCollectItem, commanderPublication } from '@/lib/research-map/proposal.test-data'
import { NewNoteFields } from './new-note-fields'

const fake = vi.hoisted(() => ({ open: vi.fn(), accept: vi.fn(), reject: vi.fn() }))
vi.mock('@/lib/research-map/open-workbench', () => ({ openResearchInWorkbench: fake.open }))
vi.mock('@/lib/decide/actions', () => ({
  DraftNotApplied: class extends Error {}, acceptDecision: fake.accept, rejectDecision: fake.reject,
}))
import { useDecideActions } from './decide-parts'

const scope = { vaultIdentity: 'vault' }
const publication = commanderPublication(scope, 'pub', 'run')
const collectItem = researchCollectItem(publication, 's1')
const proposal = collectItem.proposals[0]
const item: DecideItem = {
  key: `collect:${collectItem.id}:${proposal.id}`, source: 'collect', kind: 'note', title: proposal.title,
  origin: '', summary: '', when: '', at: 1, status: 'wait', duplicates: [],
  ref: { source: 'collect', itemId: collectItem.id, proposalId: proposal.id },
  preview: { type: 'newNote', diff: { context: [], removed: [], added: [], hidden: 0 } },
  research: proposal.research, researchReview: proposal.researchReview,
}

function Probe() {
  const actions = useDecideActions()
  return <div>
    <button onClick={() => void actions.accept(item)}>接受研究</button>
    <button onClick={() => void actions.reject(item)}>放棄研究</button>
  </div>
}

beforeEach(() => {
  fake.open.mockClear(); fake.accept.mockClear(); fake.reject.mockClear()
  useDailySettingsStore.setState({ initSettings: async () => undefined })
  useCollectStore.setState({ items: [collectItem] })
})

describe('research outside the workbench', () => {
  it('today_screen_accept_opens_workbench_without_writing', async () => {
    const { user } = renderV3(<Probe />)
    await user.click(screen.getByRole('button', { name: '接受研究' }))
    expect(fake.open).toHaveBeenCalledWith(item.key)
    expect(fake.accept).not.toHaveBeenCalled()
  })

  it('nonworkbench_reject_only_opens_workbench', async () => {
    const { user } = renderV3(<Probe />)
    await user.click(screen.getByRole('button', { name: '放棄研究' }))
    expect(fake.open).toHaveBeenCalledWith(item.key)
    expect(fake.reject).not.toHaveBeenCalled()
  })

  it('research_new_note_fields_are_readonly_and_offer_discussion', () => {
    renderV3(<NewNoteFields itemId={collectItem.id} proposalId={proposal.id} />)
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.getByText(/要改內容請用「再次討論」/)).toBeVisible()
  })
})
