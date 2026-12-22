// frontend/components/ui/apr-vs-may.tsx — extracted from
// components/AprVsMay.tsx (34 lines; PR 4). One-off comparison
// card showing the percent change between two periods (originally
// April vs May). The filename drops the "AprVsMay" codename; the
// data shape is generic.
'use client';

import { useMoney } from '@/components/use-money';
import { cn } from '@/lib/utils';

interface AprVsMayProps {
  data: {
    name: string;
    a: number;
    b: number;
    d: number;
  }[];
}

export function AprVsMay({ data }: AprVsMayProps) {
  const { short } = useMoney();

  return (
    <div>
      {data.map((c) => (
        <div key={c.name} className="border-border flex items-center border-t py-2.5 last:pb-0">
          <div className="flex-1 text-sm">{c.name}</div>
          <div className="text-muted-foreground mr-3.5 text-[13px] tabular-nums">
            {short(c.a)} → {short(c.b)}
          </div>
          <div className={cn('text-[13px] font-semibold tabular-nums', c.d < 0 ? 'text-success' : 'text-destructive')}>
            {c.d > 0 ? '+' : ''}
            {c.d}%
          </div>
        </div>
      ))}
    </div>
  );
}
