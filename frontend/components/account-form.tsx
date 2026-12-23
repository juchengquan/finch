'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Banknote, Calendar, Grid, Wallet } from '@/components/icons';
import { ACCOUNT_TYPE_OPTIONS } from '@/lib/account-types';
import { CurrencyPicker, ChoiceRow } from '@/components/form-pickers';
import { FORM_BODY, FormAlert, FormBar, FormSheet } from '@/components/form-sheet';
import { HiddenAmount } from '@/components/hidden-amount';
import { FormCard, FormRow, FormTextRow, RowNote } from '@/components/ui/form-row';
import { useErrorText } from '@/components/use-error-text';
import { useFormWork, useLeaveGuard, useOnce } from '@/components/use-leave-guard';
import { useLedger } from '@/components/ledger-provider';
import { useMoney } from '@/components/use-money';
import { localToday } from '@/lib/local-today';
import { trySync } from '@/lib/store/hydrate';
import { newId } from '@/lib/store/_shared/ids';
import { useFinanceStore } from '@/lib/store';
import type { AccountRow, NewAccount } from '@/lib/db/domain/accounts/types';

/** An opening balance, which may be negative (a card in debt): digits, one dot, a
 *  leading minus. */
function cleanSignedAmount(text: string): string {
  const negative = text.trimStart().startsWith('-');
  const digits = text.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1');
  return (negative ? '-' : '') + digits;
}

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
  const { privacy } = useMoney();
  const accountGroups = useFinanceStore((s) => s.accountGroups);
  const editing = !!account;

  const groups = accountGroups.filter((g) => g.ledgerId === (account?.ledgerId ?? activeId));
  // A new account starts in the ledger's first group, as it always has.
  const initialGroup = account ? account.groupId ?? '' : groups[0]?.id ?? '';
  const initial = editing
    ? { name: account!.name, type: account!.type, groupId: account!.groupId ?? '' }
    : { name: '', type: 'savings', currency: active.base, groupId: initialGroup, opening: '', openingDate: localToday() };

  const [name, setName] = useState(editing ? initial.name : '');
  const [type, setType] = useState(editing ? initial.type : 'savings');
  const [currency, setCurrency] = useState(editing ? account!.currency : active.base);
  const [groupId, setGroupId] = useState(initial.groupId);
  const [opening, setOpening] = useState('');
  const [openingDate, setOpeningDate] = useState(() => localToday());
  const [saving, setSaving] = useState(false);
  const [unsure, setUnsure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; opening?: string }>({});
  const [revealed, setRevealed] = useState(false);
  const [id] = useState(() => (editing ? account!.id : newId('acct', { long: false })));
  // What a try without an answer sent: ✓ sends exactly that again until an answer comes.
  const sent = useRef<Record<string, unknown> | null>(null);
  const locked = unsure;

  const groupOptions = [...groups.map((g) => ({ id: g.id, label: g.name })), { id: '', label: t('noGroup') }];
  const typeChoices = ACCOUNT_TYPE_OPTIONS.map((o) => ({ id: o.value, label: o.label }));
  const hidden = privacy && !revealed && !editing;

  const dirty = editing
    ? name.trim() !== account!.name || type !== account!.type || (groupId || null) !== (account!.groupId ?? null)
    : name !== '' || type !== 'savings' || currency !== active.base || groupId !== initialGroup || opening !== '' || openingDate !== initial.openingDate;

  useFormWork(onWork, dirty, saving, unsure);

  const save = useOnce(async () => {
    setError(null);
    setFieldErrors({});
    const n = name.trim();
    const next: { name?: string; opening?: string } = {};
    if (!n) next.name = t('errors.name');
    const openVal = opening.trim() === '' ? 0 : Number(opening);
    if (!Number.isFinite(openVal)) next.opening = t('errors.openingBalance');
    if (Object.keys(next).length > 0) return setFieldErrors(next);
    setSaving(true);

    if (editing) {
      if (!sent.current) {
        const patch: Record<string, unknown> = {};
        if (n !== account!.name) patch.name = n;
        if (type !== account!.type) patch.type = type;
        if ((groupId || null) !== (account!.groupId ?? null)) patch.groupId = groupId || null;
        if (Object.keys(patch).length === 0) { setSaving(false); return onDone(); }
        sent.current = { id: account!.id, patch };
      }
      const res = await trySync('updateAccount', sent.current);
      setSaving(false);
      const patch = (sent.current.patch ?? {}) as Record<string, unknown>;
      const now = useFinanceStore.getState().accounts.find((a) => a.id === account!.id);
      const done = res.ok || (!!now && Object.entries(patch).every(([k, v]) => (now as unknown as Record<string, unknown>)[k] === v));
      if (!done) {
        setUnsure(!!res.unknown);
        if (!res.unknown) sent.current = null;
        return setError(res.ok ? null : res.unknown ? t('noAnswer') : errorText(res.error));
      }
      toast.success(t('updatedToast'), { description: n });
      return onDone();
    }

    if (!sent.current) {
      const input: NewAccount = {
        id, ledgerId: activeId, name: n, type, currency, groupId: groupId || null,
        openingBalance: openVal, openingDate: opening ? openingDate || localToday() : undefined, color: null,
      };
      sent.current = { ...input };
    }
    const res = await trySync('createAccount', sent.current);
    setSaving(false);
    // Read again after any failure: an earlier try may have saved it.
    const done = res.ok || useFinanceStore.getState().accounts.some((a) => a.id === id);
    if (!done) {
      setUnsure(!!res.unknown);
      if (!res.unknown) sent.current = null;
      return setError(res.ok ? null : res.unknown ? t('noAnswer') : errorText(res.error));
    }
    toast.success(t('createdToast'), { description: n });
    onDone();
  });

  return (
    <>
      <FormBar title={editing ? t('editTitle') : t('newTitle')} onClose={leave} onSave={save} saving={saving} saveLabel={editing ? undefined : t('create')} />
      <div className={FORM_BODY} inert={saving || locked}>
        {error && <FormAlert>{error}</FormAlert>}
        <FormCard>
          <FormTextRow id="acct-name" icon={Wallet} tone="account" label={t('name')} value={name} data-autofocus onChange={(e) => setName(e.target.value)} error={fieldErrors.name} />
          <ChoiceRow icon={Grid} label={t('type')} value={type} options={typeChoices} onChange={setType} />
          {editing ? (
            <FormRow icon={Wallet} tone="account" label={t('currency')} note={<RowNote>{t('currencyHint')}</RowNote>}>{account!.currency}</FormRow>
          ) : (
            <CurrencyPicker id="acct-currency" label={t('currency')} value={currency} onChange={setCurrency} />
          )}
          <ChoiceRow icon={Grid} label={t('group')} value={groupId} options={groupOptions} onChange={setGroupId} />
        </FormCard>
        {!editing && (
          <FormCard>
            {hidden ? <HiddenAmount label={t('openingBalance', { currency })} onShow={() => setRevealed(true)} /> : (
              <FormTextRow
                id="acct-opening"
                icon={Banknote}
                tone="amount"
                label={t('openingBalance', { currency })}
                value={opening}
                inputMode="decimal"
                placeholder="0"
                className="tabular-nums"
                onChange={(e) => { setOpening(cleanSignedAmount(e.target.value)); setFieldErrors((f) => ({ ...f, opening: undefined })); }}
                error={fieldErrors.opening}
              />
            )}
            <FormRow icon={Calendar} tone="date" label={t('openingDate')} htmlFor="acct-opening-date">
              <input id="acct-opening-date" type="date" value={openingDate} onChange={(e) => setOpeningDate(e.target.value)} className="w-full bg-transparent text-base outline-none md:text-[15px]" />
            </FormRow>
          </FormCard>
        )}
      </div>
    </>
  );
}
