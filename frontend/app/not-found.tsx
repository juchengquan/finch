'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { buttonVariants } from '@/components/ui/button';

// App-level 404: an unknown URL used to fall through to Next's bare default
// page, outside the app's look and with no way back. A Link (not a button with
// window.location) keeps the configured base path.
export default function NotFound() {
  const t = useTranslations('common');
  return (
    <div className="flex min-h-[70dvh] flex-col items-center justify-center gap-3 px-5 text-center">
      <div className="font-sans text-2xl">{t('notFoundTitle')}</div>
      <p className="text-muted-foreground max-w-xs text-sm">{t('notFoundBody')}</p>
      <Link href="/accounts" className={buttonVariants({ variant: 'outline' })}>
        {t('backToAccounts')}
      </Link>
    </div>
  );
}
