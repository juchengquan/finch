'use client';

import { useParams } from 'next/navigation';
import { FiledPage } from '@/components/filed-page';
import { useFollowLedger } from '@/components/use-follow-ledger';
import { useFinanceStore } from '@/lib/store';

export default function CategoryPage() {
  const { id } = useParams<{ id: string }>();
  const category = useFinanceStore((s) => s.categories.find((c) => c.id === id));
  const ready = useFollowLedger(category, '/categories');
  return <FiledPage kind="category" id={id} name={category?.name} ready={ready} />;
}
