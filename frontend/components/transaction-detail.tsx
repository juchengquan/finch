'use client';

import { useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { CatBar } from '@/components/ui/cat-bar';
import { Check, Doc, Pencil, Plus, Sparkle, Split, Sync, X } from '@/components/icons';
import { AttachmentsRow } from '@/components/transaction-attachments';
import { useMoney } from '@/components/use-money';
import { useAppLocale } from '@/components/i18n-provider';
import { MOCK } from '@/lib/data';
import { useLookups } from '@/components/use-lookups';
import { useFinanceStore, type Tx, type TxSplitInput } from '@/lib/store';
import { useLedger } from '@/components/ledger-provider';
import { RuleBuilderDialog, type RulePrefill } from '@/components/rule-builder-dialog';
import type { Leaf, Action } from '@/lib/rules/types';
import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field, Label } from '@/components/ui/label';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { useEditTransaction } from '@/components/edit-transaction-dialog';
import { useRowLinkLabel } from '@/components/use-row-link';
import { txnDetailText } from '@/lib/txn-detail-text';
import { txnDetailActions } from '@/lib/txn-detail-actions';
import { categoryPath } from '@/lib/db/domain/categories/queries';
import { r2, roundToMinorUnits } from '@/lib/round';
import { halfMinorUnit, minorUnits } from '@/lib/currency';
import { splitSumOutOfTolerance } from '@/lib/split-allocation';
import { localToday } from '@/lib/local-today';

interface SplitRow {
  key: string;
  categoryId: string;
  amount: string;
  description: string;
}

const nextKey = (() => {
  let k = 0;
  return () => `r-${++k}`;
})();

/** The split rows show the transaction currency's own digits (#926): a dinar
 *  row at two decimals read 1.23 for 1.234. */
function rowsFromTx(tx: Tx, fallbackCategoryId: string): SplitRow[] {
  const currency = tx.currency ?? '';
  const digits = minorUnits(currency);
  if (tx.splits?.length) {
    return tx.splits.map((s) => ({
      key: s.id,
      categoryId: s.categoryId ?? fallbackCategoryId,
      amount: String(Math.abs(s.amount).toFixed(digits)),
      description: s.description ?? '',
    }));
  }
  const targetAbs = Math.abs(tx.nativeAmount ?? tx.amount);
  const half = roundToMinorUnits(targetAbs / 2, currency);
  return [
    { key: nextKey(), categoryId: tx.category ?? fallbackCategoryId, amount: half.toFixed(digits), description: '' },
    { key: nextKey(), categoryId: fallbackCategoryId, amount: roundToMinorUnits(targetAbs - half, currency).toFixed(digits), description: '' },
  ];
}

/** The split editor's Save gate, pure so tests can pin its tolerance to the
 *  server's: half a minor unit per row (#758), not a single flat half-unit. */
export function splitEditorState(
  rows: { amount: string; categoryId: string }[],
  targetAbs: number,
  currency: string,
): { diff: number; invalidRow: boolean; tooFew: boolean; sumOff: boolean; canSave: boolean } {
  const parsedSum = rows.reduce((s, r) => s + (parseFloat(r.amount) || 0), 0);
  const diff = roundToMinorUnits(targetAbs - parsedSum, currency);
  const invalidRow = rows.some((r) => !(parseFloat(r.amount) > 0) || !r.categoryId);
  const tooFew = rows.length < 2;
  const sumOff = splitSumOutOfTolerance(targetAbs, parsedSum, currency, rows.length);
  return { diff, invalidRow, tooFew, sumOff, canSave: !tooFew && !invalidRow && !sumOff };
}

/**
 * Edits ad-hoc category splits for one transaction. The trigger element is
 * supplied as the child. Splits' magnitudes must sum to the parent's native
 * amount; on save we re-apply the parent's sign and send to the store.
 */
