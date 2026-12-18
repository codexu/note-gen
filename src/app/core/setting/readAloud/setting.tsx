import { supportsNoteGenModels } from "@/app/model-config";
import { Item, ItemGroup, ItemMedia, ItemContent, ItemTitle, ItemDescription, ItemActions } from '@/components/ui/item';
import { useTranslations } from 'next-intl';
import { ModelSelect } from "../components/model-select";
import { Gauge, Volume2 } from "lucide-react";
import { Slider } from "@/components/ui/slider";
import { useTtsSettings } from "@/hooks/use-tts-settings";
import { ResponsiveSelect } from "@/components/responsive-select";
import type { SpeechMode } from '@/lib/speech/types';

export function Setting() {
  const consent = useTranslations('settings.ai.consent');
  const t = useTranslations('settings.readAloud');
  const { aiModelList, audioModel, speed, handleSpeedChange, textToSpeechMode, setTextToSpeechMode } = useTtsSettings();
  const modeOptions: Array<{ value: SpeechMode; label: string }> = [
    { value: 'auto', label: t('options.mode.auto') },
    { value: 'local', label: t('options.mode.local') },
    { value: 'model', label: t('options.mode.model') },
  ];

  return (
    <ItemGroup className="gap-4">
      <Item variant="outline">
        <ItemMedia variant="icon"><Volume2 className="size-4" /></ItemMedia>
        <ItemContent>
          <ItemTitle>{t('options.mode.title')}</ItemTitle>
          <ItemDescription>{t('options.mode.desc')}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <ResponsiveSelect
            title={t('options.mode.title')}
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
          <ItemTitle>{t('options.audioModel.title')}</ItemTitle>
          <ItemDescription>{supportsNoteGenModels() ? t('options.audioModel.desc') : consent('tts')}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <ModelSelect modelKey="tts" configs={aiModelList} value={audioModel} />
        </ItemActions>
      </Item>
      {audioModel && (
        <Item variant="outline">
          <ItemMedia variant="icon"><Gauge className="size-4" /></ItemMedia>
          <ItemContent>
            <ItemTitle>{t('options.speed.title')}</ItemTitle>
            <ItemDescription>{t('options.speed.desc')}</ItemDescription>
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
  )
}
