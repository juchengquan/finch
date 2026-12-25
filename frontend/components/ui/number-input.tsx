'use client';

import { useState, type ChangeEvent, type ComponentProps } from 'react';
import { Input } from '@/components/ui/input';
import { numberSigns } from '@/lib/number-text';

export interface TypedNumberProps {
  /** The number as text, with a point: what `read` made of what was typed. */
  value: string;
  onValue: (value: string) => void;
  /** What the typed text means: `cleanAmount`, `cleanBalance` or `cleanDecimal`
   *  (lib/number-text.ts). */
  read: (typed: string) => string;
}

/** For a field that takes a number with a comma in it. The form holds what the number means;
 *  the field goes on showing what was typed, since "1,23" may yet become "1,234". */
export function useTypedNumber({ value, onValue, read }: TypedNumberProps) {
  const [typed, setTyped] = useState(value);
  return {
    // The form can put in another figure: a converted amount, the rest of a split.
    value: read(typed) === value ? typed : value,
    onChange: (e: ChangeEvent<HTMLInputElement>) => {
      const meant = read(e.target.value);
      const signs = numberSigns(e.target.value);
      // Without a comma the field shows exactly what it takes.
      setTyped(signs.includes(',') ? (meant.startsWith('-') ? '-' : '') + signs : meant);
      onValue(meant);
    },
  };
}

/** An `Input` for a number. Not `type="number"`: Chrome drops a comma typed into one. */
export function NumberInput({ value, onValue, read, ...props }: Omit<ComponentProps<typeof Input>, 'value' | 'onChange' | 'type'> & TypedNumberProps) {
  return <Input inputMode="decimal" autoComplete="off" {...props} {...useTypedNumber({ value, onValue, read })} />;
}
