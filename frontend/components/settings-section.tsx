import type { ReactNode } from 'react';
import type { LucideIcon } from '@/components/icons';
import { ListCard, ListRow } from '@/components/ui/list-card';
import { SectionHeader } from '@/components/ui/section-header';
import { cn } from '@/lib/utils';

/** A titled card of settings rows, with an optional explanation under it. */
export function SettingsSection({
  title,
  hint,
  className,
  children,
}: {
  title?: ReactNode;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn('mb-6', className)}>
      {title != null && <SectionHeader title={title} />}
      <ListCard>{children}</ListCard>
      {hint && <p className="text-muted-foreground mt-2 px-4 text-[13px] leading-snug">{hint}</p>}
    </section>
  );
}

/** One setting: icon, name, and its control at the end of the row. `hint`
 *  explains that one setting; the section's own hint is for all of them. */
export function SettingsRow({
  icon: Icon,
  label,
  hint,
  children,
}: {
  icon?: LucideIcon;
  label: ReactNode;
  hint?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <ListRow
      // The narrowest phones need the room to keep a name's words whole.
      className="max-[379px]:gap-2"
      leading={Icon && (
        <span aria-hidden className="text-primary flex w-6 shrink-0 justify-center">
          <Icon size={19} strokeWidth={1.9} />
        </span>
      )}
      // Names wrap rather than being cut: the control beside them can be wide.
      title={<span className="wrap-break-word whitespace-normal">{label}</span>}
      subtitle={hint && <span className="whitespace-normal">{hint}</span>}
      trailing={children}
    />
  );
}
