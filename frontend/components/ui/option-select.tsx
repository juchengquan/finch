'use client';

import type { ReactNode } from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

export interface SelectOption<T extends string = string> {
  id: T;
  label: ReactNode;
}

interface OptionSelectProps<T extends string> {
  value: T | '';
  onChange: (value: T) => void;
  /** Plain strings name themselves. */
  options: readonly (T | SelectOption<T>)[];
  /** Shown while `value` is none of the options. */
  placeholder?: string;
  /** What the closed box says, when that isn't the option's own label. */
  shown?: ReactNode;
  size?: 'sm' | 'default';
  /** Of the box: its width and height. */
  className?: string;
  id?: string;
  disabled?: boolean;
  'aria-label'?: string;
}

/** Pick one of a short list. A list worth searching is a SearchPicker. */
export function OptionSelect<T extends string>({
  value, onChange, options, placeholder, shown, size, className, id, disabled, 'aria-label': ariaLabel,
}: OptionSelectProps<T>) {
  const items = options.map((o) => (typeof o === 'string' ? { value: o, label: o } : { value: o.id, label: o.label }));
  return (
    <Select value={value} onValueChange={(next) => onChange(next as T)} items={items} disabled={disabled}>
      <SelectTrigger id={id} size={size} className={className} aria-label={ariaLabel}>
        <SelectValue placeholder={placeholder}>{shown}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
