import axios from 'axios';
import { installSignedResponses } from '@/api/signedResponses';

/**
 * gero-backend's DripDropz proxy. The partner app id and token live on the server; the wallet
 * sends only the stake address, the token ids it chose and the legal acceptance. Every answer is
 * parsed by `dripdropzModel.ts` before anything is shown or paid.
 */
const client = axios.create({
  baseURL: `${import.meta.env['VITE_BACKEND_URL'] ?? ''}/api/dripdropz`,
  timeout: 30_000,
  headers: { 'Content-Type': 'application/json' },
  // Every status is an answer here: 202 means a claim is open, 4xx carries DripDropz's reason.
  validateStatus: () => true,
});
installSignedResponses(client, 'gero-backend');

export interface DripResponse {
  status: number;
  body: unknown;
}

async function call(request: Promise<{ status: number; data: unknown }>): Promise<DripResponse> {
  const response = await request;
  return { status: response.status, body: response.data };
}

export const dripdropzApi = {
  check: (stakeAddress: string): Promise<DripResponse> =>
    call(client.post('/check', { address: stakeAddress })),
  claim: (stakeAddress: string, tokenIds: string[]): Promise<DripResponse> =>
    call(client.post('/claim', { address: stakeAddress, tokenIds, agreeLegalDocs: true })),
  status: (claimUuid: string): Promise<DripResponse> =>
    call(client.get(`/status/${encodeURIComponent(claimUuid)}`)),
};
