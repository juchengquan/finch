'use client';

import { useTranslations } from 'next-intl';
import { OptionSelect } from '@/components/ui/option-select';
import { Globe, Paintbrush } from '@/components/icons';
import { SUPPORTED_LOCALES, useAppLocale, type Locale } from '@/components/i18n-provider';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { SettingsRow, SettingsSection } from '@/components/settings-section';
import { ThemeToggle } from '@/components/theme-toggle';
import { ScreenHeader } from '@/components/ui/screen-header';

export default function AppearancePage() {
  const { locale, setLocale } = useAppLocale();
  const t = useTranslations('settings.appearance');
  const tNav = useTranslations('nav');
  const languages = SUPPORTED_LOCALES.map((l) => ({ id: l, name: t(l === 'en' ? 'english' : 'chinese') }));
  return (
    <MobilePage header={<ScreenHeader title={tNav('appearance')} back backHref="/settings" trailing={<></>} />}>
      <PageBody>
        <SettingsSection>
          <SettingsRow icon={Paintbrush} label={t('theme')}>
            <ThemeToggle />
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
