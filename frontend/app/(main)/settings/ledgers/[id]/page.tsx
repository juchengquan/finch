'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { EmptyState } from '@/components/empty-state';
import { Check, Coins, Eye, Grid, Pencil, Swap, Trash } from '@/components/icons';
import { DeleteLedgerDialog, EditLedgerDialog } from '@/components/ledger-dialogs';
import { useLedger, type Ledger } from '@/components/ledger-provider';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { SettingsRow, SettingsSection } from '@/components/settings-section';
import { useHydrated } from '@/components/use-hydrated';
import { useItemGone } from '@/components/use-item-gone';
import { NoRateNote } from '@/components/no-rate-note';
import { useLedgerFigures } from '@/components/use-ledger-figures';
import { useOpenedFrom } from '@/components/use-return-to-row';
import { Amount } from '@/components/ui/amount';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ListLinkRow } from '@/components/ui/list-card';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { PageSkeleton } from '@/components/ui/skeleton';
import { effectiveTrackedCurrencies } from '@/lib/currencies';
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
  const trackedCurrencies = useFinanceStore((s) => s.trackedCurrencies);
  const setTrackedCurrencies = useFinanceStore((s) => s.setTrackedCurrencies);
  // The choice, also while it has no rate and the figures stay in the base.
  const displayCurrency = useFinanceStore((s) => s.displayCurrencyByLedger[id]) ?? base;
  const setDisplayCurrency = useFinanceStore((s) => s.setDisplayCurrency);
  const changeLedgerBase = useFinanceStore((s) => s.changeLedgerBase);
  const updateLedger = useFinanceStore((s) => s.updateLedger);
  const setDefaultLedger = useFinanceStore((s) => s.setDefaultLedger);
  const deleteLedger = useFinanceStore((s) => s.deleteLedger);

  const [pendingBase, setPendingBase] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  // What the pickers offer: the tracked set, plus the hub and whatever is already
  // selected, so a ledger's current base can never vanish from its own picker.
  const tracked = effectiveTrackedCurrencies(trackedCurrencies);
  const currencyOptions = [...new Set([...tracked, 'USD', base, displayCurrency])].sort();
  const isActive = id === activeId;
  const isOnly = ledgers.length <= 1;

  const confirmBase = () => {
    if (!pendingBase) return;
    changeLedgerBase(id, pendingBase);
    // Same as native: picking a base currency activates it in the tracked set
    // (USD is the hub and is never tracked).
    if (pendingBase !== 'USD' && !tracked.includes(pendingBase)) setTrackedCurrencies([...tracked, pendingBase]);
    toast.success(t('baseCurrencyToast', { currency: pendingBase }), {
      description: t('baseCurrencyToastDescription', { count: txnCount }),
    });
    setPendingBase(null);
  };

  const currencySelect = (label: string, value: string, onChange: (code: string) => void) => (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label} size="sm" className="w-24"><SelectValue /></SelectTrigger>
      <SelectContent>
        {currencyOptions.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
      </SelectContent>
    </Select>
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
                setDefaultLedger(id);
                toast.success(t('defaultedToast', { name }));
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
        <SettingsRow icon={Eye} label={t('displayCurrency')} hint={t('displayCurrencyHint')}>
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

      <Dialog open={!!pendingBase} onOpenChange={(o) => !o && setPendingBase(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('baseChangeDialog.title', { currency: pendingBase ?? '' })}</DialogTitle>
            <DialogDescription>{t('baseChangeDialog.description', { count: txnCount })}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">{tCommon('cancel')}</Button>
            </DialogClose>
            <Button onClick={confirmBase}>{t('baseChangeDialog.confirm')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <EditLedgerDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        ledgerId={id}
        currentName={name}
        currentColor={ledger.color}
        currentTagline={ledger.tagline}
        onSave={(patch) => {
          updateLedger(id, patch);
          toast.success(t('editDialog.updatedToast'));
          setEditOpen(false);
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
          // the active one the default takes its place (LedgerProvider).
          deleteLedger(id);
          toast.success(t('deleteDialog.deletedToast', { name }));
        }}
      />
    </>
  );
}
