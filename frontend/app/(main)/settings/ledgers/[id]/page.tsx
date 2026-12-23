'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { EmptyState } from '@/components/empty-state';
import { CurrencySelect } from '@/components/form-pickers';
import { Check, Coins, Eye, Grid, Pencil, Swap, Trash } from '@/components/icons';
import { DeleteLedgerDialog, EditLedgerDialog } from '@/components/ledger-dialogs';
import { useLedger, type Ledger } from '@/components/ledger-provider';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { SettingsRow, SettingsSection } from '@/components/settings-section';
import { useHydrated } from '@/components/use-hydrated';
import { useItemGone } from '@/components/use-item-gone';
import { NoRateNote } from '@/components/no-rate-note';
import { useLedgerFigures } from '@/components/use-ledger-figures';
import { useMoney } from '@/components/use-money';
import { useOpenedFrom } from '@/components/use-return-to-row';
import { useTrackedCurrencies } from '@/components/use-tracked-currencies';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Amount } from '@/components/ui/amount';
import { Button, buttonVariants } from '@/components/ui/button';
import { ListLinkRow } from '@/components/ui/list-card';
import { ScreenHeader } from '@/components/ui/screen-header';
import { PageSkeleton } from '@/components/ui/skeleton';
import { useFinanceStore } from '@/lib/store';
import { cn } from '@/lib/utils';

const LIST_HREF = '/settings/ledgers';

export default function LedgerPage() {
  const { id } = useParams<{ id: string }>();
  const t = useTranslations('settings.ledgers');
  const { ledgers } = useLedger();
  const hydrated = useHydrated();
  const ledger = hydrated ? ledgers.find((l) => l.id === id) : undefined;
  const gone = useItemGone(id, ledger !== undefined, LIST_HREF);
  useOpenedFrom(`${LIST_HREF}/${id}`);

  if (gone) return null;
  return (
    <MobilePage header={<ScreenHeader title={ledger?.name ?? (hydrated ? t('notFound') : '')} back backHref={LIST_HREF} trailing={<></>} />}>
      {!hydrated ? <PageSkeleton rows={4} /> : (
        <PageBody>
          {ledger ? <LedgerSettings key={id} ledger={ledger} /> : (
            <EmptyState
              icon="search"
              title={t('notFound')}
              action={<Link href={LIST_HREF} className={buttonVariants({ variant: 'outline' })}>{t('backToLedgers')}</Link>}
            />
          )}
        </PageBody>
      )}
    </MobilePage>
  );
}

/** Everything about one ledger. It need not be the active one, and nothing here makes
 *  it that but the button that says so. */
