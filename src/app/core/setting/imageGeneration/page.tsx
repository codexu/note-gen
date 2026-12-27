'use client'

import { useId, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import {
  Bot, ChevronDown, CloudUpload, Copy, FileImage, FileText, FolderOpen, History,
  ImagePlus, Images, NotebookPen, Pencil, ShieldCheck, SlidersHorizontal, SquareMousePointer,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import {
  Item, ItemActions, ItemContent, ItemDescription, ItemFooter, ItemGroup, ItemMedia, ItemTitle,
} from '@/components/ui/item'
import { useImageGeneration } from '@/hooks/use-image-generation'
import { useIsMobileApp } from '@/hooks/use-mobile'
import type { ImageModel } from '@/lib/ai/image-generation'
import { ratios, validAssetDirectory } from '@/lib/ai/image-preferences'
import useSettingStore from '@/stores/setting'
import { useSettingsDialogStore } from '@/stores/settings-dialog'
import { ImageChoice, ImageOptions } from '../components/image-options'
import { ModelSelect } from '../components/model-select'
import { SettingSection, SettingType } from '../components/setting-base'
import { ImageHistory } from '../components/image-history'

// Keep provider groups and legacy single-model entries in the shared picker.
function modelConfigs(items: ImageModel[]) {
  const ids = new Set(items.map(item => item.id))
  return Array.from(new Set(items.map(item => item.provider)), provider => ({
    ...provider,
    models: provider.models?.filter(item => ids.has(provider.key + '-' + item.id)),
  }))
}

function SettingRow({ icon, title, description, inline, children, footer }: {
  icon: ReactNode
  title: string
  description?: string
  inline?: boolean
  children: ReactNode
  footer?: ReactNode
}) {
  return (
    <Item variant="outline">
      <ItemMedia variant="icon">{icon}</ItemMedia>
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        {description && <ItemDescription>{description}</ItemDescription>}
      </ItemContent>
      <ItemActions className={inline ? 'mobile-setting-inline-action' : 'min-w-0 max-w-full basis-full sm:ml-auto sm:basis-auto'}>
        {children}
      </ItemActions>
      {footer && <ItemFooter className="@container min-w-0 flex-col items-stretch border-t pt-3">{footer}</ItemFooter>}
    </Item>
  )
}

export default function ImageGenerationPage() {
  const t = useTranslations('settings.imageGeneration')
  const models = useTranslations('settings.defaultModels')
  const mobile = useIsMobileApp()
  const router = useRouter()
  const { generationModels, preferences, model, editModels, size } = useImageGeneration()
  const modelId = useSettingStore(state => state.imageGenerationModel)
  const setModel = useSettingStore(state => state.setImageGenerationModel)
  const setSize = useSettingStore(state => state.setImageGenerationSize)
  const onChange = useSettingStore(state => state.setImagePreferences)
  const [expanded, setExpanded] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  const optionsId = useId()
  const historyId = useId()
  const props = { options: preferences, onChange }
  const ratio = model?.capabilities.sizes.includes(size) && size !== 'auto' ? ratios[size] : t('auto')
  const summary = t('summary', { ratio, count: Number(preferences.count), style: t('values.' + preferences.style) })
  const showEdit = preferences.editModel || editModels.some(item => item.id !== model?.id)

  function toggle(field: 'agent' | 'confirm' | 'useNote' | 'keepOriginal' | 'upload' | 'history') {
    return <Switch aria-label={t(field)} checked={preferences[field]} onCheckedChange={checked => onChange({ [field]: checked })} />
  }

  function openServices() {
    if (mobile) router.push('/mobile/setting/pages/ai')
    else useSettingsDialogStore.getState().openSettings('ai')
  }

  return (
    <SettingType id="imageGeneration" icon={<ImagePlus />} title={t('title')} desc={mobile ? undefined : t('desc')}>
      <SettingSection title={models('title')}>
        <ItemGroup>
          <SettingRow icon={<Images />} title={t('model')} description={generationModels.length ? t('modelDesc') : t('empty')}>
            {generationModels.length ? (
              <ModelSelect modelKey="imageGeneration" configs={modelConfigs(generationModels)}
                value={modelId} onValueChange={setModel} persistSelection={false}
                emptyLabel={model?.model ?? t('choose')} />
            ) : <Button variant="outline" size="sm" onClick={openServices}>{t('manage')}</Button>}
          </SettingRow>
          {showEdit && (
            <SettingRow icon={<Pencil />} title={t('editModel')} description={t('editDesc')}>
              <ModelSelect modelKey="imageGeneration" configs={modelConfigs(editModels)}
                value={preferences.editModel} persistSelection={false}
                emptyLabel={model?.capabilities.edit ? t('follow') : t('choose')}
                clearTooltip={model?.capabilities.edit ? t('follow') : undefined}
                onValueChange={editModel => onChange({ editModel })} />
            </SettingRow>
          )}
        </ItemGroup>
      </SettingSection>

      <SettingSection title={t('generation')}>
        <ItemGroup>
          <SettingRow icon={<SlidersHorizontal />} title={t('defaults')} description={summary} inline
            footer={expanded && <div id={optionsId}><ImageOptions {...props} model={model} size={size} onSize={setSize} /></div>}>
            <Button variant="outline" size="sm" aria-expanded={expanded} aria-controls={expanded ? optionsId : undefined}
              onClick={() => setExpanded(!expanded)}>
              {t(expanded ? 'collapse' : 'adjust')}<ChevronDown className={expanded ? 'rotate-180' : ''} />
            </Button>
          </SettingRow>
          <SettingRow icon={<Copy />} title={t('keepOriginal')} description={t('keepOriginalDesc')} inline>
            {toggle('keepOriginal')}
          </SettingRow>
        </ItemGroup>
      </SettingSection>

      <SettingSection title={t('behavior')}>
        <ItemGroup>
          <SettingRow icon={<Bot />} title={t('agent')} inline>{toggle('agent')}</SettingRow>
          {preferences.agent && <>
            <SettingRow icon={<ShieldCheck />} title={t('confirm')} description={t('confirmDesc')} inline>
              {toggle('confirm')}
            </SettingRow>
            <SettingRow icon={<FileText />} title={t('useNote')} inline>{toggle('useNote')}</SettingRow>
            <SettingRow icon={<SquareMousePointer />} title={t('canvas')}>
              <ImageChoice {...props} field="canvas" inline />
            </SettingRow>
            <SettingRow icon={<NotebookPen />} title={t('note')}>
              <ImageChoice {...props} field="note" inline />
            </SettingRow>
          </>}
        </ItemGroup>
      </SettingSection>

      <SettingSection title={t('files')}>
        <ItemGroup>
          <SettingRow icon={<FolderOpen />} title={t('storage')} footer={preferences.storage === 'custom' && <>
            <Input aria-label={t('directory')} placeholder={t('directory')} value={preferences.directory}
              aria-invalid={!validAssetDirectory(preferences.directory.trim())}
              onChange={event => onChange({ directory: event.target.value })} />
            {!validAssetDirectory(preferences.directory.trim()) && <p role="alert" className="text-xs text-destructive">{t('invalidFolder')}</p>}
          </>}>
            <ImageChoice {...props} field="storage" inline />
          </SettingRow>
          <SettingRow icon={<FileImage />} title={t('naming')}>
            <ImageChoice {...props} field="naming" inline />
          </SettingRow>
          <SettingRow icon={<CloudUpload />} title={t('upload')} description={t('uploadHint')} inline>
            {toggle('upload')}
          </SettingRow>
          <SettingRow icon={<History />} title={t('history')} description={t('historyDesc')} inline
            footer={showHistory && <div id={historyId}><ImageHistory /></div>}>
            <Button variant="ghost" size="sm" aria-expanded={showHistory} aria-controls={showHistory ? historyId : undefined}
              onClick={() => setShowHistory(!showHistory)}>{t(showHistory ? 'collapse' : 'view')}</Button>
            {toggle('history')}
          </SettingRow>
        </ItemGroup>
      </SettingSection>
    </SettingType>
  )
}
