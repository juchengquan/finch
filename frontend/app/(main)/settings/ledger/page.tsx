import { redirect } from 'next/navigation';

// The old Ledger tab was about the active ledger, which only the browser knows; the
// list of ledgers marks it.
export default function LedgerSettingsPage() {
  redirect('/settings/ledgers');
}
