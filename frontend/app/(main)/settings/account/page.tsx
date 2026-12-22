import { redirect } from 'next/navigation';

// Settings used to be two tabs, Account and Ledger; its pages have addresses of their
// own now. Old links land on the list.
export default function AccountSettingsPage() {
  redirect('/settings');
}
