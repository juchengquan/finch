'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { CurrencySelect } from '@/components/form-pickers';
import { useTrackedCurrencies } from '@/components/use-tracked-currencies';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Field, Label } from '@/components/ui/label';
import { useFinanceStore } from '@/lib/store';
import { ownSave } from '@/lib/store/hydrate';

const DEFAULT_COLOR = '#c96442';

/** Create a ledger. It doesn't become the active one unless `onCreated` says so. */
export function NewLedgerDialog({
  open,
  onOpenChange,
  onCreated,
  createdNote,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: (id: string) => void;
  /** What else happened, under the confirmation. */
  createdNote?: string;
}) {
  const createLedger = useFinanceStore((s) => s.createLedger);
  const { activate } = useTrackedCurrencies();
  const t = useTranslations('ledgerSwitcher.newDialog');
  const tCommon = useTranslations('common');
  const [name, setName] = useState('');
  const [base, setBase] = useState('USD');
  const [color, setColor] = useState(DEFAULT_COLOR);
  const [tagline, setTagline] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const reset = () => {
    setName('');
    setBase('USD');
    setColor(DEFAULT_COLOR);
    setTagline('');
    setBusy(false);
  };

  const submit = async () => {
    if (busyRef.current) return;
    const trimmed = name.trim();
    if (!trimmed) {
      toast.error(t('nameRequired'));
      return;
    }
    busyRef.current = true;
    setBusy(true);
    const { id, synced } = ownSave(() => createLedger({
      name: trimmed,
      base,
      color,
      tagline: tagline.trim() || null,
    }));
    // Wait for the server's answer: a refusal leaves the dialog open with what was typed
    // (the store says why; an update of finch is the notice's to say).
    try {
      const res = await synced;
      if (!res.ok) return;
      // As on iOS, a ledger's base is always one of the currencies that are on.
      activate(base);
      onCreated?.(id);
      toast.success(t('createdToast', { name: trimmed }), { description: createdNote });
      reset();
      onOpenChange(false);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      busy={busy}
      onOpenChange={(o) => {
        if (!o) reset();
        onOpenChange(o);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-2">
          <Field className="grid gap-1.5">
            <Label htmlFor="new-ledger-name">{t('name')}</Label>
            <Input
              id="new-ledger-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('namePlaceholder')}
              autoFocus
              maxLength={40}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field className="grid gap-1.5">
              <Label htmlFor="new-ledger-base">{t('base')}</Label>
              <CurrencySelect id="new-ledger-base" label={t('base')} value={base} onChange={setBase} />
            </Field>
            <Field className="grid gap-1.5">
              <Label htmlFor="new-ledger-color">{t('color')}</Label>
              <div className="flex items-center gap-2">
                <input
                  id="new-ledger-color"
                  type="color"
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                  className="border-border h-9 w-12 cursor-pointer rounded-md border bg-transparent"
                />
                <span className="text-muted-foreground text-[11px]">{color}</span>
              </div>
            </Field>
          </div>
          <Field className="grid gap-1.5">
            <Label htmlFor="new-ledger-tagline">{t('tagline')}</Label>
            <Input
              id="new-ledger-tagline"
              value={tagline}
              onChange={(e) => setTagline(e.target.value)}
              placeholder={t('taglinePlaceholder')}
              maxLength={80}
            />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {tCommon('cancel')}
          </Button>
          <Button onClick={() => void submit()} disabled={busy || !name.trim()}>
            {busy ? t('creating') : t('create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
