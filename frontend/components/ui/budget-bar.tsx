import { cn } from '@/lib/utils';
import type { BudgetTone } from '@/lib/budgets/summary';

const TONE: Record<BudgetTone, string> = {
  success: 'bg-success',
  warning: 'bg-(--warning-bar)',
  destructive: 'bg-destructive',
};

/** What goes past a budget: striped, so it is not told by colour alone. */
export const OVER_STRIPES =
  'bg-[repeating-linear-gradient(135deg,var(--destructive)_0_3px,color-mix(in_oklab,var(--destructive)_35%,var(--card))_3px_6px)]';

/**
 * How much of a budget is used. Within it, the bar is the budget. Over it, the bar is
 * what was used: a mark stands where the budget ended and the rest is striped, so
 * 105% and 300% look different.
 *
 * Decorative: whatever it shows must be said in text beside it.
 */
export function BudgetBar({
  used,
  base,
  over,
  tone,
  className,
}: {
  used: number;
  base: number;
  /** Past the limit. An income goal past its target isn't: its bar is just full. */
  over: boolean;
  tone: BudgetTone;
  /** The height, e.g. `h-2`. */
  className?: string;
}) {
  const whole = over ? used : base;
  const filled = whole > 0 ? Math.min(1, Math.max(0, (over ? base : used) / whole)) * 100 : 0;
  return (
    <div aria-hidden data-slot="budget-bar" data-over={over || undefined} className={cn('relative h-1.5', className)}>
      <div className="bg-secondary flex h-full overflow-hidden rounded-full">
        <div className={cn('h-full shrink-0', TONE[tone], !over && 'rounded-full')} style={{ width: `${filled}%` }} />
        {over && <div className={cn('h-full flex-1', OVER_STRIPES)} />}
      </div>
      {over && (
        <span className="bg-foreground ring-card absolute -inset-y-[3px] w-0.5 -translate-x-1/2 rounded-full ring-1" style={{ left: `${filled}%` }} />
      )}
    </div>
  );
}
