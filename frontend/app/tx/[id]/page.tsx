'use client';

import { useParams, useRouter } from 'next/navigation';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { ScreenHeader } from '@/components/ui/screen-header';
import { TransactionDetail } from '@/components/transaction-detail';

export default function TxDetailPage() {
  const params = useParams();
  const router = useRouter();
  const txId = params.id as string;

  return (
    <MobilePage header={<ScreenHeader title="" back backHref="/activity" />}>
      <PageBody className="mx-auto max-w-xl pb-16">
        <TransactionDetail txId={txId} onDeleted={() => router.back()} />
      </PageBody>
    </MobilePage>
  );
}
