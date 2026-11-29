/**
 * Strict readers of request and approval files. Each file has one exact shape per kind or role:
 * - no field it does not define, hex in lower case, counters and amounts as decimal strings;
 * - a point that decodes, labels by the read rule of `labels.ts`.
 *
 * The result is a fresh copy holding only those fields, so nothing later reads the caller's
 * object.
 *
 * What a reader judges: the shape, and that each value is the kind of value its field holds.
 * What it leaves to the review: what the content means (a slot count, a point on the curve, an
 * address of this network, a known circuit, whether a committee counter belongs to the kind). A
 * request file never carries maintenance update bytes: a `maintenance` part holds only the
 * committee counter, and one with anything else (an earlier draft's `update`) is malformed. Refusals here
 * end the review: `FILE_TOO_LARGE`, `FILE_MALFORMED`, `WRONG_TYPE`, `UNSUPPORTED_VERSION` for a
 * request, the same with `APPROVAL_MALFORMED` for an approval.
 */
import { MIDNIGHT_NETWORKS, fieldElementFromHex, jubjubPointFromHex } from '@/shared/gerovault/midnight/keys';
import { readLabel } from '@/shared/gerovault/labels';
import {
  MIDNIGHT_APPROVAL_FILE_TYPE,
  MIDNIGHT_FILE_MAX_BYTES,
  MIDNIGHT_FILE_VERSION,
  MIDNIGHT_REQUEST_FILE_TYPE,
  MIDNIGHT_REQUEST_KINDS,
  MIDNIGHT_REQUEST_KIND_INFO,
  type MidnightApprovalFile,
  type MidnightRefusalCode,
  type MidnightRequestFile,
  type MidnightRequestKind,
  type MidnightUpgradeApproval,
  type MidnightVaultNetwork,
} from '@/modules/gerovault/midnight/contracts';

export type ParsedRequest = { readonly ok: true; readonly file: MidnightRequestFile } | { readonly ok: false; readonly refusals: readonly MidnightRefusalCode[] };
export type ParsedApproval = { readonly ok: true; readonly approval: MidnightApprovalFile } | { readonly ok: false; readonly refusals: readonly MidnightRefusalCode[] };

/** Slot lists longer than this are refused before they are walked. */
const MAX_LIST = 32;
const HEX32 = /^[0-9a-f]{64}$/;
const HEX64 = /^[0-9a-f]{128}$/;
const DECIMAL = /^(0|[1-9][0-9]{0,77})$/;
const CIRCUIT_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const RETRY_REASONS = Object.freeze(['replaced', 'expired', 'failed']);

class Malformed extends Error {}

type Json = Record<string, unknown>;

function malformed(): never {
  throw new Malformed();
}

/** A plain object with exactly the keys it may have, every required one present. */
function object(value: unknown, required: readonly string[], optional: readonly string[] = []): Json {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) malformed();
  const o = value as Json;
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(o)) if (!allowed.has(key)) malformed();
  for (const key of required) if (!(key in o)) malformed();
  return o;
}

function list<T>(value: unknown, item: (entry: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > MAX_LIST) malformed();
  return value.map(item);
}

function slot<T>(read: (entry: unknown) => T): (entry: unknown) => T | null {
  return entry => (entry === null ? null : read(entry));
}

function hex32(value: unknown): string {
  return typeof value === 'string' && HEX32.test(value) ? value : malformed();
}

function hex64(value: unknown): string {
  return typeof value === 'string' && HEX64.test(value) ? value : malformed();
}

function pointHex(value: unknown): string {
  return typeof value === 'string' && jubjubPointFromHex(value) !== undefined ? value : malformed();
}

function fieldHex(value: unknown): string {
  return fieldElementFromHex(value) !== undefined ? (value as string) : malformed();
}

function decimal(value: unknown): string {
  return typeof value === 'string' && DECIMAL.test(value) ? value : malformed();
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : malformed();
}

function bool(value: unknown): boolean {
  return typeof value === 'boolean' ? value : malformed();
}

function text(value: unknown, max = 128): string {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : malformed();
}

function withLabel(o: Json): { label?: string } {
  if (o['label'] === undefined) return {};
  const label = readLabel(o['label']);
  return label === undefined ? malformed() : { label };
}

function network(value: unknown): MidnightVaultNetwork {
  return (MIDNIGHT_NETWORKS as readonly unknown[]).includes(value) ? (value as MidnightVaultNetwork) : malformed();
}

function ownerSet(value: unknown) {
  const o = object(value, ['owners', 'threshold']);
  return {
    owners: list(o['owners'], slot(entry => {
      const s = object(entry, ['approvalKey', 'upgradeKey'], ['label']);
      return { approvalKey: pointHex(s['approvalKey']), upgradeKey: hex32(s['upgradeKey']), ...withLabel(s) };
    })),
    threshold: count(o['threshold']),
  };
}

