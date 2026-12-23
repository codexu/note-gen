'use client'

import { ChevronDown, ChevronUp, ListTree } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { type RefObject, useEffect, useState, useLayoutEffect } from 'react'
import { MobileActionDrawer } from '@/app/mobile/components/mobile-action-drawer'
import { revealMobileInput } from '@/components/mobile-input'
import { MOBILE_VIEWPORT_CHANGE } from '@/components/mobile-viewport'
import { Button } from '@/components/ui/button'

type Pane = { pane: RefObject<HTMLDivElement | null> }

export function SettingSections({ pane }: Pane) {
  const t = useTranslations('settings.mobile')
  const [headings, setHeadings] = useState<HTMLElement[]>([])
  useEffect(() => {
    const root = pane.current
    if (!root) return
    let frame = 0
    function update() {
      frame = 0
      if (!root) return
      const next = Array.from(root.querySelectorAll<HTMLElement>('[data-setting-section-header] h3, section > h2, section > header > h2, [data-slot="card-title"][role="heading"]'))
        .filter(item => item.offsetHeight && item.textContent?.trim())
      setHeadings(previous => previous.length === next.length && previous.every((el, i) => el === next[i])
        ? previous : next)
    }
    const observer = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(update)
    })
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] })
    update()
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [pane])

  if (headings.length < 2) return null
  return (
    <MobileActionDrawer
      title={t('sections')}
      trigger={<Button variant="ghost" size="icon" aria-label={t('sections')}><ListTree /></Button>}
      items={headings.map((heading, index) => ({
        key: String(index),
        label: heading.textContent ?? '',
        onSelect: () => {
          const root = pane.current
          if (!root?.contains(heading)) return
          const top = root.scrollTop + heading.getBoundingClientRect().top - root.getBoundingClientRect().top - 16
          root.scrollTo({ top, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
        },
      }))}
    />
  )
}

type Field = HTMLInputElement | HTMLTextAreaElement
const selector = 'textarea, input:not([type]), input:is([type=text],[type=number],[type=url],[type=email],[type=tel],[type=password])'

function adjacentFields(root: HTMLElement, active: Field) {
  const scope = active.form ?? active.closest('[role="tabpanel"],[data-mobile-setting-section]') ?? root
  const fields = Array.from(scope.querySelectorAll<Field>(selector)).filter(field =>
    !field.matches(':disabled, [readonly], [tabindex="-1"], [role="searchbox"], [role="combobox"]') && !field.closest('[inert]') && field.getClientRects().length)
  const index = fields.indexOf(active)
  return index < 0 ? [] : [fields[index - 1], fields[index + 1]]
}

// Stay inside the active form. Dialogs and search boxes own their own keyboard handling.
export function SettingInputBar({ pane }: Pane) {
  const t = useTranslations('settings.mobile')
  const [field, setField] = useState<Field | null>(null)
  const [available, setAvailable] = useState([false, false])
  useEffect(() => {
    function update() {
      const active = document.activeElement
      const visible = document.documentElement.classList.contains('mobile-keyboard-open')
      const target = visible && (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)
        && pane.current?.contains(active) && active.matches(selector) && !active.readOnly
        && !active.closest('[role="searchbox"], [role="combobox"], [role="dialog"]') ? active : null
      setField(target)
      if (target && pane.current) {
        const [previous, next] = adjacentFields(pane.current, target)
        setAvailable(old => old[0] === !!previous && old[1] === !!next ? old : [!!previous, !!next])
      }
    }
    update()
    window.addEventListener(MOBILE_VIEWPORT_CHANGE, update)
    document.addEventListener('focusin', update)
    document.addEventListener('focusout', update)
    return () => {
      window.removeEventListener(MOBILE_VIEWPORT_CHANGE, update)
      document.removeEventListener('focusin', update)
      document.removeEventListener('focusout', update)
    }
  }, [pane])
  useLayoutEffect(() => {
    if (!field || !pane.current || field !== document.activeElement) return
    // The accessory takes space after the viewport service has measured the keyboard.
    const bounds = pane.current.getBoundingClientRect()
    revealMobileInput(field, bounds.top, bounds.bottom)
  }, [field, pane])
  if (!field) return null

  function move(direction: number) {
    if (!pane.current || !field) return
    adjacentFields(pane.current, field)[direction]?.focus({ preventScroll: true })
  }

  return (
    <div role="toolbar" aria-label={t('fields')} className="mobile-setting-input-bar flex shrink-0 items-center border-t bg-background px-2"
      onPointerDown={event => event.preventDefault()}>
      <Button variant="ghost" size="icon" disabled={!available[0]} aria-label={t('previous')} onClick={() => move(0)}><ChevronUp /></Button>
      <Button variant="ghost" size="icon" disabled={!available[1]} aria-label={t('next')} onClick={() => move(1)}><ChevronDown /></Button>
      <Button variant="ghost" className="ml-auto text-primary" onClick={() => field.blur()}>{t('done')}</Button>
    </div>
  )
}
