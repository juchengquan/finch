'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Banknote, Grid, Wallet } from '@/components/icons';
import { useCategoryPath } from '@/components/form-pickers';
import { FORM_BODY, FormAlert, FormBar, FormSheet } from '@/components/form-sheet';
import { FormCard, FormRow, FormNumberRow, RowNote } from '@/components/ui/form-row';
import { useErrorText } from '@/components/use-error-text';
import { useFormWork, useLeaveGuard, useOnce, type FormWork } from '@/components/use-leave-guard';
import { HiddenAmount } from '@/components/hidden-amount';
import { useMoney } from '@/components/use-money';
import { halfMinorUnit } from '@/shared/currency';
import { localToday } from '@/shared/local-today';
import { r2 } from '@/shared/round';
import { newId } from '@/lib/store/_shared/ids';
import { useFinanceStore } from '@/lib/store';
import type { Tx } from '@/shared/types/transactions';
import type { NewTransaction } from '@/lib/store/transactions/actions';
import { cleanAmount } from '@/lib/number-text';
import { amountText } from '@/lib/transaction-edit';

/** Books money coming back from a purchase: a new transaction, linked to it, that
 *  nets against its category instead of counting as income. */
export function RefundForm({ open, onClose, purchase }: { open: boolean; onClose: () => void; purchase: Tx }) {
  const t = useTranslations('txn.refundForm');
  const { leave, prompt, onWork } = useLeaveGuard({ open, onLeave: onClose });
  return (
    <FormSheet open={open} onLeave={leave} title={t('title')} size="fit">
      {open && <Body purchase={purchase} leave={leave} onDone={onClose} onWork={onWork} />}
      {prompt}
    </FormSheet>
  );
}

function Body({ purchase: tx, leave, onDone, onWork }: {
  purchase: Tx;
  leave: () => void;
  onDone: () => void;
  onWork: (work: FormWork) => void;
}) {
  const t = useTranslations('txn.refundForm');
  const tCommon = useTranslations('common');
  const errorText = useErrorText();
  const { native, privacy } = useMoney();
  const [revealed, setRevealed] = useState(false);
  const pathOf = useCategoryPath();
  const account = useFinanceStore((s) => s.accounts.find((a) => a.id === tx.account));
  const add = useFinanceStore((s) => s.addTransactionWithAttachments);
  const spent = Math.abs(tx.nativeAmount ?? tx.amount);
  const currency = tx.currency ?? account?.currency ?? 'USD';
  const initial = amountText(spent, currency);
  const [amount, setAmount] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One refund however often ✓ is pressed: a retry carries the same id.
  const [entryId] = useState(() => newId('e'));
  const value = parseFloat(amount);

  // What a try without an answer sent. Until there is one, ✓ sends exactly that again
  // and the amount can't be changed: it may be booked already.
  const sent = useRef<NewTransaction | null>(null);
  const [unsure, setUnsure] = useState(false);

  useFormWork(onWork, unsure || amount !== initial, busy, unsure);

  const save = useOnce(async () => {
    if (!(value > 0)) return setError(t('amountError'));
    setError(null);
    setBusy(true);
    sent.current ??= {
      merchant: t('merchant', { merchant: tx.merchant }),
      category: tx.category,
      // For the row on screen until the server answers; it works out the real base.
      amount: spent ? r2(value * (Math.abs(tx.amount) / spent)) : value,
      nativeAmount: value,
      currency: tx.currency,
      account: tx.account,
      date: localToday(),
      time: new Date().toTimeString().slice(0, 5),
      note: '',
      pending: false,
      ledgerId: tx.ledgerId,
      kind: 'refund',
      refundedTransactionId: tx.id,
    };
    const result = await add(sent.current, [], entryId);
    setBusy(false);
    if (!result.created) {
      setUnsure(!!result.unknown);
      if (!result.unknown) sent.current = null;
      return setError(result.unknown ? t('noAnswer') : errorText(result.error));
    }
    toast.success(t('saved'), { description: native(value, currency) });
    onDone();
  });

  return (
    <>
      <FormBar title={t('title')} onClose={leave} onSave={save} saving={busy} />
      <div className={FORM_BODY} inert={busy}>
        {error && <FormAlert>{error}</FormAlert>}
        <FormCard>
          {privacy && !revealed ? <HiddenAmount label={t('amount')} onShow={() => setRevealed(true)} /> : (
            <FormNumberRow
              icon={Banknote}
              tone="amount"
              label={t('amount')}
              value={amount}
              data-autofocus
              readOnly={unsure}
              placeholder="0"
              className="tabular-nums"
              read={cleanAmount}
              onValue={setAmount}
              trailing={<span className="text-muted-foreground text-[15px]">{currency}</span>}
              note={value > spent + halfMinorUnit(currency) && <RowNote tone="warning">{t('over', { amount: native(spent, currency) })}</RowNote>}
            />
          )}
          <FormRow icon={Wallet} tone="account" label={t('account')}>{account?.name ?? '—'}</FormRow>
          <FormRow icon={Grid} tone="category" label={t('category')}>{pathOf(tx.category) ?? tCommon('uncategorized')}</FormRow>
        </FormCard>
        <p className="text-muted-foreground px-4 text-[13px] leading-snug">{t('hint', { merchant: tx.merchant })}</p>
      </div>
    </>
  );
}
