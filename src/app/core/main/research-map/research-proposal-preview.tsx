'use client'

// Fork（almanac ALMNC-96.8／P08）：研究提案的完整預覽：誰提的、研究員與模型、影響哪些筆記、完整差異、引用來源。
// 只吃收集卡上的審核內容，不讀研究庫。指揮官寫的、網頁抓的文字一律當純文字顯示，網址不做成連結。
import { useTranslations } from 'next-intl'
import type { ResearchProposalReview } from '@/lib/research-map/types'
import { NOTICE, TEXT } from './research-ui'

const HEADING = 'text-ui-compact font-semibold leading-5 text-ink'
const PLAIN = 'whitespace-pre-wrap [overflow-wrap:anywhere]'

/** 引文比對只說「這段字在哪裡找得到」；這兩級連這個都沒有。 */
const UNCHECKED = new Set<ResearchProposalReview['sources'][number]['check']>(['metadata_only', 'unverified'])

function DiffLines({ lines, added, label }: { lines: string[], added: (index: number) => boolean, label: string }) {
  return (
    <pre
      role="region" aria-label={label} tabIndex={0}
      className="max-h-96 overflow-auto rounded-(--r-kbd) border border-line-soft bg-bg px-3 py-2 font-mono text-ui-compact leading-6 whitespace-pre-wrap [overflow-wrap:anywhere] outline-none focus-visible:ring-2 focus-visible:ring-ink"
    >
      {lines.map((line, index) => !added(index)
        ? <div key={index} className="text-muted-ink">{`  ${line}`}</div>
        : <div key={index}><ins className="rounded-(--r-kbd) bg-ink/9 px-0.5 text-ink no-underline">{`+ ${line}`}</ins></div>)}
    </pre>
  )
}

/** 完整前後內容逐行列出：原本的行照列，接上去的行標加號。筆記提案只會新增或在最後補充，所以沒有刪除的行。 */
function FullDiff({ before, after, label }: { before: string | null, after: string, label: string }) {
  const lines = after.replace(/\n$/, '').split('\n')
  const kept = before === null ? 0 : before.trimEnd().split('\n').length
  return <DiffLines label={label} lines={lines} added={index => index >= kept} />
}

/** 收錄只在 MOC 中間插行：去掉前後相同的行，剩下的是新增的。 */
function InsertionDiff({ before, after, label }: { before: string, after: string, label: string }) {
  const old = before.replace(/\n$/, '').split('\n')
  const lines = after.replace(/\n$/, '').split('\n')
  let head = 0
  while (head < old.length && old[head] === lines[head]) head++
  let tail = 0
  while (tail < old.length - head && old[old.length - 1 - tail] === lines[lines.length - 1 - tail]) tail++
  return <DiffLines label={label} lines={lines} added={index => index >= head && index < lines.length - tail} />
}

export function ResearchProposalPreview({ review }: { review: ResearchProposalReview }) {
  const t = useTranslations('researchMap.proposal.preview')
  const check = useTranslations('researchMap.result.check')
  const acceptLater = useTranslations('researchMap.proposal')('acceptLater')
  const { chapter } = review
  const membership = review.action === 'moc.entry.add'
  return (
    <section aria-label={t('title')} className="flex flex-col gap-2">
      <div className="flex flex-col">
        <p className={`${TEXT} ${PLAIN}`}>{t('proposer', { name: review.commander.name })}</p>
        {review.researcher && <p className={`${NOTICE} ${PLAIN}`}>{t('researcher', { name: review.researcher.name })}</p>}
        <p className={`${NOTICE} ${PLAIN}`}>{t('question', { name: review.question })}</p>
        {review.answerModel && <p className={NOTICE}>{t('model', { ...review.answerModel })}</p>}
        {review.searchProvider && <p className={NOTICE}>{t('search', { provider: review.searchProvider })}</p>}
        {review.sufficiency === 'insufficient' && <p className={TEXT}>{t('insufficient')}</p>}
      </div>
      <div className="flex flex-col gap-1">
        <h4 className={HEADING}>{t('affected')}</h4>
        <ul aria-label={t('affected')} className="flex list-disc flex-col pl-4">
          <li className={`${TEXT} ${PLAIN}`}>
            {membership
              ? t('membership', { path: review.notePath ?? review.title, moc: review.mocPath ?? '', chapter: chapter?.chapterTitle ?? '', relation: chapter?.relation ?? '' })
              : review.action === 'note.create' ? t('create', { title: review.title }) : t('supplement', { path: review.notePath ?? review.title })}
          </li>
          {chapter && !membership && (
            <li className={`${TEXT} ${PLAIN}`}>
              {t('chapter', { moc: chapter.mocTitle, chapter: chapter.chapterTitle, relation: chapter.relation })}
            </li>
          )}
        </ul>
      </div>
      <div className="flex flex-col gap-1">
        <h4 className={HEADING}>{t('diff')}</h4>
        {membership
          ? <InsertionDiff before={review.before ?? ''} after={review.after} label={t('diff')} />
          : <FullDiff before={review.before} after={review.after} label={t('diff')} />}
      </div>
      <div className="flex flex-col gap-1">
        <h4 className={HEADING}>{t('sources')}</h4>
        {review.sources.length === 0 ? <p className={NOTICE}>{t('noSources')}</p> : (
          <ul aria-label={t('sources')} className="flex flex-col gap-1">
            {review.sources.map(source => (
              <li key={source.evidenceId} className="flex flex-col">
                <span className={`${TEXT} ${PLAIN}`}>{source.title}</span>
                <span className={NOTICE}>{check(source.check)}</span>
                {source.url && <span className={`${NOTICE} [overflow-wrap:anywhere]`}>{source.url}</span>}
              </li>
            ))}
          </ul>
        )}
        {review.sources.some(source => UNCHECKED.has(source.check)) && <p className={TEXT}>{t('unchecked')}</p>}
      </div>
      <p className={NOTICE}>{membership ? t('membershipNote') : acceptLater}</p>
    </section>
  )
}
