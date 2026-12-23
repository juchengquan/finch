import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';

export interface CheckListItem {
  id: string;
  label: string;
  /** Quiet text after the label (e.g. a category's path). */
  hint?: string;
}

/** A short scrolling list to tick rows in. */
export function CheckList({ label, items, checked, onToggle, isDisabled, emptyText }: {
  /** Names the list for screen readers. */
  label: string;
  items: readonly CheckListItem[];
  checked: ReadonlySet<string>;
  onToggle: (id: string) => void;
  isDisabled?: (id: string) => boolean;
  emptyText?: string;
}) {
  return (
    <div role="group" aria-label={label} className="border-border max-h-52 overflow-y-auto overscroll-contain rounded-lg border">
      {items.length === 0 && emptyText && <div className="text-muted-foreground px-3 py-2 text-sm">{emptyText}</div>}
      {items.map(({ id, label: name, hint }) => {
        const disabled = isDisabled?.(id) ?? false;
        return (
          <label
            key={id}
            className={cn('flex min-h-10 items-center gap-2.5 px-3 py-2 text-sm', disabled ? 'cursor-not-allowed opacity-50' : 'hover:bg-secondary/50 cursor-pointer')}
          >
            <Checkbox checked={checked.has(id)} disabled={disabled} onCheckedChange={() => onToggle(id)} className="data-disabled:opacity-100" />
            <span className="min-w-0 flex-1 truncate">{name}</span>
            {hint && <span className="text-muted-foreground truncate text-xs">{hint}</span>}
          </label>
        );
      })}
    </div>
  );
}
