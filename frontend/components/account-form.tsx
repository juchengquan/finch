'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Banknote, Calendar, Grid, Wallet } from '@/components/icons';
import { ACCOUNT_TYPE_OPTIONS } from '@/lib/account-types';
import { CurrencyPicker, ChoiceRow } from '@/components/form-pickers';
import { FORM_BODY, FormAlert, FormBar, FormSheet } from '@/components/form-sheet';
import { FormCard, FormRow, FormTextRow } from '@/components/ui/form-row';
import { useErrorText } from '@/components/use-error-text';
import { useFormWork, useLeaveGuard, useOnce } from '@/components/use-leave-guard';
import { useLedger } from '@/components/ledger-provider';
import { localToday } from '@/lib/local-today';
import { trySync } from '@/lib/store/hydrate';
import { newId } from '@/lib/store/_shared/ids';
import { useFinanceStore } from '@/lib/store';
import type { AccountRow } from '@/lib/db/domain/accounts/types';
import { cleanAmount } from '@/lib/transaction-edit';

/** The one create and edit form of an account. The colour is the account type's. */
export function AccountFormDialog({ open, onOpenChange, account }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Provided when editing. */
  account?: AccountRow;
}) {
  const t = useTranslations('accounts.form');
  const { leave, prompt, onWork } = useLeaveGuard({ open, onLeave: () => onOpenChange(false) });
  return (
    <FormSheet open={open} onLeave={leave} title={account ? t('editTitle') : t('newTitle')}>
      {open && <AccountForm key={account?.id ?? 'new'} account={account} leave={leave} onDone={() => onOpenChange(false)} onWork={onWork} />}
      {prompt}
    </FormSheet>
  );
}

function AccountForm({ account, leave, onDone, onWork }: {
  account?: AccountRow;
  leave: () => void;
  onDone: () => void;
  onWork: (work: { dirty: boolean; busy: boolean; unsure?: boolean }) => void;
}) {
  const t = useTranslations('accounts.form');
  const errorText = useErrorText();
  const { activeId, active } = useLedger();
  const accountGroups = useFinanceStore((s) => s.accountGroups);
  const accounts = useFinanceStore((s) => s.accounts);
  const editing = !!account;
  const [name, setName] = useState(account?.name ?? '');
  const [type, setType] = useState(account?.type ?? 'savings');
  const [currency, setCurrency] = useState(account?.currency ?? active.base);
  const [groupId, setGroupId] = useState(account?.groupId ?? '');
  const [opening, setOpening] = useState('');
  const [openingDate, setOpeningDate] = useState(() => localToday());
  const [saving, setSaving] = useState(false);
  const [unsure, setUnsure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [id] = useState(() => newId('acct', { long: false }));

  const groups = accountGroups.filter((g) => g.ledgerId === (account?.ledgerId ?? activeId));
  const groupOptions = [...groups.map((g) => ({ id: g.id, label: g.name })), { id: '', label: t('noGroup') }];
  const typeChoices = ACCOUNT_TYPE_OPTIONS.map((o) => ({ id: o.value, label: o.label }));

  const dirty = editing
    ? name.trim() !== account!.name || type !== account!.type || (groupId || null) !== (account!.groupId ?? null)
    : name !== '' || type !== 'savings' || currency !== active.base || groupId !== '' || opening !== '';

  useFormWork(onWork, dirty, saving, unsure);

  const save = useOnce(async () => {
    setError(null);
    const n = name.trim();
    if (!n) return setError(t('errors.name'));
    setSaving(true);
    if (editing) {
      const patch: Record<string, unknown> = {};
      if (n !== account!.name) patch.name = n;
      if (type !== account!.type) patch.type = type;
      if ((groupId || null) !== (account!.groupId ?? null)) patch.groupId = groupId || null;
      if (Object.keys(patch).length === 0) { setSaving(false); return onDone(); }
      const res = await trySync('updateAccount', { id: account!.id, patch });
      setSaving(false);
      if (!res.ok) { setUnsure(!!res.unknown); return setError(res.unknown ? t('noAnswer') : errorText(res.error)); }
      toast.success(t('updatedToast'), { description: n });
      return onDone();
    }
    const openVal = opening.trim() === '' ? 0 : Number(opening);
    if (!Number.isFinite(openVal)) { setSaving(false); return setError(t('errors.openingBalance')); }
    const res = await trySync('createAccount', {
      id, ledgerId: activeId, name: n, type, currency, groupId: groupId || null,
      openingBalance: openVal, openingDate: opening ? openingDate : undefined,
    });
    setSaving(false);
    if (!res.ok) { setUnsure(!!res.unknown); return setError(res.unknown ? t('noAnswer') : errorText(res.error)); }
    toast.success(t('createdToast'), { description: n });
    onDone();
  });

  return (
    <>
      <FormBar title={editing ? t('editTitle') : t('newTitle')} onClose={leave} onSave={save} saving={saving} saveLabel={editing ? undefined : t('create')} />
      <div className={FORM_BODY} inert={saving}>
        {error && <FormAlert>{error}</FormAlert>}
        <FormCard>
          <FormTextRow id="acct-name" icon={Wallet} tone="account" label={t('name')} value={name} data-autofocus onChange={(e) => setName(e.target.value)} />
          <ChoiceRow icon={Grid} label={t('type')} value={type} options={typeChoices} onChange={setType} />
          {editing ? (
            <FormRow icon={Wallet} tone="account" label={t('currency')} note={t('currencyHint')}>{account!.currency}</FormRow>
          ) : (
            <CurrencyPicker id="acct-currency" label={t('currency')} value={currency} onChange={setCurrency} />
          )}
          <ChoiceRow icon={Grid} label={t('group')} value={groupId} options={groupOptions} onChange={setGroupId} />
        </FormCard>
        {!editing && (
          <FormCard>
            <FormTextRow id="acct-opening" icon={Banknote} tone="amount" label={t('openingBalance', { currency })} value={opening} inputMode="decimal" placeholder="0" className="tabular-nums" onChange={(e) => setOpening(cleanAmount(e.target.value))} error={error && t('errors.openingBalance')} />
            <FormRow icon={Calendar} tone="date" label={t('openingDate')} htmlFor="acct-opening-date">
              <input id="acct-opening-date" type="date" value={openingDate} onChange={(e) => setOpeningDate(e.target.value)} className="w-full bg-transparent text-base outline-none md:text-[15px]" />
            </FormRow>
          </FormCard>
        )}
      </div>
    </>
  );
}
