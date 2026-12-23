'use client';

import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { AddExpenseForm, type AddStart } from '@/components/add-expense-form';
import { FormSheet } from '@/components/form-sheet';
import { useLeaveGuard } from '@/components/use-leave-guard';

interface AddExpenseValue {
  /** Open the form that adds a transaction, as spending unless told otherwise. */
  openAddExpense: (start?: AddStart) => void;
}

const AddExpenseContext = createContext<AddExpenseValue | null>(null);

export function useAddExpense(): AddExpenseValue {
  const ctx = useContext(AddExpenseContext);
  if (!ctx) throw new Error('useAddExpense must be used within AddExpenseDialogProvider');
  return ctx;
}

/** Open the form from the + that is on every page. On an account's page it starts on
 *  that account. */
export function useAddFromHere(): () => void {
  const { openAddExpense } = useAddExpense();
  const [, section, id] = usePathname().split('/');
  const accountId = section === 'accounts' ? id : undefined;
  return useCallback(() => openAddExpense({ accountId }), [openAddExpense, accountId]);
}

export function AddExpenseDialogProvider({ children }: { children: React.ReactNode }) {
  const t = useTranslations('add');
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState<AddStart>();

  const openAddExpense = useCallback((from?: AddStart) => {
    setStart(from);
    setOpen(true);
  }, []);
  const close = useCallback(() => setOpen(false), []);
  const { leave, prompt, onWork } = useLeaveGuard({ open, onLeave: close });
  const value = useMemo(() => ({ openAddExpense }), [openAddExpense]);

  return (
    <AddExpenseContext.Provider value={value}>
      {children}
      <FormSheet open={open} onLeave={leave} title={t('title')}>
        {/* Only while open, so it starts blank each time. */}
        {open && <AddExpenseForm start={start} leave={leave} onDone={close} onWork={onWork} />}
        {prompt}
      </FormSheet>
    </AddExpenseContext.Provider>
  );
}
