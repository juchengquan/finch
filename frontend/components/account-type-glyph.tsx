import { Banknote, CircleDashed, Coins, CreditCard, Landmark, TrendingUp, type LucideIcon } from '@/components/icons';
import { cn } from '@/lib/utils';

// Symbol and colour per account type, as on iOS (`AccountTypeIcon`,
// `AccountTypeColor` in Icons.swift).
const TYPE: Record<string, [LucideIcon, string]> = {
  savings: [Landmark, 'text-chart-4'],
  credit_card: [CreditCard, 'text-muted-foreground'],
  investment: [TrendingUp, 'text-chart-5'],
  cash: [Banknote, 'text-success'],
  fx: [Coins, 'text-warning'],
  virtual: [CircleDashed, 'text-muted-foreground'],
};

/** The leading glyph of an account row. */
export function AccountTypeGlyph({ type, className }: { type: string; className?: string }) {
  const [Icon, color] = TYPE[type] ?? TYPE.cash;
  return (
    <span aria-hidden className={cn('flex w-6 shrink-0 justify-center', color, className)}>
      <Icon size={20} strokeWidth={1.9} />
    </span>
  );
}
