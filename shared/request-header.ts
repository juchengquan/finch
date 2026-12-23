/** The header every state-changing request to /api carries. The screens set it
 *  (lib/api-client.ts) and the server refuses a request without it: why is in
 *  backend/api-guard.ts. */
export const API_REQUEST_HEADER = 'x-finch-request';
