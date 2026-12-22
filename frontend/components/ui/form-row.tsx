'use client';

import { isValidElement, useId, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { Chev, type LucideIcon } from '@/components/icons';
import { ListCard } from '@/components/ui/list-card';
import { cn } from '@/lib/utils';

// The rows every form is made of: an icon in its field's colour, a small label
// over the value, one control at the end. Put them in a FormCard, one card per
// group of fields; the card draws the dividers.

/** What a row's icon stands for, as on iOS (`FieldGlyph`). */
export type FormTone = 'account' | 'amount' | 'date' | 'category' | 'merchant' | 'tags' | 'receipt' | 'plain';

const TONE: Record<FormTone, string> = {
  account: 'text-chart-4',
  amount: 'text-success',
  date: 'text-negative',
  category: 'text-warning',
  merchant: 'text-chart-5',
  tags: 'text-primary',
  receipt: 'text-chart-4',
  plain: 'text-muted-foreground',
};

/** A card of form rows. */
export function FormCard(props: ComponentProps<typeof ListCard>) {
  return <ListCard {...props} />;
}

// The ring follows the card's corners at its first and last row.
const ROW = 'first:rounded-t-xl last:rounded-b-xl has-[:focus-visible]:ring-ring/60 flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset';
const LABEL = 'text-muted-foreground block truncate text-[12px] leading-4';
/** 16px on a phone: iOS Safari zooms the page into anything smaller. */
export const FORM_INPUT = 'placeholder:text-muted-foreground w-full min-w-0 bg-transparent text-base leading-6 outline-none disabled:opacity-60 md:text-[15px]';

function RowIcon({ icon: Icon, tone }: { icon: LucideIcon | ReactElement; tone: FormTone }) {
  return isValidElement(Icon) ? Icon : (
    <span aria-hidden className={cn('flex w-6 shrink-0 justify-center', TONE[tone])}>
      <Icon size={19} strokeWidth={1.9} />
    </span>
  );
}

/** The line under a value: a hint, or what is wrong with it. */
export function RowNote({ id, tone = 'hint', children }: { id?: string; tone?: 'hint' | 'warning' | 'error'; children: ReactNode }) {
  return (
    <span
      id={id}
      role={tone === 'error' ? 'alert' : undefined}
      className={cn('block text-[12px] leading-4', tone === 'hint' ? 'text-muted-foreground' : tone === 'warning' ? 'text-warning' : 'text-destructive')}
    >
      {children}
    </span>
  );
}

export interface FormRowProps {
  /** An icon, drawn in the tone's colour, or a glyph with a colour of its own. */
  icon: LucideIcon | ReactElement;
  tone?: FormTone;
  label: ReactNode;
  /** The field the label names. */
  htmlFor?: string;
  children?: ReactNode;
  /** A line under the value. */
  note?: ReactNode;
  trailing?: ReactNode;
  className?: string;
}

/** Any row: a value that is only shown, or a control of your own. */
export function FormRow({ icon, tone = 'plain', label, htmlFor, children, note, trailing, className }: FormRowProps) {
  const Label = htmlFor ? 'label' : 'span';
  return (
    <div className={cn(ROW, className)}>
      <RowIcon icon={icon} tone={tone} />
      <div className="min-w-0 flex-1">
        <Label htmlFor={htmlFor} className={LABEL}>{label}</Label>
        <div className="text-[15px] leading-6 break-words">{children}</div>
        {note}
      </div>
      {trailing}
    </div>
  );
}

/** A row whose control says the value itself: a switch, a segmented control. */
export function FormControlRow({ icon, tone = 'plain', label, control }: Pick<FormRowProps, 'icon' | 'tone' | 'label'> & { control: ReactNode }) {
  return (
    <div className={ROW}>
      <RowIcon icon={icon} tone={tone} />
      <span className="min-w-0 flex-1 text-[15px]">{label}</span>
      {control}
    </div>
  );
}

/** A row that opens a picker. `value` empty shows the placeholder. */
export function FormPickRow({
  icon, tone = 'plain', label, value, placeholder, note, trailing, className, ...props
}: Omit<ComponentProps<'button'>, 'value'> & Pick<FormRowProps, 'icon' | 'tone' | 'label' | 'note' | 'trailing'> & {
  value?: ReactNode;
  placeholder?: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      className={cn(ROW, 'hover:bg-muted/50 focus-visible:ring-ring/60 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent', className)}
      {...props}
    >
      <RowIcon icon={icon} tone={tone} />
      <span className="min-w-0 flex-1">
        <span className={LABEL}>{label}</span>
        <span className={cn('block text-[15px] leading-6 break-words', !value && 'text-muted-foreground')}>{value || placeholder}</span>
        {note}
      </span>
      {trailing}
      <Chev size={16} aria-hidden className="text-muted-foreground shrink-0" />
    </button>
  );
}

/** A row with one text field. */
export function FormTextRow({
  icon, tone, label, note, error, trailing, className, id, ...props
}: ComponentProps<'input'> & Pick<FormRowProps, 'icon' | 'tone' | 'label' | 'note' | 'trailing'> & { error?: ReactNode }) {
  const own = useId();
  const inputId = id ?? own;
  const noteId = `${inputId}-note`;
  return (
    <FormRow
      icon={icon}
      tone={tone}
      label={label}
      htmlFor={inputId}
      trailing={trailing}
      className={className}
      note={error ? <RowNote id={noteId} tone="error">{error}</RowNote> : note}
    >
      <input
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? noteId : undefined}
        className={FORM_INPUT}
        {...props}
      />
    </FormRow>
  );
}

/** A row that does something: split, refund, delete. */
export function FormActionRow({
  icon: Icon, tone = 'default', children, className, ...props
}: ComponentProps<'button'> & { icon: LucideIcon; tone?: 'default' | 'destructive' }) {
  return (
    <button
      type="button"
      className={cn(
        'hover:bg-muted/50 focus-visible:ring-ring/60 flex min-h-12 first:rounded-t-xl last:rounded-b-xl w-full cursor-pointer items-center gap-3 px-4 py-2 text-left text-[15px] outline-none focus-visible:ring-2 focus-visible:ring-inset disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent',
        tone === 'destructive' && 'text-destructive',
        className,
      )}
      {...props}
    >
      <span aria-hidden className={cn('flex w-6 shrink-0 justify-center', tone !== 'destructive' && 'text-muted-foreground')}><Icon size={18} strokeWidth={1.9} /></span>
      <span className="min-w-0 flex-1">{children}</span>
    </button>
  );
}
