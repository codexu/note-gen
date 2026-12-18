import { supportsNoteGenModels } from "@/app/model-config";
import { Item, ItemGroup, ItemMedia, ItemContent, ItemTitle, ItemDescription, ItemActions } from '@/components/ui/item';
import { useTranslations } from 'next-intl';
import { ModelSelect } from "../components/model-select";
import { Gauge, Volume2, Mic } from "lucide-react";
import { Slider } from "@/components/ui/slider";
import { normalizeDictationMode, resolveSttModel } from '@/lib/speech/preferences'
import useSettingStore from '@/stores/setting'
import { useTtsSettings } from "@/hooks/use-tts-settings";
import { ResponsiveSelect } from "@/components/responsive-select";
import type { SpeechMode } from '@/lib/speech/types';
import { SettingSection } from '../components/setting-base'

export function Setting() {
  const consent = useTranslations('settings.ai.consent');
  const t = useTranslations('settings.audio');
  const { aiModelList, audioModel, speed, handleSpeedChange, textToSpeechMode, setTextToSpeechMode } = useTtsSettings();
  const sttModel = useSettingStore(state => resolveSttModel(state)?.model.id ?? '')
  const dictationMode = useSettingStore(state => resolveSttModel(state)?.model.speech?.dictation ?? state.dictationMode)
  const setDictationMode = (value: string) => {
    const state = useSettingStore.getState()
    const selected = resolveSttModel(state)
    const mode = normalizeDictationMode(value)
    if (!selected?.config.models?.length) {
      void state.setDictationMode(mode)
      return
    }
    state.setAiModelList(state.aiModelList.map(config => config !== selected.config ? config : {
      ...config,
      models: config.models?.map(model => model !== selected.model ? model : {
        ...model, speech: { ...model.speech, dictation: mode },
      }),
    }))
  }
  const builtin = useSettingStore(state => resolveSttModel(state)?.config.key === 'note-gen-free')
  const modeOptions: Array<{ value: SpeechMode; label: string }> = [
    { value: 'auto', label: t('mode.auto') },
    { value: 'local', label: t('mode.local') },
    { value: 'model', label: t('mode.model') },
  ];

  return (
    <div className="flex flex-col gap-6">
      <SettingSection title={t('tts.title')} desc={t('tts.desc')}>
        <ItemGroup>
        <Item variant="outline">
          <ItemMedia variant="icon"><Volume2 className="size-4" /></ItemMedia>
          <ItemContent>
            <ItemTitle>{t('mode.title')}</ItemTitle>
            <ItemDescription>{t('tts.modeDesc')}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <ResponsiveSelect
              title={t('mode.title')}
              value={textToSpeechMode}
              onValueChange={value => setTextToSpeechMode(value as SpeechMode)}
              className="w-full sm:w-[180px]"
              options={modeOptions}
            />
          </ItemActions>
        </Item>

        <Item variant="outline">
          <ItemMedia variant="icon"><Volume2 className="size-4" /></ItemMedia>
          <ItemContent>
            <ItemTitle>{t('tts.model.title')}</ItemTitle>
            <ItemDescription>{supportsNoteGenModels() ? t('tts.model.desc') : consent('tts')}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <ModelSelect modelKey="tts" configs={aiModelList} value={audioModel} />
          </ItemActions>
        </Item>

        {audioModel && (
          <Item variant="outline">
            <ItemMedia variant="icon"><Gauge className="size-4" /></ItemMedia>
            <ItemContent>
              <ItemTitle>{t('tts.speed.title')}</ItemTitle>
              <ItemDescription>{t('tts.speed.desc')}</ItemDescription>
            </ItemContent>
            <ItemActions>
              <div className="flex items-center gap-4">
                <Slider
                  value={[speed]}
                  onValueChange={handleSpeedChange}
                  min={0.5}
                  max={2}
                  step={0.1}
                  className="w-full sm:w-[180px]"
                />
                <span className="text-zinc-500 w-10">{speed}x</span>
              </div>
            </ItemActions>
          </Item>
        )}
        </ItemGroup>
      </SettingSection>

      <SettingSection title={t('stt.title')} desc={t('stt.desc')}>
        <ItemGroup>
        <Item variant="outline">
          <ItemMedia variant="icon"><Mic className="size-4" /></ItemMedia>
          <ItemContent>
            <ItemTitle>{t('stt.model.title')}</ItemTitle>
            <ItemDescription>{supportsNoteGenModels() ? t('stt.model.desc') : consent('stt')}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <ModelSelect modelKey="stt" configs={aiModelList} value={sttModel} />
          </ItemActions>
        </Item>
        <Item variant="outline">
          <ItemMedia variant="icon"><Mic className="size-4" /></ItemMedia>
          <ItemContent>
            <ItemTitle>{t('stt.dictation.title')}</ItemTitle>
            <ItemDescription>{t('stt.dictation.desc')}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <ResponsiveSelect
              title={t('stt.dictation.title')}
              value={builtin && dictationMode === 'realtime' ? 'segmented' : dictationMode}
              onValueChange={setDictationMode}
              className="w-full sm:w-[180px]"
              options={[
                { value: 'auto', label: t('stt.dictation.auto') },
                ...(builtin ? [] : [{ value: 'realtime', label: t('stt.dictation.realtime') }]),
                { value: 'segmented', label: t('stt.dictation.segmented') },
                { value: 'file', label: t('stt.dictation.file') },
              ]}
            />
          </ItemActions>
        </Item>
        </ItemGroup>
      </SettingSection>
    </div>
  )
}
