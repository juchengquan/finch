'use client';

import { useRef, useState } from 'react';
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
import { ownSave } from '@/lib/store/hydrate';

// Edit dialog. The form body is mounted fresh every open via the `key` prop
// so its useState initializers re-read props — no setState-in-effect cascade.
export function EditLedgerDialog({
  open,
  onOpenChange,
  ledgerId,
  currentName,
  currentColor,
  currentTagline,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ledgerId: string;
  currentName: string;
  currentColor: string;
  currentTagline: string;
  onSave: (patch: { name?: string; color?: string | null; tagline?: string | null }) => Promise<{ ok: boolean }>;
}) {
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange} busy={saving}>
      <DialogContent>
        {open && (
          <EditLedgerForm
            // Only a new open (or another ledger) starts the form afresh: a save's
            // optimistic change, or the state read again after a refusal, keeps what
            // the person typed.
            key={ledgerId}
            currentName={currentName}
            currentColor={currentColor}
            currentTagline={currentTagline}
            onCancel={() => onOpenChange(false)}
            onSave={onSave}
            saving={saving}
            setSaving={setSaving}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function EditLedgerForm({
  currentName,
  currentColor,
  currentTagline,
  onCancel,
  onSave,
  saving,
  setSaving,
}: {
  currentName: string;
  currentColor: string;
  currentTagline: string;
  onCancel: () => void;
  onSave: (patch: { name?: string; color?: string | null; tagline?: string | null }) => Promise<{ ok: boolean }>;
  saving: boolean;
  setSaving: (saving: boolean) => void;
}) {
  const tLedger = useTranslations('settings.ledgers');
  const tCommon = useTranslations('common');
  const [name, setName] = useState(currentName);
  const [color, setColor] = useState(currentColor);
  const [tagline, setTagline] = useState(currentTagline);
  const savingRef = useRef(false);

  const trimmedName = name.trim();
  const trimmedTagline = tagline.trim();
  const dirty =
    trimmedName !== currentName.trim() ||
    color !== currentColor ||
    trimmedTagline !== currentTagline.trim();
  const canSave = !!trimmedName && dirty;

  const onSubmit = async () => {
    if (!canSave || savingRef.current) return;
    const patch: { name?: string; color?: string | null; tagline?: string | null } = {};
    if (trimmedName !== currentName.trim()) patch.name = trimmedName;
    if (color !== currentColor) patch.color = color;
    if (trimmedTagline !== currentTagline.trim()) patch.tagline = trimmedTagline || null;
    savingRef.current = true;
    setSaving(true);
    try {
      await ownSave(() => onSave(patch));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{tLedger('editDialog.title')}</DialogTitle>
        <DialogDescription>
          {tLedger('editDialog.description')}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 py-2">
        <Field className="grid gap-1.5">
          <Label htmlFor="edit-ledger-name">{tLedger('editDialog.name')}</Label>
          <Input
            id="edit-ledger-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={40}
            autoFocus
          />
        </Field>
        <Field className="grid gap-1.5">
          <Label htmlFor="edit-ledger-color">{tLedger('editDialog.color')}</Label>
          <div className="flex items-center gap-2">
            <input
              id="edit-ledger-color"
              type="color"
              value={color}
              onChange={(e) => setColor(e.target.value)}
              className="border-border h-9 w-12 cursor-pointer rounded-md border bg-transparent"
            />
            <span className="text-muted-foreground text-[13px]">{color}</span>
          </div>
        </Field>
        <Field className="grid gap-1.5">
          <Label htmlFor="edit-ledger-tagline">{tLedger('editDialog.tagline')}</Label>
          <Input
            id="edit-ledger-tagline"
            value={tagline}
            onChange={(e) => setTagline(e.target.value)}
            placeholder={tLedger('editDialog.taglinePlaceholder')}
            maxLength={80}
          />
        </Field>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel} disabled={saving}>{tCommon('cancel')}</Button>
        <Button onClick={() => void onSubmit()} disabled={!canSave || saving}>{tCommon('save')}</Button>
      </DialogFooter>
    </>
  );
}

export function DeleteLedgerDialog({
  open,
  onOpenChange,
  ledgerName,
  accountCount,
  txnCount,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ledgerName: string;
  accountCount: number;
  txnCount: number;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {open && (
          <DeleteLedgerForm
            key={ledgerName}
            ledgerName={ledgerName}
            accountCount={accountCount}
            txnCount={txnCount}
            onCancel={() => onOpenChange(false)}
            onConfirm={onConfirm}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function DeleteLedgerForm({
  ledgerName,
  accountCount,
  txnCount,
  onCancel,
  onConfirm,
}: {
  ledgerName: string;
  accountCount: number;
  txnCount: number;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const tLedger = useTranslations('settings.ledgers');
  const tCommon = useTranslations('common');
  const [typed, setTyped] = useState('');
  const matches = typed.trim() === ledgerName;

  return (
    <>
      <DialogHeader>
        <DialogTitle className="text-destructive">{tLedger('deleteDialog.title', { name: ledgerName })}</DialogTitle>
        <DialogDescription>
          {tLedger('deleteDialog.description', { accounts: accountCount, txns: txnCount })}
        </DialogDescription>
      </DialogHeader>
      <Field className="grid gap-1.5 py-2">
        <Label htmlFor="delete-ledger-confirm">
          {tLedger('deleteDialog.typeToConfirm', { name: ledgerName })}
        </Label>
        <Input
          id="delete-ledger-confirm"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoFocus
          placeholder={ledgerName}
          spellCheck={false}
        />
      </Field>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>{tCommon('cancel')}</Button>
        <Button variant="destructive" onClick={onConfirm} disabled={!matches}>
          {tLedger('deleteDialog.confirmButton')}
        </Button>
      </DialogFooter>
    </>
  );
}
