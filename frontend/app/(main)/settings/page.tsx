'use client';

import { useTranslations } from 'next-intl';
import { Eye } from '@/components/icons';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { SETTINGS_PAGES, SETTINGS_SECTIONS } from '@/components/settings-pages';
import { SettingsRow, SettingsSection } from '@/components/settings-section';
import { useBackup } from '@/components/sqlite-backup-provider';
import { ListLinkRow } from '@/components/ui/list-card';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Switch } from '@/components/ui/switch';
import { usePrivacy } from '@/lib/use-privacy';

export default function SettingsPage() {
  const t = useTranslations('settings');
  const tNav = useTranslations('nav');
  const { privacy, setPrivacy } = usePrivacy();
  const { metadata } = useBackup();
  return (
    <MobilePage header={<ScreenHeader title={t('title')} />}>
      <PageBody>
        {SETTINGS_SECTIONS.map((section) => (
          <SettingsSection key={section} title={section === 'about' ? undefined : t(`sections.${section}`)}>
            {section === 'general' && (
              <SettingsRow icon={Eye} label={t('hideAmounts')}>
                <Switch checked={privacy} onCheckedChange={setPrivacy} aria-label={t('hideAmounts')} />
              </SettingsRow>
            )}
            {SETTINGS_PAGES.filter((page) => page.section === section).map((page) => (
              <ListLinkRow
                key={page.id}
                href={page.href}
                icon={page.icon}
                title={tNav(page.id)}
                figure={page.id === 'about' && metadata ? `v${metadata.appVersion}` : undefined}
              />
            ))}
          </SettingsSection>
        ))}
      </PageBody>
    </MobilePage>
  );
}