function LedgerSettings({ ledger }: { ledger: Ledger }) {
  const { id, name, base } = ledger;
  const { ledgers, activeId, setActiveId, followLedger } = useLedger();
  const { netWorth, income, spent, currency } = useLedgerFigures()(ledger);
  const t = useTranslations('settings.ledgers');
  const tCommon = useTranslations('common');
  const categoryCount = useFinanceStore((s) => s.categories.filter((c) => c.ledgerId === id).length);
  // As the list and the switcher count them: a purchase paid from two accounts once.
  const txnCount = ledger.txns;
  const accountCount = useFinanceStore((s) => s.accounts.filter((a) => a.ledgerId === id && a.isActive !== false).length);
  const { activate } = useTrackedCurrencies();
  // The choice, also while it has no rate and the figures stay in the base.
  const displayCurrency = useFinanceStore((s) => s.displayCurrencyByLedger[id]) ?? base;
  const displayHasRate = useMoney().hasRate(base, displayCurrency);
  const setDisplayCurrency = useFinanceStore((s) => s.setDisplayCurrency);
  const changeLedgerBase = useFinanceStore((s) => s.changeLedgerBase);
  const updateLedger = useFinanceStore((s) => s.updateLedger);
  const setDefaultLedger = useFinanceStore((s) => s.setDefaultLedger);
  const deleteLedger = useFinanceStore((s) => s.deleteLedger);

  const [pendingBase, setPendingBase] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const isActive = id === activeId;
  const isOnly = ledgers.length <= 1;

  const confirmBase = async () => {
    if (!pendingBase) return;
    setPendingBase(null);
    // It needs a rate for the new base, and most currencies have none until one is
    // added. A refusal says so itself, and puts the old base back.
    const result = await changeLedgerBase(id, pendingBase);
    if (!result.ok) return;
    // As on iOS, a ledger's base is always one of the currencies that are on.
    activate(pendingBase);
    toast.success(t('baseCurrencyToast', { currency: pendingBase }), {
      description: t('baseCurrencyToastDescription', { count: txnCount }),
    });
  };

  const currencySelect = (label: string, value: string, onChange: (code: string) => void) => (
    <CurrencySelect label={label} size="sm" className="w-24" value={value} onChange={onChange} />
  );
  const figure = (value: number) => <Amount value={value} currency={currency} className="text-[15px]" />;

  return (
    <>
      <SettingsSection>
        <SettingsRow label={t('netWorth')}>{figure(netWorth)}</SettingsRow>
        <SettingsRow label={t('monthIncome')}>{figure(income)}</SettingsRow>
        <SettingsRow label={t('monthSpent')}>{figure(spent)}</SettingsRow>
        <NoRateNote ledgerId={id} base={base} className="px-4 py-2" />
      </SettingsSection>

      <SettingsSection title={t('aboutSection')}>
        <SettingsRow icon={Swap} label={t(isActive ? 'current' : 'notCurrent')}>
          {!isActive && <Button variant="outline" size="sm" onClick={() => setActiveId(id)}>{t('switchButton')}</Button>}
        </SettingsRow>
        <SettingsRow icon={Check} label={t(ledger.isDefault === 1 ? 'isDefault' : 'notDefault')} hint={t('defaultHint')}>
          {ledger.isDefault !== 1 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                // Where no ledger was ever picked the default is the active one: stay
                // on this one all the same.
                followLedger(activeId);
                void setDefaultLedger(id).then((res) => {
                  if (res.ok) toast.success(t('defaultedToast', { name }));
                });
              }}
            >
              {t('makeDefaultButton')}
            </Button>
          )}
        </SettingsRow>
        <SettingsRow icon={Pencil} label={t('nameAppearance')} hint={ledger.tagline || undefined}>
          <Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>{tCommon('edit')}</Button>
        </SettingsRow>
        {/* The page of categories is the active ledger's. */}
        {isActive ? (
          <ListLinkRow href="/categories" icon={Grid} title={t('categoriesRow')} figure={categoryCount} />
        ) : (
          <SettingsRow icon={Grid} label={t('categoriesRow')}>
            <span className="text-muted-foreground text-[15px] tabular-nums">{categoryCount}</span>
          </SettingsRow>
        )}
      </SettingsSection>

      <SettingsSection title={t('currenciesSection')}>
        <SettingsRow icon={Coins} label={t('baseCurrency')} hint={t('baseCurrencyHint', { count: txnCount })}>
          {currencySelect(t('baseCurrency'), base, (code) => { if (code !== base) setPendingBase(code); })}
        </SettingsRow>
        <SettingsRow icon={Eye} label={t('displayCurrency')} hint={displayHasRate ? t('displayCurrencyHint') : t('displayNoRate', { currency: displayCurrency, base })}>
          {currencySelect(t('displayCurrency'), displayCurrency, (code) => setDisplayCurrency(id, code))}
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t('dangerZoneSection')} hint={isOnly ? t('lastLedgerHint') : undefined}>
        <SettingsRow icon={Trash} label={t('deleteRow')}>
          <Button
            variant="outline"
            size="sm"
            disabled={isOnly}
            onClick={() => setDeleteOpen(true)}
            className={cn(!isOnly && 'text-destructive hover:text-destructive')}
          >
            {t('deleteButton')}
          </Button>
        </SettingsRow>
      </SettingsSection>

      <ConfirmDialog
        open={!!pendingBase}
        onOpenChange={(o) => !o && setPendingBase(null)}
        title={t('baseChangeDialog.title', { currency: pendingBase ?? '' })}
        description={t('baseChangeDialog.description', { count: txnCount })}
        confirmLabel={t('baseChangeDialog.confirm')}
        onConfirm={() => void confirmBase()}
      />

      <EditLedgerDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        ledgerId={id}
        currentName={name}
        currentColor={ledger.color}
        currentTagline={ledger.tagline}
        onSave={async (patch) => {
          // Said and closed only on the server's answer; a refusal keeps the dialog
          // (and what was typed) open.
          const res = await updateLedger(id, patch);
          if (!res.ok) return res;
          toast.success(t('editDialog.updatedToast'));
          setEditOpen(false);
          return res;
        }}
      />

      <DeleteLedgerDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        ledgerName={name}
        accountCount={accountCount}
        txnCount={txnCount}
        onConfirm={() => {
          // The page closes itself once the ledger is gone (useItemGone), and if it was
          // the active one the default takes its place (LedgerProvider). Said only once
          // the server has done it.
          void deleteLedger(id).then((res) => {
            if (res.ok) toast.success(t('deleteDialog.deletedToast', { name }));
          });
        }}
      />
    </>
  );
}
