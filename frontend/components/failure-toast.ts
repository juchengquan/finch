import { toast } from 'sonner';
import { isOutdated } from '@/lib/outdated';

/** `toast.error` for a request that failed. Silent when that is because finch was updated:
 *  components/update-notice.tsx says so, once for all of them. */
export function failureToast(error: unknown, ...say: Parameters<typeof toast.error>): void {
  if (!isOutdated(error)) toast.error(...say);
}
