'use client';

import { useTranslations } from 'next-intl';
import { useTheme } from 'next-themes';
import { OptionSelect } from '@/components/ui/option-select';
import { Globe, Paintbrush } from '@/components/icons';
import { SUPPORTED_LOCALES, useAppLocale, type Locale } from '@/components/i18n-provider';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { SettingsRow, SettingsSection } from '@/components/settings-section';
import { ScreenHeader } from '@/components/ui/screen-header';
import { useOnClient } from '@/components/use-hydrated';

const THEMES = ['light', 'dark', 'system'] as const;

export default function AppearancePage() {
  const { locale, setLocale } = useAppLocale();
  const { theme, setTheme } = useTheme();
  // The choice is kept in the browser, so the server can't draw it. It isn't the ledger's:
  // it doesn't wait for one (use-hydrated.ts).
  const inBrowser = useOnClient();
  const t = useTranslations('settings.appearance');
  const tNav = useTranslations('nav');
  const languages = SUPPORTED_LOCALES.map((l) => ({ id: l, name: t(l === 'en' ? 'english' : 'chinese') }));
  return (
    <MobilePage header={<ScreenHeader title={tNav('appearance')} back backHref="/settings" trailing={<></>} />}>
      <PageBody>
        <SettingsSection>
          <SettingsRow icon={Paintbrush} label={t('theme')}>
            <OptionSelect
              aria-label={t('theme')}
              size="sm"
              className="w-36 sm:w-44"
              value={(inBrowser && THEMES.find((id) => id === theme)) || ''}
              onChange={setTheme}
              options={THEMES.map((id) => ({ id, label: t(`themes.${id}`) }))}
            />
          </SettingsRow>
          <SettingsRow icon={Globe} label={t('language')}>
            <OptionSelect
              aria-label={t('language')}
              size="sm"
              className="w-36 sm:w-44"
              value={locale}
              onChange={(v) => setLocale(v as Locale)}
              options={languages.map((l) => ({ id: l.id, label: l.name }))}
            />
          </SettingsRow>
        </SettingsSection>
      </PageBody>
    </MobilePage>
  );
}