function SplitEditorBody({
  tx,
  categoryOptions,
  onClose,
}: {
  tx: Tx;
  categoryOptions: { id: string; name: string }[];
  onClose: () => void;
}) {
  const setTransactionSplits = useFinanceStore((s) => s.setTransactionSplits);
  const { native } = useMoney();
  const t = useTranslations('txnDetail.splits');
  const tCommon = useTranslations('common');
  const fallbackCategoryId = categoryOptions[0]?.id ?? '';
  const targetAbs = useMemo(() => Math.abs(tx.nativeAmount ?? tx.amount), [tx]);
  const sign = (tx.nativeAmount ?? tx.amount) < 0 ? -1 : 1;
  const currency = tx.currency ?? '';
  const digits = minorUnits(currency);
  const [rows, setRows] = useState<SplitRow[]>(() => rowsFromTx(tx, fallbackCategoryId));

  const update = (key: string, patch: Partial<SplitRow>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const remove = (key: string) => setRows((rs) => rs.filter((r) => r.key !== key));
  const add = () => setRows((rs) => [...rs, { key: nextKey(), categoryId: fallbackCategoryId, amount: (0).toFixed(digits), description: '' }]);
  const balanceLast = () => {
    setRows((rs) => {
      if (rs.length === 0) return rs;
      const headSum = rs.slice(0, -1).reduce((s, r) => s + (parseFloat(r.amount) || 0), 0);
      const rem = roundToMinorUnits(targetAbs - headSum, currency);
      const last = rs[rs.length - 1];
      return [...rs.slice(0, -1), { ...last, amount: rem.toFixed(digits) }];
    });
  };

  const { diff, sumOff, canSave } = splitEditorState(rows, targetAbs, currency);

  const save = () => {
    const inputs: TxSplitInput[] = rows.map((r) => ({
      categoryId: r.categoryId,
      amount: sign * Math.abs(parseFloat(r.amount) || 0),
      description: r.description.trim() ? r.description.trim() : null,
    }));
    try {
      setTransactionSplits(tx.id, inputs);
      toast.success(t('savedToast'));
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('saveError'));
    }
  };

  const clearAll = () => {
    setTransactionSplits(tx.id, []);
    toast.success(t('clearedToast'));
    onClose();
  };

  const fmtTarget = currency ? native(targetAbs, currency) : targetAbs.toFixed(2);
  const fmtDiff = currency ? native(Math.abs(diff), currency) : Math.abs(diff).toFixed(2);

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('editorTitle')}</DialogTitle>
        <DialogDescription>
          {t('editorDescription', { amount: fmtTarget })}
        </DialogDescription>
      </DialogHeader>
      <div className="flex max-h-[55vh] flex-col gap-2 overflow-y-auto pr-1">
        {rows.map((r) => (
          <div key={r.key} className="grid grid-cols-[1fr_120px_32px] items-center gap-2">
            <Select
              value={r.categoryId}
              onValueChange={(v) => update(r.key, { categoryId: v })}
              items={Object.fromEntries(categoryOptions.map((c) => [c.id, c.name]))}
            >
              <SelectTrigger aria-label={t('categoryAria')} size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {categoryOptions.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Input
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0"
              aria-label={t('amountAria')}
              placeholder="0.00"
              value={r.amount}
              onChange={(e) => update(r.key, { amount: e.target.value })}
              className="h-8 text-right font-mono text-[12px]"
            />
            <button
              type="button"
              onClick={() => remove(r.key)}
              disabled={rows.length <= 1}
              className="text-muted-foreground hover:text-foreground disabled:opacity-30 flex h-8 w-8 items-center justify-center rounded-md"
              aria-label={t('removeAria')}
            >
              <X size={14} />
            </button>
          </div>
        ))}
        <div className="flex items-center gap-2 pt-1">
          <Button size="sm" variant="outline" onClick={add} type="button">
            <Plus size={12} />
            {t('addSplit')}
          </Button>
          <Button size="sm" variant="ghost" onClick={balanceLast} type="button">
            {t('balanceToTotal')}
          </Button>
        </div>
      </div>
      <div className="border-border mt-2 flex items-center justify-between border-t pt-3 text-[12px]">
        <span className="text-muted-foreground">{t('target', { amount: fmtTarget })}</span>
        {sumOff ? (
          <span className="text-warning">
            {diff > 0 ? t('short', { amount: fmtDiff }) : t('over', { amount: fmtDiff })}
          </span>
        ) : (
          <span className="text-success">{t('balanced')}</span>
        )}
      </div>
      <DialogFooter className="flex-row justify-between sm:justify-between">
        <div>
          {tx.splits?.length ? (
            <Button variant="ghost" type="button" onClick={clearAll}>
              {t('clearSplits')}
            </Button>
          ) : null}
        </div>
        <div className="flex gap-2">
          <DialogClose asChild>
            <Button variant="outline" type="button">
              {tCommon('cancel')}
            </Button>
          </DialogClose>
          <Button type="button" onClick={save} disabled={!canSave}>
            {tCommon('save')}
          </Button>
        </div>
      </DialogFooter>
    </>
  );
}

