'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { CURRENCIES } from '@/lib/data';
import { useFinanceStore } from '@/lib/store';

const CURRENCY_CODES = Object.keys(CURRENCIES).sort();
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
  const t = useTranslations('ledgerSwitcher.newDialog');
  const tCommon = useTranslations('common');
  const [name, setName] = useState('');
  const [base, setBase] = useState('USD');
  const [color, setColor] = useState(DEFAULT_COLOR);
  const [tagline, setTagline] = useState('');
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setName('');
    setBase('USD');
    setColor(DEFAULT_COLOR);
    setTagline('');
    setBusy(false);
  };

  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      toast.error(t('nameRequired'));
      return;
    }
    setBusy(true);
    try {
      const id = createLedger({
        name: trimmed,
        base,
        color,
        tagline: tagline.trim() || null,
      });
      onCreated?.(id);
      toast.success(t('createdToast', { name: trimmed }), { description: createdNote });
      reset();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('createFailure'));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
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
              <Select value={base} onValueChange={setBase}>
                <SelectTrigger id="new-ledger-base">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CURRENCY_CODES.map((c) => (
                    <SelectItem key={c} value={c}>{c}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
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
          <Button onClick={submit} disabled={busy || !name.trim()}>
            {busy ? t('creating') : t('create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
