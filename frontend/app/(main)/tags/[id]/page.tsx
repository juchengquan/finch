'use client';

import { useParams } from 'next/navigation';
import { FiledPage } from '@/components/filed-page';
import { useFollowLedger } from '@/components/use-follow-ledger';
import { useFinanceStore } from '@/lib/store';

export default function TagPage() {
  const { id } = useParams<{ id: string }>();
  const tag = useFinanceStore((s) => s.tags.find((t) => t.id === id));
  const ready = useFollowLedger(tag, '/tags');
  return <FiledPage kind="tag" id={id} name={tag?.name} ready={ready} />;
}
