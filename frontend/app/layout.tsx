import type { Metadata, Viewport } from 'next';
import { Geist } from 'next/font/google';
import './globals.css';
import { ThemeProvider } from '@/components/theme-provider';
import { I18nProvider } from '@/components/i18n-provider';
import { LedgerProvider } from '@/components/ledger-provider';
import { StoreHydration } from '@/components/store-hydration';
import { UpdateNotice } from '@/components/update-notice';
import { ReachNotice } from '@/components/reach-notice';
import { RatesOnOpen } from '@/components/rates-on-open';
import { SqliteBackupProvider } from '@/components/sqlite-backup-provider';
import { TransactionDialogProvider } from '@/components/transaction-dialog';
import { AddExpenseDialogProvider } from '@/components/add-expense-dialog';
import { MerchantPickerDialogProvider } from '@/components/merchant-picker-dialog';
import { CommandPaletteProvider } from '@/components/command-palette';
import { Toaster } from '@/components/ui/sonner';
import { BASE_PATH } from '@/shared/base-path';
import { SIDEBAR_SCRIPT } from '@/lib/sidebar-state';

// The variable font (no `weight` list): one file covers every weight. Geist has
// no italic, so nothing in the app asks for one.
const geist = Geist({
  subsets: ['latin'],
  variable: '--font-geist',
});

export const metadata: Metadata = {
  title: 'Finch · Money for grown-ups',
  description: 'Personal expense tracker with multi-currency support',
  manifest: '/manifest.webmanifest',
  // An iOS home-screen launch without Safari's chrome (see app/manifest.ts).
  // Without `capable` iOS opens the page in a browser view with its bars.
  appleWebApp: { capable: true, title: 'Finch', statusBarStyle: 'default' },
  // The metadata icon paths are not base-path-prefixed by Next (the manifest
  // link is), so they carry it themselves.
  icons: {
    icon: `${BASE_PATH}/icon.svg`,
    apple: `${BASE_PATH}/apple-touch-icon.png`,
  },
  other: { 'apple-mobile-web-app-capable': 'yes' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  // `cover` lets the page use the whole screen, so the shell's
  // env(safe-area-inset-*) padding (top header, bottom tab bar) is non-zero on
  // a notched phone and in a standalone launch. Without it those insets are 0.
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#faf9f5' },
    { media: '(prefers-color-scheme: dark)', color: '#262624' },
  ],
  // Shrink the layout viewport when the on-screen keyboard appears so that
  // `dvh` / `vh` measurements exclude it. Without this, the add-expense bottom
  // sheet (h-[92dvh]) keeps its full pre-keyboard height on iOS, hiding the
  // submit button behind the keyboard.
  interactiveWidget: 'resizes-content',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      data-scroll-behavior="smooth"
      suppressHydrationWarning
      className={geist.variable}
    >
      <body className="min-h-screen font-sans antialiased">
        {/* Before anything is painted (lib/sidebar-state.ts). */}
        <script dangerouslySetInnerHTML={{ __html: SIDEBAR_SCRIPT }} />
        {/* Base UI portal root: an isolated stacking context so popups always
            paint above the page (quick start). */}
        <div className="isolate">
          <ThemeProvider attribute="class" defaultTheme="light" enableSystem disableTransitionOnChange>
            <I18nProvider>
            <LedgerProvider>
              <StoreHydration />
              <ReachNotice />
              <UpdateNotice />
              <RatesOnOpen />
              <SqliteBackupProvider>
                <MerchantPickerDialogProvider>
                  {/* Outside: a transaction can be opened as a copy in the add form. */}
                  <AddExpenseDialogProvider>
                    <TransactionDialogProvider>
                      <CommandPaletteProvider>
                        {children}
                        <Toaster />
                      </CommandPaletteProvider>
                    </TransactionDialogProvider>
                  </AddExpenseDialogProvider>
                </MerchantPickerDialogProvider>
              </SqliteBackupProvider>
            </LedgerProvider>
            </I18nProvider>
          </ThemeProvider>
        </div>
      </body>
    </html>
  );
}
