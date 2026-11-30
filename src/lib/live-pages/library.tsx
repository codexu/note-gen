import { createContext, useContext } from 'react'
import { createLibrary, defineAction, defineComponent, useIsStreaming, useTriggerAction } from '@openuidev/react-lang'
import { z } from 'zod/v4'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'

const title = z.string().min(1).max(160)

export const selectionParams = z.object({
  card: z.string(),
  choice: z.number().int().min(0).max(2),
})
const selectOption = defineAction({
  name: 'SelectOption',
  description: 'Internal action automatically emitted by QuestionCard buttons.',
  params: selectionParams,
})
export const SelectionContext = createContext<ReadonlyMap<string, number>>(new Map())

const NumberCard = defineComponent({
  name: 'NumberCard',
  description: 'A labelled number, optionally from a Query.',
  props: z.object({ title, value: z.number() }),
  component: ({ props }) => (
    <Card className="bg-surface text-ink">
      <CardHeader className="font-medium text-muted-ink">{props.title}</CardHeader>
      <CardContent className="text-3xl font-semibold tabular-nums">{props.value}</CardContent>
    </Card>
  ),
})

const TodoList = defineComponent({
  name: 'TodoList',
  description: 'A read-only list of unfinished task titles.',
  props: z.object({ title, items: z.array(z.string()).max(100) }),
  component: ({ props }) => (
    <Card className="bg-surface text-ink">
      <CardHeader className="font-medium">{props.title}</CardHeader>
      <CardContent>
        <ul className="list-disc space-y-1 pl-5 wrap-break-word">
          {props.items?.map((item, index) => <li key={index}>{item}</li>)}
        </ul>
      </CardContent>
    </Card>
  ),
})

const QuestionCard = defineComponent({
  name: 'QuestionCard',
  description: 'A question with exactly three choices. Selection is local to the open page.',
  props: z.object({ title, choices: z.array(title).length(3) }),
  component: function RenderQuestionCard({ props, statementId }) {
    const card = statementId ?? ''
    const selected = useContext(SelectionContext).get(card)
    const trigger = useTriggerAction()
    const streaming = useIsStreaming()
    return (
      <Card className="bg-surface text-ink">
        <CardHeader className="font-medium">{props.title}</CardHeader>
        <CardContent>
          <div role="group" aria-label={props.title} className="flex flex-wrap gap-2">
            {props.choices?.map((label, choice) => (
              <Button key={choice} type="button" disabled={streaming} size="sm"
                variant={selected === choice ? 'default' : 'outline'} aria-pressed={selected === choice}
                onClick={() => void trigger('', undefined, {
                  steps: [{ type: 'custom_action', name: selectOption.name, params: { card, choice } }],
                })}>
                {label}
              </Button>
            ))}
          </div>
        </CardContent>
      </Card>
    )
  },
})

const Page = defineComponent({
  name: 'Page',
  description: 'Root layout for a list of cards.',
  props: z.object({ cards: z.array(z.union([NumberCard.ref, TodoList.ref, QuestionCard.ref])).max(16) }),
  component: ({ props, renderNode }) => <div className="grid gap-3">{renderNode(props.cards)}</div>,
})

export const livePageLibrary = createLibrary({
  root: Page.name,
  components: [Page, NumberCard, TodoList, QuestionCard],
  actions: [selectOption],
})
