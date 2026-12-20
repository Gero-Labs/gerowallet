import axios from 'axios';
import { toNexusNetwork } from '@/api/nexus-tx-api';
import { installSignedResponses } from './signedResponses';

/**
 * Gero Drops: claimable GERO per stake address, a claim build and the treasury co-sign, through
 * gero-backend's Nexus proxy (VITE_NEXUS_URL -> <backend>/api/nexus). Every answer is read
 * strictly: a payload that is not exactly the documented shape throws `BAD_RESPONSE`, and the
 * server's own text is never put in an error (only its `errorCode`, matched against a closed list).
 */

export const DROPS_ERROR_CODES = [
  'NOTHING_TO_CLAIM',
  'TOO_MANY_PROJECTS',
  'INSUFFICIENT_FUNDS',
  'BAD_INPUT',
  'TREASURY_BUSY',
  'INPUT_IN_USE',
  'CLAIM_UNKNOWN',
  'CLAIM_EXPIRED',
  'BAD_WITNESS',
  'UNAVAILABLE',
  'RATE_LIMITED',
  'BAD_RESPONSE',
] as const;
export type DropsErrorCode = (typeof DROPS_ERROR_CODES)[number];

export class DropsApiError extends Error {
  readonly code: DropsErrorCode;
  constructor(code: DropsErrorCode) {
    super(`Drops request failed: ${code}`);
    this.name = 'DropsApiError';
    this.code = code;
  }
}

export interface DropEpoch {
  epoch: number;
  amount: bigint;
  expiresAfterEpoch: number;
}

export interface DropProject {
  projectId: number;
  name: string;
  policyId: string;
  assetNameHex: string;
  decimals: number;
  total: bigint;
  epochs: DropEpoch[];
}

export interface DropBalances {
  projects: DropProject[];
  claimFeeLovelace: number;
}

export interface DropClaimRequest {
  stakeAddress: string;
  projectIds: number[];
  changeAddress: string;
  feeInputs: { txHash: string; outputIndex: number }[];
}

export interface DropClaimBuilt {
  claimId: string;
  txCbor: string;
  txHash: string;
  estimatedFee: number;
  claimFeeLovelace: number;
  /** Where Gero's fee goes; null only when the quoted fee is exactly 0 (no fee output then). */
  feeAddress: string | null;
  tokens: { policyId: string; assetNameHex: string; amount: bigint }[];
  requiredSigner: string;
  ttlSlot: number;
}

const client = axios.create({
  baseURL: import.meta.env['VITE_NEXUS_URL'],
  timeout: 30_000,
  headers: { 'Content-Type': 'application/json' },
});
// gero-backend signs /api/nexus/api/drops/ (build-time mode; off by default).
installSignedResponses(client, 'gero-backend');

const HEX56 = /^[0-9a-f]{56}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const HEX_EVEN = /^(?:[0-9a-f]{2})+$/;
const ASSET_NAME = /^(?:[0-9a-f]{2}){0,32}$/;
const DECIMAL = /^[0-9]+$/;
const BAD = () => new DropsApiError('BAD_RESPONSE');

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function rec(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw BAD();
  return value;
}
function int(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw BAD();
  return value;
}
function str(value: unknown, pattern?: RegExp): string {
  if (typeof value !== 'string' || value.length === 0 && pattern !== ASSET_NAME) throw BAD();
  if (pattern && !pattern.test(value)) throw BAD();
  return value;
}
function amount(value: unknown): bigint {
  if (typeof value !== 'string' || !DECIMAL.test(value)) throw BAD();
  return BigInt(value);
}
function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw BAD();
  return value;
}

