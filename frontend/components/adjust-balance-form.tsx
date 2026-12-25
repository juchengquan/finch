'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Banknote, Calendar, Note, Wallet } from '@/components/icons';
import { FORM_BODY, FormAlert, FormBar } from '@/components/form-sheet';
import { HiddenAmount } from '@/components/hidden-amount';
import { FORM_INPUT, FormCard, FormRow, FormNumberRow, FormTextRow, RowNote } from '@/components/ui/form-row';
import { useErrorText } from '@/components/use-error-text';
import { useFormWork, useOnce, type FormWork } from '@/components/use-leave-guard';
import { useMoney } from '@/components/use-money';
import type { AddStart } from '@/lib/add-start';
import { halfMinorUnit } from '@/shared/currency';
import { localDateTime } from '@/shared/local-today';
import { cleanBalance } from '@/lib/number-text';
import { newId } from '@/lib/store/_shared/ids';
import { useFinanceStore } from '@/lib/store';

/** A copy of an adjustment: the balance the account should reach, as in "Adjust balance"
 *  on its page. The server books the difference from the balance at that moment. */
export function AdjustBalanceForm({ start, leave, onDone, onWork }: {
  start: AddStart;
  leave: () => void;
  onDone: () => void;
  onWork: (work: FormWork) => void;
}) {
  const t = useTranslations('accounts.detail.adjustDialog');
  const tAdd = useTranslations('add');
  const errorText = useErrorText();
  const { native, privacy } = useMoney();
  const account = useFinanceStore((s) => s.accounts.find((a) => a.id === start.accountId));
  const adjustBalance = useFinanceStore((s) => s.adjustBalance);
  const [startedAt] = useState(localDateTime);
  // One adjustment however often ✓ is pressed: a retry carries the same id.
  const [entryId] = useState(() => newId('e'));
  const [target, setTarget] = useState(start.targetBalance ?? '');
  const [when, setWhen] = useState(startedAt);
  const [note, setNote] = useState('');
  const [revealed, setRevealed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wrong, setWrong] = useState(false);
  // As in the add form: without an answer ✓ sends exactly the same again.
  const sent = useRef<Parameters<typeof adjustBalance>[0] | null>(null);
  const [unsure, setUnsure] = useState(false);

  useFormWork(onWork, unsure || target !== start.targetBalance || when !== startedAt || note !== '', saving, unsure);

  const name = account?.name ?? '—';
  const currency = account?.currency ?? 'USD';
  const value = parseFloat(target);

  const save = useOnce(async () => {
    setError(null);
    if (!sent.current) {
      if (!Number.isFinite(value)) return setWrong(true);
      if (account && Math.abs(value - account.balance) < halfMinorUnit(currency)) return setError(t('alreadyAtToast'));
      const [date, time] = (when || localDateTime()).split('T');
      sent.current = { accountId: start.accountId!, targetBalance: value, date, time, note: note.trim() || undefined };
    }
    setSaving(true);
    const request = sent.current;
    const result = await adjustBalance(request, entryId);
    setSaving(false);
    if (!result.ok) {
      setUnsure(!!result.unknown);
      if (!result.unknown) sent.current = null;
      const reason = errorText(result.error);
      return setError(result.unknown ? tAdd('noAnswer') : reason && tAdd('failed', { reason }));
    }
    toast.success(t('adjustedToast'), { description: `${name} → ${native(request.targetBalance, currency)}` });
    onDone();
  });

  return (
    <>
      <FormBar title={t('title', { name })} onClose={leave} onSave={save} saving={saving} saveLabel={t('submit')} />
      <div className={FORM_BODY} aria-busy={saving} inert={saving}>
        {error && <FormAlert>{error}</FormAlert>}
        <FormCard inert={unsure}>
          <FormRow icon={Wallet} tone="account" label={t('currentBalance')}>{native(account?.balance ?? 0, currency)}</FormRow>
          {privacy && !revealed ? <HiddenAmount label={t('targetBalance')} onShow={() => setRevealed(true)} /> : (
            <FormNumberRow
              icon={Banknote}
              tone="amount"
              label={t('targetBalance')}
              value={target}
              data-autofocus
              inputMode="text"
              className="tabular-nums"
              read={cleanBalance}
              onValue={(text) => { setTarget(text); setWrong(false); }}
              error={wrong && t('targetError')}
              trailing={<span className="text-muted-foreground text-[15px]">{currency}</span>}
              note={account && Number.isFinite(value) && <RowNote>{native(value - account.balance, currency, { signed: true })}</RowNote>}
            />
          )}
          <FormRow icon={Calendar} tone="date" label={t('when')} htmlFor="adjust-again-when">
            <input id="adjust-again-when" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} className={FORM_INPUT} />
          </FormRow>
          <FormTextRow icon={Note} label={t('noteOptional')} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('notePlaceholder')} />
        </FormCard>
      </div>
    </>
  );
}
