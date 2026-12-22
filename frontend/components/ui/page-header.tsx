// frontend/components/ui/page-header.tsx
// The figure a page or card leads with: a quiet label, one large value, and an
// optional line under it. The page's own title is ScreenHeader (phones) and the
// top bar (desktop).

import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface PageHeaderProps {
  label: ReactNode;
  value: ReactNode;
  sublabel?: ReactNode;
  className?: string;
}

export function PageHeader({ label, value, sublabel, className }: PageHeaderProps) {
  return (
    <div className={cn('mb-4', className)}>
      <div className="text-muted-foreground text-[13px]">{label}</div>
      <div className="text-foreground mt-1 text-4xl leading-none font-semibold tracking-tight tabular-nums">{value}</div>
      {sublabel && <div className="text-muted-foreground mt-1.5 text-[13px]">{sublabel}</div>}
    </div>
  );
}