function parseBalances(raw: unknown): DropBalances {
  const data = rec(raw);
  const projects = list(data['projects']).map((p): DropProject => {
    const o = rec(p);
    return {
      projectId: int(o['projectId']),
      name: str(o['name']),
      policyId: str(o['policyId'], HEX56),
      assetNameHex: str(o['assetNameHex'], ASSET_NAME),
      decimals: int(o['decimals'], 0, 19),
      total: amount(o['total']),
      epochs: list(o['epochs']).map((e): DropEpoch => {
        const ep = rec(e);
        return { epoch: int(ep['epoch']), amount: amount(ep['amount']), expiresAfterEpoch: int(ep['expiresAfterEpoch']) };
      }),
    };
  });
  return { projects, claimFeeLovelace: int(data['claimFeeLovelace']) };
}

function parseBuilt(raw: unknown): DropClaimBuilt {
  const o = rec(raw);
  const claimFeeLovelace = int(o['claimFeeLovelace']);
  // Nexus sends no fee address when no fee is due: accepted only for a fee of exactly 0.
  const feeAddress = o['feeAddress'] === null && claimFeeLovelace === 0 ? null : str(o['feeAddress']);
  return {
    claimId: str(o['claimId']),
    txCbor: str(o['txCbor'], HEX_EVEN),
    txHash: str(o['txHash'], HEX64),
    estimatedFee: int(o['estimatedFee']),
    claimFeeLovelace,
    feeAddress,
    tokens: list(o['tokens']).map((t) => {
      const tk = rec(t);
      return {
        policyId: str(tk['policyId'], HEX56),
        assetNameHex: str(tk['assetNameHex'], ASSET_NAME),
        amount: amount(tk['amount']),
      };
    }),
    requiredSigner: str(o['requiredSigner'], HEX56),
    ttlSlot: int(o['ttlSlot']),
  };
}

const KNOWN_CODES: ReadonlySet<string> = new Set(DROPS_ERROR_CODES.filter((c) => c !== 'RATE_LIMITED' && c !== 'BAD_RESPONSE'));

/** Maps a failed request to a closed code; the server's text is never read. */
function toError(error: unknown): DropsApiError {
  if (error instanceof DropsApiError) return error;
  const response = (error as { response?: { status?: unknown; data?: { errorCode?: unknown } } } | undefined)?.response;
  if (response?.status === 429) return new DropsApiError('RATE_LIMITED');
  const code = response?.data?.errorCode;
  if (typeof code === 'string' && KNOWN_CODES.has(code)) return new DropsApiError(code as DropsErrorCode);
  return new DropsApiError('UNAVAILABLE');
}

function nexusNetwork(network: string): string {
  const slug = toNexusNetwork(network);
  if (!slug) throw new DropsApiError('UNAVAILABLE');
  return slug;
}

async function request<T>(network: string, send: (slug: string) => Promise<unknown>, parse: (raw: unknown) => T): Promise<T> {
  try {
    return parse(await send(nexusNetwork(network)));
  } catch (error) {
    throw toError(error);
  }
}

/** Claimable GERO per project for one stake address. */
export function getDropBalances(stakeAddress: string, network: string): Promise<DropBalances> {
  return request(
    network,
    async (slug) =>
      (await client.get<unknown>(`/api/drops/${encodeURIComponent(stakeAddress)}`, { params: { network: slug } })).data,
    parseBalances,
  );
}

/** Asks Nexus to build the claim transaction. The caller verifies the CBOR before signing. */
export function buildDropClaim(req: DropClaimRequest, network: string): Promise<DropClaimBuilt> {
  return request(
    network,
    async (slug) => (await client.post<unknown>('/api/drops/claim/build', req, { params: { network: slug } })).data,
    parseBuilt,
  );
}

/** Gets the treasury's co-sign witness (hex) for a claim the wallet has signed. */
export function cosignDropClaim(claimId: string, witnessSetHex: string, network: string): Promise<string> {
  return request(
    network,
    async (slug) =>
      (await client.post<unknown>('/api/drops/claim/cosign', { claimId, witnessSetHex }, { params: { network: slug } })).data,
    (raw) => str(rec(raw)['witness'], HEX_EVEN),
  );
}
