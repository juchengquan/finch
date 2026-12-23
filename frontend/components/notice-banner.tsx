'use client';

import { useEffect, useRef, type ComponentProps } from 'react';
import { NOTICE_HEIGHT_VAR } from '@/components/shell-metrics';
import { cn } from '@/lib/utils';

/** Along the top of the window. It says how tall it is, and the shell, a phone's page
 *  header, a form and the toasts start below it: the first controls of a page are what it
 *  is there for. On a phone with a notch it also covers the room those headers leave for
 *  the notch, so that part isn't counted. */
export function NoticeBanner({ className, children, ...props }: ComponentProps<'div'>) {
  const root = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Base UI marks everything outside an open modal dialog `aria-hidden` and
    // `data-base-ui-inert`. The notice stands on <body> so it stays above dialogs, and has
    // to stay readable there; the dialog's focus trap keeps Tab inside its form.
    const el = root.current!;
    const visible = () => {
      el.removeAttribute('aria-hidden');
      el.removeAttribute('data-base-ui-inert');
    };
    visible();
    const observer = new MutationObserver(visible);
    observer.observe(el, { attributes: true, attributeFilter: ['aria-hidden', 'data-base-ui-inert'] });
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const el = ref.current!;
    const rootStyle = document.documentElement.style;
    const publish = () => rootStyle.setProperty(NOTICE_HEIGHT_VAR, `${el.offsetHeight}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(el);
    return () => {
      observer.disconnect();
      rootStyle.removeProperty(NOTICE_HEIGHT_VAR);
    };
  }, []);
  return (
    <div ref={root} role="alert" className={cn('bg-card fixed inset-x-0 top-0 z-50 pt-[env(safe-area-inset-top)] shadow-sm', className)} {...props}>
      <div ref={ref} className="border-warning border-b px-5 py-3">{children}</div>
    </div>
  );
}