function SplitEditorDialog({
  tx,
  categoryOptions,
  children,
}: {
  tx: Tx;
  categoryOptions: { id: string; name: string }[];
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        {open && (
          <SplitEditorBody tx={tx} categoryOptions={categoryOptions} onClose={() => setOpen(false)} />
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Records a refund against an expense. A refund is a positive `kind='refund'`
 * row linked back via `refundedTransactionId`; it nets against the original's
 * category (not income). Amount + category + account are pre-filled from the
 * original; the user can adjust the amount (e.g. a partial return).
 */
function RefundDialog({ tx, onClose }: { tx: Tx; onClose: () => void }) {
  const { catById, acctById } = useLookups();
  const addTransaction = useFinanceStore((s) => s.addTransaction);
  const { native } = useMoney();
  const t = useTranslations('txnDetail.refundDialog');
  const tCommon = useTranslations('common');
  const nativeMag = Math.abs(tx.nativeAmount ?? tx.amount);
  const baseMag = Math.abs(tx.amount);
  // Reuse the original's native→base rate for the optimistic base figure; the
  // server re-derives + locks the real rate for the refund's own date on sync.
  const rate = nativeMag ? baseMag / nativeMag : 1;
  const currency = tx.currency ?? '';
  const [amount, setAmount] = useState(nativeMag.toFixed(minorUnits(currency)));
  const value = parseFloat(amount);
  const valid = value > 0;
  const over = value > nativeMag + halfMinorUnit(currency);

  const submit = () => {
    if (!valid) {
      toast.error(t('amountError'));
      return;
    }
    addTransaction({
      merchant: t('refundMerchant', { merchant: tx.merchant }),
      category: tx.category,
      amount: r2(value * rate), // ledger base, positive (optimistic; server re-derives)
      nativeAmount: value, // native, positive
      currency: tx.currency,
      account: tx.account,
      date: localToday(),
      time: new Date().toTimeString().slice(0, 5),
      note: '',
      pending: false,
      ledgerId: tx.ledgerId,
      kind: 'refund',
      refundedTransactionId: tx.id,
    });
    toast.success(t('recordedToast'), {
      description: currency ? native(value, currency) : value.toFixed(2),
    });
    onClose();
  };

  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{t('title')}</DialogTitle>
        <DialogDescription>
          {t('description', { merchant: tx.merchant })}
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-3">
        <Field className="flex flex-col gap-1.5">
          <Label htmlFor="refund-amount">{currency ? t('amountWithCurrency', { currency }) : t('amountLabel')}</Label>
          <Input
            id="refund-amount"
            type="number"
            inputMode="decimal"
            step="0.01"
            min="0"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
          {over && (
            <p className="text-warning text-[11px]">
              {t('overWarning', { amount: native(nativeMag, currency) })}
            </p>
          )}
        </Field>
        <div className="text-muted-foreground flex items-center justify-between text-[12px]">
          <span>{t('category')}</span>
          <span>{catById(tx.category).name}</span>
        </div>
        <div className="text-muted-foreground flex items-center justify-between text-[12px]">
          <span>{t('toAccount')}</span>
          <span>{acctById(tx.account).name}</span>
        </div>
      </div>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline">{tCommon('cancel')}</Button>
        </DialogClose>
        <Button onClick={submit} disabled={!valid}>
          {t('submit')}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

/**
 * Reclassifies an income row as a refund. A refund must offset a real expense,
 * so the user is required to pick the original purchase; on confirm the row's
 * kind becomes 'refund', it links back via refundedTransactionId, and it adopts
 * the original's category so it nets against the right spend (not income). The
 * amount/sign is untouched — income and refund are both stored positive, so the
 * account balance doesn't move; only the classification changes.
 */
function ConvertToRefundDialog({ tx, onClose }: { tx: Tx; onClose: () => void }) {
  const { catById } = useLookups();
  const allTxns = useFinanceStore((s) => s.transactions);
  const updateTransaction = useFinanceStore((s) => s.updateTransaction);
  const { fmt } = useMoney();
  const t = useTranslations('txnDetail.convertDialog');
  const tCommon = useTranslations('common');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Candidates: confirmed, non-transfer expenses in the same ledger — the same
  // notion of "refundable" used for the Refund button on an expense.
  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allTxns
      .filter((tx2) => (tx2.ledgerId ?? 'personal') === (tx.ledgerId ?? 'personal'))
      .filter((tx2) => !tx2.pending && !tx2.transferGroupId && (tx2.kind === 'expense' || (tx2.kind == null && tx2.amount < 0)))
      .filter((tx2) => (q ? tx2.merchant.toLowerCase().includes(q) : true))
      .slice(0, 50);
  }, [allTxns, tx.ledgerId, query]);

  const original = selectedId ? allTxns.find((tx2) => tx2.id === selectedId) : undefined;
  const over = original ? Math.abs(tx.amount) > Math.abs(original.amount) + 0.005 : false;

  const submit = () => {
    if (!original) {
      toast.error(t('pickError'));
      return;
    }
    updateTransaction(tx.id, {
      kind: 'refund',
      refundedTransactionId: original.id,
      category: original.category, // net against the original's category, not income
    });
    toast.success(t('convertedToast'), { description: t('convertedDescription', { merchant: original.merchant }) });
    onClose();
  };

  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{t('title')}</DialogTitle>
        <DialogDescription>
          {t('description', { amount: fmt(Math.abs(tx.amount)) })}
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-3">
        <Input
          aria-label={t('searchAria')}
          placeholder={t('searchPlaceholder')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="border-border max-h-[260px] divide-y divide-border overflow-y-auto rounded-lg border">
          {candidates.length === 0 ? (
            <div className="text-muted-foreground px-3 py-6 text-center text-[13px]">{t('noMatches')}</div>
          ) : (
            candidates.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelectedId(c.id)}
                className={cn(
                  'flex w-full items-center justify-between px-3 py-2.5 text-left text-[13px]',
                  selectedId === c.id ? 'bg-secondary' : 'hover:bg-secondary/50',
                )}
              >
                <span className="flex flex-col">
                  <span className="truncate">{c.merchant}</span>
                  <span className="text-muted-foreground text-[11px]">
                    {c.date} · {catById(c.category).name}
                  </span>
                </span>
                <span className="font-mono">{fmt(Math.abs(c.amount))}</span>
              </button>
            ))
          )}
        </div>
        {over && original && (
          <p className="text-warning text-[11px]">
            {t('overWarning', { amount: fmt(Math.abs(original.amount)) })}
          </p>
        )}
      </div>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline">{tCommon('cancel')}</Button>
        </DialogClose>
        <Button onClick={submit} disabled={!original}>
          {t('submit')}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

/**
 * The transaction detail body — hero, quick actions, and detail rows.
 * Rendered both inside the right-side sheet and on the standalone /tx route.
 * Contains no page chrome (header/back/padding); the consumer supplies that.
 */
export function TransactionDetail({
  txId,
  onDeleted,
}: {
  txId: string;
  /** Called after the transaction is deleted, so the host can close the sheet
   *  or navigate away (the detail body would otherwise show "not found"). */
  onDeleted?: () => void;
}) {
  const { catById, acctById } = useLookups();
  const { fmt, base, native } = useMoney();
  const { activeId } = useLedger();
  const { locale } = useAppLocale();
  const t = useTranslations('txnDetail');
  const tCommon = useTranslations('common');
  const tLink = useTranslations('rowLink');
  const allTxns = useFinanceStore((s) => s.transactions);
  const tx = allTxns.find((tx2) => tx2.id === txId);
  const updateTransaction = useFinanceStore((s) => s.updateTransaction);
  const deleteTransaction = useFinanceStore((s) => s.deleteTransaction);
  const setReviewed = useFinanceStore((s) => s.setReviewed);
  const storeCats = useFinanceStore((s) => s.categories);
  const rules = useFinanceStore((s) => s.rules);
  // Inline "create rule" prompt: after the user manually picks a new
  // category, surface a non-blocking pill suggesting a forward-applying rule
  // for that (merchant, category) combo. INSPIRATION_IDEAS §4 + RULES_ENGINE_PLAN §6.
  const [suggestion, setSuggestion] = useState<{ merchant: string; categoryId: string } | null>(null);
  const [rulePrefill, setRulePrefill] = useState<RulePrefill | null>(null);
  const [ruleBuilderOpen, setRuleBuilderOpen] = useState(false);
  const storeTags = useFinanceStore((s) => s.tags);
  const createTag = useFinanceStore((s) => s.createTag);
  const setTransactionTags = useFinanceStore((s) => s.setTransactionTags);
  const [newTag, setNewTag] = useState('');
  const [creatingTag, setCreatingTag] = useState(false);
  // The ref is the real double-click guard (two clicks in one frame share the
  // same render's `creatingTag`); the state only drives the disabled UI.
  const creatingTagRef = useRef(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);
  const [convertOpen, setConvertOpen] = useState(false);
  const { openEditTransaction } = useEditTransaction();
  const router = useRouter();
  const rowLinkLabel = useRowLinkLabel();

  // Category options come from the projected store, scoped to this tx's ledger.
  // Labels render as the full `Parent › Child › Leaf` path so the taxonomy is
  // unambiguous in the Select at any depth.
  const ledgerId = tx?.ledgerId ?? 'personal';
  const ledgerCats = storeCats.filter((c) => c.ledgerId === ledgerId);
  const catByIdMap = new Map(ledgerCats.map((c) => [c.id, c]));
  const cats = ledgerCats
    .map((c) => ({ id: c.id, name: categoryPath(c, catByIdMap) }))
    .sort((a, b) => a.name.localeCompare(b.name));

  if (!tx) {
    return (
      <div className="text-muted-foreground py-20 text-center text-sm">{t('notFound')}</div>
    );
  }

  const categoryOptions = cats.length
    ? cats
    : MOCK.categories
        .filter((c) => ((c as { ledger?: string }).ledger ?? 'personal') === ledgerId)
        .map((c) => ({ id: c.id, name: c.name }));

  const cat = catById(tx.category);
  const acct = acctById(tx.account);
  const when = new Date(`${tx.date}T${tx.time ?? '00:00'}`);
  const whenStr = `${when.toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric' })} · ${when.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })}`;
  const acctLabel = acct.name;

  const remove = () => {
    deleteTransaction(tx.id);
    toast.success(t('deleteDialog.deletedToast'));
    setConfirmDeleteOpen(false);
    onDeleted?.();
  };

  const splits = tx.splits ?? [];
  const categoryNameById = new Map(categoryOptions.map((c) => [c.id, c.name]));
  const text = txnDetailText(
    tx, rowLinkLabel(tx), tx.category != null ? categoryNameById.get(tx.category) ?? null : null, t, tLink,
  );
  // What this row offers: a row made on iPhone or Mac offers no Split, Edit,
  // Delete or "To refund", and says where to change it (#918).
  const actions = txnDetailActions(tx);
  const anyAction = actions.split || actions.refund || actions.toRefund || actions.edit || actions.delete;
  // The delete of a cross-ledger half takes the partner entry too, but only
  // when there still is one: an orphan half is deleted alone.
  const interledgerPartner = tx.kind === 'interledger' && tx.interledgerLinkId
    ? allTxns.find((t) =>
        t.interledgerLinkId === tx.interledgerLinkId && (t.entryId ?? t.id) !== (tx.entryId ?? tx.id))
    : undefined;

  // A row that is itself a refund links back to its original via refundedTransactionId.
  const isRefund = tx.kind === 'refund';
  const refunds = allTxns.filter((t) => t.refundedTransactionId === tx.id && t.kind === 'refund');
  const refundTotalBase = refunds.reduce((s, r) => s + Math.abs(r.amount), 0);
  const refundedOriginal = tx.refundedTransactionId ? allTxns.find((t) => t.id === tx.refundedTransactionId) : undefined;

  return (
    <>
      <div className="px-6 pb-7 text-center">
        <CatBar color={cat.color} className="mx-auto mb-4 block h-1 w-10" />
        <div className="text-muted-foreground font-sans text-[22px] italic">
          {text.label}
        </div>
        <div className="mt-1 font-sans text-[34px] leading-none -tracking-[0.8px]">{tx.merchant}</div>
        {text.sublabel && <div className="text-muted-foreground mt-2 text-xs">{text.sublabel}</div>}
        <div className="mt-[18px] font-sans text-[56px] font-normal -tracking-[2px]">
          {fmt(Math.abs(tx.amount))}
        </div>
        <div className="text-muted-foreground mt-1.5 text-xs">
          {whenStr} · {acct.name}
        </div>
      </div>

      <div className="flex flex-col gap-3 pb-[22px]">
        {anyAction && <div className="flex gap-2">
          {actions.split && <SplitEditorDialog tx={tx} categoryOptions={categoryOptions}>
            <button
              type="button"
              className={cn(
                'flex h-[60px] flex-1 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border',
                splits.length ? 'border-primary text-primary' : 'border-border text-foreground',
              )}
            >
              <Split size={18} />
              <span className="text-[10px] font-medium">{splits.length ? t('actions.splitCount', { count: splits.length }) : t('actions.split')}</span>
            </button>
          </SplitEditorDialog>}
          {actions.refund && (
            <button
              type="button"
              onClick={() => setRefundOpen(true)}
              className="border-border text-foreground hover:border-primary flex h-[60px] flex-1 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border transition-colors"
            >
              <Sync size={18} />
              <span className="text-[10px] font-medium">{t('actions.refund')}</span>
            </button>
          )}
          {actions.toRefund && (
            <button
              type="button"
              onClick={() => setConvertOpen(true)}
              className="border-border text-foreground hover:border-primary flex h-[60px] flex-1 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border transition-colors"
            >
              <Sync size={18} />
              <span className="text-[10px] font-medium">{t('actions.toRefund')}</span>
            </button>
          )}
          {actions.edit && <button
            type="button"
            // A cross-ledger half is edited as a pair, on the Transfers page:
            // the generic form would rewrite one book only (#951).
            onClick={() => (tx.kind === 'interledger'
              ? router.push(`/transfers/${tx.entryId ?? tx.id}`)
              : openEditTransaction(tx.id))}
            className="border-border text-foreground hover:border-primary flex h-[60px] flex-1 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border transition-colors"
            aria-label={t('actions.editAria')}
          >
            <Pencil size={18} />
            <span className="text-[10px] font-medium">{t('actions.edit')}</span>
          </button>}
          {actions.delete && <button
            type="button"
            onClick={() => setConfirmDeleteOpen(true)}
            className="border-border text-destructive hover:border-destructive flex h-[60px] flex-1 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border transition-colors"
          >
            <X size={18} />
            <span className="text-[10px] font-medium">{t('actions.delete')}</span>
          </button>}
        </div>}
      </div>

      {tx.currency && tx.currency !== base && tx.nativeAmount != null && (() => {
        const nativeAmt = tx.nativeAmount;
        const baseAmt = tx.amount;
        const rate = nativeAmt !== 0 ? baseAmt / nativeAmt : 1;
        return (
          <div className="mb-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="bg-card border-border rounded-lg border p-4">
                <div className="text-muted-foreground font-mono text-[9px] tracking-[1px]">{t('fx.originalLabel', { currency: tx.currency })}</div>
                <div className="mt-1 font-sans text-2xl">{native(Math.abs(nativeAmt), tx.currency)}</div>
              </div>
              <div className="bg-card border-border rounded-lg border p-4">
                <div className="text-muted-foreground font-mono text-[9px] tracking-[1px]">{t('fx.baseLabel', { currency: base })}</div>
                <div className="mt-1 font-sans text-2xl">{native(Math.abs(baseAmt), base)}</div>
              </div>
            </div>
            <div className="bg-secondary text-secondary-foreground mt-2 inline-flex items-center gap-2 rounded-[12px] px-3 py-1 font-mono text-[10px] tracking-[0.5px]">
              <Check size={11} className="text-success" strokeWidth={2} />
              {t('fx.rateLocked', { rate: Math.abs(rate).toFixed(6), from: tx.currency, to: base, date: tx.date })}
            </div>
          </div>
        );
      })()}

      {suggestion && (
        <div className="bg-primary/5 border-primary/30 flex items-center gap-2 rounded-lg border px-3 py-2">
          <Sparkle size={14} className="text-primary shrink-0" />
          <div className="min-w-0 flex-1 text-[12px]">
            {t.rich('ruleSuggestion.prompt', {
              merchant: () => <span className="text-foreground font-medium">{suggestion.merchant}</span>,
              category: () => (
                <span className="text-foreground font-medium">
                  {catById(suggestion.categoryId).name ?? suggestion.categoryId}
                </span>
              ),
            })}
          </div>
          <button
            type="button"
            onClick={() => {
              const leaves: Leaf[] = [
                { field: 'merchant', op: 'contains', value: suggestion.merchant },
              ];
              const actions: Action[] = [
                { type: 'set_category', categoryId: suggestion.categoryId },
              ];
              setRulePrefill({
                name: `${suggestion.merchant} → ${catById(suggestion.categoryId).name ?? suggestion.categoryId}`,
                leaves,
                actions,
              });
              setRuleBuilderOpen(true);
              setSuggestion(null);
            }}
            className="text-primary shrink-0 text-[12px] font-medium underline-offset-2 hover:underline"
          >
            {t('ruleSuggestion.createRule')}
          </button>
          <button
            type="button"
            onClick={() => setSuggestion(null)}
            aria-label={t('ruleSuggestion.dismissAria')}
            className="text-muted-foreground hover:text-foreground shrink-0 rounded p-1"
          >
            <X size={13} />
          </button>
        </div>
      )}

      <div className="bg-card border-border rounded-lg border px-4 py-1">
        <div className="border-border flex items-center justify-between py-2 text-[13px]">
          <span className="text-muted-foreground">{t('rows.category')}</span>
          {text.category != null ? (
            <span>{text.category}</span>
          ) : splits.length ? (
            <span className="text-muted-foreground text-[12px] italic">{t('rows.splitSummary', { count: splits.length })}</span>
          ) : (
            <Select
              value={tx.category ?? 'uncategorized'}
              items={{ uncategorized: '', ...Object.fromEntries(categoryOptions.map((c) => [c.id, c.name])) }}
              onValueChange={(v) => {
                const next = v === 'uncategorized' ? null : v;
                const prev = tx.category ?? null;
                updateTransaction(tx.id, { category: next });
                toast.success(t('rows.categoryUpdatedToast'));
                // Only offer the rule-create pill when:
                //   - it's a real change (not picking the same category)
                //   - we landed on a category (clearing → category isn't a "rule" pattern)
                //   - the merchant string is non-empty (the pattern needs something to match)
                //   - no existing rule already targets this (merchant, category) pair
                //     so we don't pester users who've already set the rule up
                const merchant = tx.merchant.trim();
                if (next && next !== prev && merchant) {
                  const already = rules.some((r) => {
                    if (r.ledgerId !== activeId) return false;
                    const lc = JSON.stringify(r.condition).toLowerCase();
                    if (!lc.includes(merchant.toLowerCase())) return false;
                    return r.actions.some(
                      (a) => a.type === 'set_category' && a.categoryId === next,
                    );
                  });
                  if (!already) setSuggestion({ merchant, categoryId: next });
                } else {
                  setSuggestion(null);
                }
              }}
            >
              <SelectTrigger size="sm" className="h-7 border-0 shadow-none">
                <SelectValue placeholder={t('rows.uncategorized')} />
              </SelectTrigger>
              <SelectContent align="end">
                {categoryOptions.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
        {[
          { l: t('rows.account'), v: acctLabel },
          ...(isRefund ? [{ l: t('rows.refundOf'), v: refundedOriginal?.merchant ?? t('rows.originalRemoved') }] : []),
          { l: t('rows.status'), v: tx.pending ? t('rows.pending') : t('rows.posted') },
          { l: t('rows.note'), v: tx.note || '—' },
        ].map((r) => (
          <div key={r.l} className="border-border flex items-center justify-between border-t-[0.5px] py-3 text-[13px]">
            <span className="text-muted-foreground">{r.l}</span>
            <span>{r.v}</span>
          </div>
        ))}
        {!tx.pending && (
          <div className="border-border flex items-center justify-between border-t-[0.5px] py-3 text-[13px]">
            <span className="text-muted-foreground">{t('rows.review')}</span>
            <button
              type="button"
              onClick={() => {
                const next = !tx.reviewedAt;
                setReviewed(tx.id, next);
                toast.success(next ? t('rows.reviewedToast') : t('rows.needsReviewToast'));
              }}
              className={cn(
                'focus-ring inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium outline-none',
                tx.reviewedAt
                  ? 'bg-success/10 text-success'
                  : 'bg-secondary text-muted-foreground',
              )}
            >
              {tx.reviewedAt ? <Check size={12} /> : <Doc size={12} />}
              {tx.reviewedAt ? t('rows.reviewed') : t('rows.needsReview')}
            </button>
          </div>
        )}
        <AttachmentsRow transactionId={tx.id} entryId={tx.entryId} />
      </div>

      {splits.length > 0 && (
        <div className="mt-4">
          <div className="text-muted-foreground mb-2 px-1 font-mono text-[10px] tracking-wider uppercase">{t('splits.title')}</div>
          <div className="bg-card border-border divide-border divide-y rounded-lg border px-4">
            {splits.map((s) => (
              <div key={s.id} className="flex items-center justify-between py-2.5 text-[13px]">
                <div className="flex flex-col">
                  <span>{s.categoryId ? categoryNameById.get(s.categoryId) ?? '—' : t('splits.uncategorized')}</span>
                  {s.description && (
                    <span className="text-muted-foreground text-[11px]">{s.description}</span>
                  )}
                </div>
                <span className="font-mono">{fmt(Math.abs(s.amountBase))}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {refunds.length > 0 && (
        <div className="mt-4">
          <div className="text-muted-foreground mb-2 px-1 font-mono text-[10px] tracking-wider uppercase">{t('refundSection.title')}</div>
          <div className="bg-card border-border divide-border divide-y rounded-lg border px-4">
            {refunds.map((rfd) => (
              <div key={rfd.id} className="flex items-center justify-between py-2.5 text-[13px]">
                <span className="text-muted-foreground">{rfd.date}</span>
                <span className="text-success font-mono">+{fmt(Math.abs(rfd.amount))}</span>
              </div>
            ))}
            <div className="flex items-center justify-between py-2.5 text-[13px]">
              <span>{refundTotalBase >= Math.abs(tx.amount) - 0.005 ? t('refundSection.fullyRefunded') : t('refundSection.refundedLabel')}</span>
              <span className="font-mono">{t('refundSection.refundedSummary', { refunded: fmt(refundTotalBase), total: fmt(Math.abs(tx.amount)) })}</span>
            </div>
          </div>
        </div>
      )}

      {(() => {
        const ledgerTags = storeTags.filter((tg) => tg.ledgerId === ledgerId);
        const applied = tx.tags ?? [];
        const available = ledgerTags.filter((tg) => !applied.includes(tg.id));
        const tagById = new Map(ledgerTags.map((tg) => [tg.id, tg]));
        const addTag = (id: string) => setTransactionTags(tx.id, [...applied, id]);
        const removeTag = (id: string) => setTransactionTags(tx.id, applied.filter((x) => x !== id));
        const submitNewTag = async () => {
          const n = newTag.trim();
          if (!n || creatingTagRef.current) return;
          creatingTagRef.current = true;
          setCreatingTag(true);
          try {
            // Wait for the tag row to exist before assigning it: two
            // unsequenced mutations can land out of order and the tag write
            // would fail.
            const { id, synced } = createTag({ name: n, ledgerId });
            const res = await synced;
            if (!res.ok) return; // keep the typed name for another try
            // Re-read the row's tags now: `applied` is the pre-await render's
            // snapshot, so writing [...applied, id] would revert a tag change
            // made while the create was in flight.
            const current = useFinanceStore.getState().transactions.find((x) => x.id === tx.id)?.tags ?? [];
            if (!current.includes(id)) setTransactionTags(tx.id, [...current, id]);
            setNewTag('');
          } finally {
            creatingTagRef.current = false;
            setCreatingTag(false);
          }
        };
        return (
          <div className="mt-4">
            <div className="text-muted-foreground mb-2 px-1 font-mono text-[10px] tracking-wider uppercase">{t('tags.title')}</div>
            <div className="flex flex-wrap items-center gap-1.5">
              {applied.map((id) => {
                const tg = tagById.get(id);
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => removeTag(id)}
                    className="bg-secondary text-secondary-foreground flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px]"
                    style={tg?.color ? { color: tg.color } : undefined}
                  >
                    {tg?.name ?? id}
                    <X size={11} />
                  </button>
                );
              })}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="text-muted-foreground hover:text-foreground rounded-lg border border-dashed px-2.5 py-1 text-[11px]"
                  >
                    {t('tags.addPlaceholder')}
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  {available.map((tg) => (
                    <DropdownMenuItem key={tg.id} onClick={() => addTag(tg.id)}>
                      {tg.name}
                    </DropdownMenuItem>
                  ))}
                  {available.length === 0 && (
                    <div className="text-muted-foreground px-2 py-1.5 text-[11px]">{t('tags.allApplied')}</div>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <div className="mt-2 flex items-center gap-1.5">
              <Input
                value={newTag}
                onChange={(e) => setNewTag(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && submitNewTag()}
                placeholder={t('tags.newPlaceholder')}
                className="h-7 w-36 text-[11px]"
                disabled={creatingTag}
              />
              <Button size="sm" variant="outline" className="h-7" onClick={submitNewTag} disabled={creatingTag}>
                {t('tags.create')}
              </Button>
            </div>
          </div>
        );
      })()}

      <Dialog open={refundOpen} onOpenChange={setRefundOpen}>
        {refundOpen && <RefundDialog tx={tx} onClose={() => setRefundOpen(false)} />}
      </Dialog>

      <Dialog open={convertOpen} onOpenChange={setConvertOpen}>
        {convertOpen && <ConvertToRefundDialog tx={tx} onClose={() => setConvertOpen(false)} />}
      </Dialog>

      <Dialog open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('deleteDialog.title')}</DialogTitle>
            <DialogDescription>
              {t('deleteDialog.description', { merchant: tx.merchant, amount: fmt(Math.abs(tx.amount)) })}
              {tx.kind === 'interledger'
                ? ` ${t(interledgerPartner ? 'deleteDialog.interledgerHint' : 'deleteDialog.interledgerOrphanHint')}`
                : tx.transferGroupId
                  ? ` ${t('deleteDialog.transferHint')}`
                  : tx.groupId
                    // A grid member is its own transaction: the siblings stay.
                    ? ` ${t('deleteDialog.groupHint')}`
                    : (tx.accountLegCount ?? 1) > 1
                      ? ` ${t('deleteDialog.splitHint')}`
                      : ''}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">{tCommon('cancel')}</Button>
            </DialogClose>
            <Button variant="destructive" onClick={remove}>
              {tCommon('delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <RuleBuilderDialog
        rule={null}
        open={ruleBuilderOpen}
        onClose={() => setRuleBuilderOpen(false)}
        prefill={rulePrefill ?? undefined}
      />
    </>
  );
}