function policy(value: unknown) {
  const o = object(value, ['whitelistEnabled', 'whitelist', 'delegates']);
  return {
    whitelistEnabled: bool(o['whitelistEnabled']),
    whitelist: list(o['whitelist'], slot(entry => {
      const s = object(entry, ['recipient', 'scope'], ['label']);
      const scope = s['scope'] === 'quorumOnly' || s['scope'] === 'any' ? s['scope'] : malformed();
      return { recipient: text(s['recipient']), scope, ...withLabel(s) };
    })),
    delegates: list(o['delegates'], slot(entry => {
      const s = object(entry, ['key', 'cap', 'period'], ['label']);
      return { key: pointHex(s['key']), cap: decimal(s['cap']), period: count(s['period']), ...withLabel(s) };
    })),
  };
}

function recoverySettings(o: Json) {
  return { threshold: count(o['threshold']), recoveryDelay: count(o['recoveryDelay']), cooldown: count(o['cooldown']), expiryWindow: count(o['expiryWindow']) };
}

const SETTINGS = ['guardians', 'threshold', 'recoveryDelay', 'cooldown', 'expiryWindow'];

function guardianSet(value: unknown) {
  const o = object(value, SETTINGS);
  return {
    guardians: list(o['guardians'], slot(entry => {
      const s = object(entry, ['key', 'salt'], ['label']);
      return { key: pointHex(s['key']), salt: hex32(s['salt']), ...withLabel(s) };
    })),
    ...recoverySettings(o),
  };
}

function recoveryConfig(value: unknown) {
  const o = object(value, SETTINGS);
  return { guardians: list(o['guardians'], slot(fieldHex)), ...recoverySettings(o) };
}

function maintenanceBody(value: unknown) {
  const o = object(value, ['inserts', 'removals', 'authority']);
  const authority = o['authority'] === null ? null : (() => {
    const a = object(o['authority'], ['keys', 'threshold']);
    return { keys: list(a['keys'], hex32), threshold: count(a['threshold']) };
  })();
  return {
    inserts: list(o['inserts'], entry => {
      const s = object(entry, ['circuit', 'verifierKeySha256']);
      return { circuit: (typeof s['circuit'] === 'string' && CIRCUIT_NAME.test(s['circuit']) ? s['circuit'] : malformed()), verifierKeySha256: hex32(s['verifierKeySha256']) };
    }),
    removals: list(o['removals'], entry => (typeof entry === 'string' && CIRCUIT_NAME.test(entry) ? entry : malformed())),
    authority,
  };
}

function body(kind: MidnightRequestKind, value: unknown): unknown {
  switch (kind) {
    case 'payout': {
      const o = object(value, ['recipient', 'amount']);
      return { recipient: text(o['recipient']), amount: decimal(o['amount']) };
    }
    case 'propose-owners':
    case 'cancel-owners':
    case 'cancel-recovery':
    case 'propose-recovery':
    case 'withdraw-recovery':
      return ownerSet(value);
    case 'propose-policy':
    case 'cancel-policy':
    case 'narrow-policy':
      return policy(value);
    case 'propose-guardians':
      return guardianSet(value);
    case 'cancel-guardians':
      return recoveryConfig(value);
    case 'maintenance':
      return maintenanceBody(value);
  }
}

function utf8Length(value: string): number {
  return new TextEncoder().encode(value).length;
}

/** Parses JSON text within `maxBytes`, or says why not. */
function readJson(input: unknown, maxBytes: number, malformedCode: MidnightRefusalCode): { ok: true; value: Json } | { ok: false; refusals: MidnightRefusalCode[] } {
  if (typeof input !== 'string') return { ok: false, refusals: [malformedCode] };
  if (input.length > maxBytes || utf8Length(input) > maxBytes) return { ok: false, refusals: ['FILE_TOO_LARGE'] };
  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch {
    return { ok: false, refusals: [malformedCode] };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, refusals: [malformedCode] };
  return { ok: true, value: value as Json };
}

