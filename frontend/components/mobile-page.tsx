'use client';

import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

interface MobilePageProps {
  children: React.ReactNode;
  header?: React.ReactNode;
}

/** A page: its phone header (ScreenHeader), then its content. */
export function MobilePage({ children, header }: MobilePageProps) {
  return (
    <>
      {header}
      {children}
    </>
  );
}

/**
 * The page's content column, with the one side margin: 16px on a phone, in line
 * with the large title; 32px on desktop, in line with the top bar. The shell
 * keeps the end of the page clear of the tab bar and the floating +.
 */
export function PageBody({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('px-4 pb-4 md:px-8', className)} {...props} />;
}
