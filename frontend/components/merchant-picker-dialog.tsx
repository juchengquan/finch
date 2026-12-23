'use client';

import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { MerchantPicker } from '@/components/form-pickers';
import { useFinanceStore } from '@/lib/store';

/** Resolution the picker returns to the caller. Mirrors the `confirmPendingWithMatch`
 *  action's accepted shapes, so the caller can pipe the result straight through. */
export type MerchantResolution =
  | { kind: 'existing'; id: string; name: string }
  | { kind: 'new'; name: string };

interface MerchantPickerValue {
  /** Open the merchant picker over a list of pending rows. `seedQuery` pre-fills the
   *  search box (the raw bank string). The caller receives what was picked, or null.
   *  A form uses `MerchantRow` instead, which writes nothing by itself. */
  openMerchantPicker: (
    seedQuery?: string,
    onResolve?: (resolution: MerchantResolution | null) => void,
  ) => void;
}

const MerchantPickerContext = createContext<MerchantPickerValue | null>(null);

export function useMerchantPicker(): MerchantPickerValue {
  const ctx = useContext(MerchantPickerContext);
  if (!ctx) throw new Error('useMerchantPicker must be used within MerchantPickerDialogProvider');
  return ctx;
}

export function MerchantPickerDialogProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const waiting = useRef<((r: MerchantResolution | null) => void) | undefined>(undefined);
  const verifyCounterparty = useFinanceStore((s) => s.verifyCounterparty);
  const t = useTranslations('merchantPicker');

  const openMerchantPicker = useCallback<MerchantPickerValue['openMerchantPicker']>((seedQuery = '', onResolve) => {
    setQuery(seedQuery);
    waiting.current = onResolve;
    setOpen(true);
  }, []);
  /** Answer the caller, once. */
  const answer = (resolution: MerchantResolution | null) => {
    waiting.current?.(resolution);
    waiting.current = undefined;
  };
  const value = useMemo(() => ({ openMerchantPicker }), [openMerchantPicker]);

  return (
    <MerchantPickerContext.Provider value={value}>
      {children}
      <MerchantPicker
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) answer(null);
        }}
        initialQuery={query}
        onPick={(m) => {
          if (!('id' in m)) return answer({ kind: 'new', name: m.name });
          // Picking an unverified row verifies it: the user just committed to it.
          if (!m.verified) {
            // Said only once the server has done it; a refusal is the store's to tell.
            void verifyCounterparty(m.id).then((res) => {
              if (res.ok) toast.success(t('verifiedToast', { name: m.name }));
            });
          }
          answer({ kind: 'existing', id: m.id, name: m.name });
        }}
      />
    </MerchantPickerContext.Provider>
  );
}
