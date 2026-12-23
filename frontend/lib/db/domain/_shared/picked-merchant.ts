// What a form's merchant picker asks for, done in the same write as the transaction
// it was picked for: a new name joins the merchants, a picked unverified one is
// verified. So neither is left behind when the transaction is refused.
import type { Exec } from '../../core/repo';
import { createCounterparty, resolveCounterpartyIdByName, verifyCounterparty } from '../counterparties/queries';
import { newId } from '@/shared/ids';

export interface PickedMerchant {
  /** Add the merchant's name to the merchants, if it isn't one yet. */
  createMerchant?: boolean;
  /** Mark this merchant verified: the person picked it. */
  verifyMerchantId?: string;
}

export async function keepPickedMerchant(exec: Exec, name: string | undefined, picked: PickedMerchant): Promise<void> {
  const trimmed = name?.trim();
  if (picked.createMerchant && trimmed && !(await resolveCounterpartyIdByName(exec, trimmed))) {
    await createCounterparty(exec, { id: newId('cp'), name: trimmed });
  }
  if (picked.verifyMerchantId) await verifyCounterparty(exec, picked.verifyMerchantId);
}