/** Reads a request file's text. Never throws. */
export function parseRequestFile(input: unknown): ParsedRequest {
  const json = readJson(input, MIDNIGHT_FILE_MAX_BYTES.request, 'FILE_MALFORMED');
  if (json.ok === false) return { ok: false, refusals: json.refusals };
  const raw = json.value;
  if (raw['type'] !== MIDNIGHT_REQUEST_FILE_TYPE) return { ok: false, refusals: ['WRONG_TYPE'] };
  if (raw['version'] !== MIDNIGHT_FILE_VERSION) return { ok: false, refusals: ['UNSUPPORTED_VERSION'] };
  try {
    const o = object(raw, ['type', 'version', 'network', 'contract', 'build', 'kind', 'signers', 'nonce', 'expiry', 'body', 'digest', 'createdAt'], ['maintenance', 'retry', 'proposer']);
    const kind = (MIDNIGHT_REQUEST_KINDS as readonly unknown[]).includes(o['kind']) ? (o['kind'] as MidnightRequestKind) : malformed();
    if (o['signers'] !== MIDNIGHT_REQUEST_KIND_INFO[kind].signers) malformed();
    const file = {
      type: MIDNIGHT_REQUEST_FILE_TYPE,
      version: MIDNIGHT_FILE_VERSION,
      network: network(o['network']),
      contract: hex32(o['contract']),
      build: text(o['build'], 64),
      kind,
      signers: MIDNIGHT_REQUEST_KIND_INFO[kind].signers,
      nonce: decimal(o['nonce']),
      expiry: count(o['expiry']),
      body: body(kind, o['body']),
      digest: hex32(o['digest']),
      ...(o['maintenance'] === undefined ? {} : { maintenance: { counter: decimal(object(o['maintenance'], ['counter'])['counter']) } }),
      ...(o['retry'] === undefined ? {} : (() => {
        const r = object(o['retry'], ['of', 'reason']);
        return { retry: { of: hex32(r['of']), reason: RETRY_REASONS.includes(r['reason'] as string) ? r['reason'] : malformed() } };
      })()),
      createdAt: count(o['createdAt']),
      ...(o['proposer'] === undefined ? {} : (() => {
        const proposer = readLabel(o['proposer']);
        return proposer === undefined ? malformed() : { proposer };
      })()),
    };
    return { ok: true, file: file as MidnightRequestFile };
  } catch (e) {
    if (e instanceof Malformed) return { ok: false, refusals: ['FILE_MALFORMED'] };
    throw e;
  }
}

function signature(value: unknown) {
  const s = object(value, ['announcement', 'response']);
  return { announcement: pointHex(s['announcement']), response: hex32(s['response']) };
}

function upgrade(value: unknown): MidnightUpgradeApproval {
  const u = object(value, ['key', 'signature']);
  return { key: hex32(u['key']), signature: hex64(u['signature']) };
}

/** Reads an approval file's text. Never throws. */
export function parseApprovalFile(input: unknown): ParsedApproval {
  const json = readJson(input, MIDNIGHT_FILE_MAX_BYTES.approval, 'APPROVAL_MALFORMED');
  if (json.ok === false) return { ok: false, refusals: json.refusals };
  const raw = json.value;
  if (raw['type'] !== MIDNIGHT_APPROVAL_FILE_TYPE) return { ok: false, refusals: ['WRONG_TYPE'] };
  if (raw['version'] !== MIDNIGHT_FILE_VERSION) return { ok: false, refusals: ['UNSUPPORTED_VERSION'] };
  const base = ['type', 'version', 'network', 'contract', 'digest', 'createdAt', 'role'];
  try {
    const head = (o: Json) => ({
      type: MIDNIGHT_APPROVAL_FILE_TYPE,
      version: MIDNIGHT_FILE_VERSION,
      network: network(o['network']),
      contract: hex32(o['contract']),
      digest: hex32(o['digest']),
      createdAt: count(o['createdAt']),
    });
    let approval: MidnightApprovalFile;
    switch (raw['role']) {
      case 'owner': {
        const o = object(raw, [...base, 'approvalKey', 'signature'], ['upgrade']);
        approval = {
          ...head(o),
          role: 'owner',
          approvalKey: pointHex(o['approvalKey']),
          signature: signature(o['signature']),
          ...(o['upgrade'] === undefined ? {} : { upgrade: upgrade(o['upgrade']) }),
        } as MidnightApprovalFile;
        break;
      }
      case 'guardian': {
        const o = object(raw, [...base, 'approvalKey', 'signature', 'salt']);
        approval = { ...head(o), role: 'guardian', approvalKey: pointHex(o['approvalKey']), signature: signature(o['signature']), salt: hex32(o['salt']) } as MidnightApprovalFile;
        break;
      }
      case 'committee': {
        const o = object(raw, [...base, 'upgrade']);
        approval = { ...head(o), role: 'committee', upgrade: upgrade(o['upgrade']) } as MidnightApprovalFile;
        break;
      }
      default:
        return { ok: false, refusals: ['APPROVAL_MALFORMED'] };
    }
    return { ok: true, approval };
  } catch (e) {
    if (e instanceof Malformed) return { ok: false, refusals: ['APPROVAL_MALFORMED'] };
    throw e;
  }
}
