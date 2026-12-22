'use client';

import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AddExpenseForm, type AddType } from '@/components/add-expense-form';
import { FormSheet } from '@/components/form-sheet';
import { useLeaveGuard } from '@/components/use-leave-guard';

interface AddExpenseValue {
  /** Open the form that adds a transaction, as spending unless told otherwise. */
  openAddExpense: (type?: AddType) => void;
}

const AddExpenseContext = createContext<AddExpenseValue | null>(null);

export function useAddExpense(): AddExpenseValue {
  const ctx = useContext(AddExpenseContext);
  if (!ctx) throw new Error('useAddExpense must be used within AddExpenseDialogProvider');
  return ctx;
}

export function AddExpenseDialogProvider({ children }: { children: React.ReactNode }) {
  const t = useTranslations('add');
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<AddType>('expense');

  const openAddExpense = useCallback((as: AddType = 'expense') => {
    setType(as);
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
        {open && <AddExpenseForm initialType={type} leave={leave} onDone={close} onWork={onWork} />}
        {prompt}
      </FormSheet>
    </AddExpenseContext.Provider>
  );
}
