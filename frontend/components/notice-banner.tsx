'use client';

import { useEffect, useRef, type ComponentProps } from 'react';
import { NOTICE_HEIGHT_VAR } from '@/components/shell-metrics';
import { cn } from '@/lib/utils';

/** Along the top of the window. It says how tall it is, and the shell, a phone's page
 *  header, a form and the toasts start below it: the first controls of a page are what it
 *  is there for. On a phone with a notch it also covers the room those headers leave for
 *  the notch, so that part isn't counted. */
export function NoticeBanner({ className, children, ...props }: ComponentProps<'div'>) {
  const ref = useRef<HTMLDivElement>(null);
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
    <div role="alert" className={cn('bg-card fixed inset-x-0 top-0 z-50 pt-[env(safe-area-inset-top)] shadow-sm', className)} {...props}>
      <div ref={ref} className="border-warning border-b px-5 py-3">{children}</div>
    </div>
  );
}
