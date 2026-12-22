'use client';

import { useTranslations } from 'next-intl';
import { Globe, Paintbrush } from '@/components/icons';
import { SUPPORTED_LOCALES, useAppLocale, type Locale } from '@/components/i18n-provider';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { SettingsRow, SettingsSection } from '@/components/settings-section';
import { ThemeToggle } from '@/components/theme-toggle';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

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
            <Select value={locale} onValueChange={(v) => setLocale(v as Locale)} items={Object.fromEntries(languages.map((l) => [l.id, l.name]))}>
              <SelectTrigger aria-label={t('language')} size="sm" className="w-36 sm:w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {languages.map((l) => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </SettingsRow>
        </SettingsSection>
      </PageBody>
    </MobilePage>
  );
}
