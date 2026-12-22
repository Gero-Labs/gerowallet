/**
 * DNSSEC chain of trust, root to answer, verified here (WebCrypto).
 *
 * Adapted from `walk()` in @namefi/dnssec-audit 2.1.1 (src/walker.ts, MIT, Copyright (c) 2026
 * D3Serve Labs Inc. dba Namefi). The library's parsing, canonical form, signature and NSEC/NSEC3
 * code is used as is; this walker is ours because 2.1.1's has bugs that refuse every lookup:
 *
 * 1. Root: it verified the root DNSKEY RRset only against the FIRST root key matching a trust
 *    anchor (KSK-2017, still published) while the root is signed by KSK-2024, so every name was
 *    bogus. Here every anchored root key may sign it.
 * 2. Child zones: the same, for a zone with two DS records during a key rollover.
 * 3. A signed "no DS" for a name that is no delegation (`_bitcoin-payment.example.com`) was taken
 *    as an unsigned zone, so every name below a zone apex came back insecure. Here it is no cut.
 *
 * Also changed: an answer expanded from a wildcard is refused (`signsOwnerItself`); a key signs
 * only with the ZONE flag set (RFC 4034 2.1.1); the trust anchors are
 * pinned here (`ROOT_ANCHORS`), not taken from the library; a positive answer returns the verified
 * records themselves, so a caller never re-reads them from a response.
 *
 * Only `secure-positive` means the records are what the zone owner signed for that exact name. A
 * resolver can make any lookup fail, and the library's NSEC/NSEC3 checks are not strict enough to
 * prove a name absent against a hostile resolver (wildcard proof, delegation NSEC, opt-out), so
 * `secure-nxdomain` / `secure-nodata` must never be shown as "does not exist": only as "not found".
 */
import {
  TYPE,
  algoName,
  buildSigningInput,
  bytesEqual,
  canonicalName,
  computeKeyTag,
  dsDigest,
  encodeName,
  hexToBytes,
  isAlgoSupported,
  isSubdomainOrEqual,
  nameLabels,
  nsec3Denial,
  nsecDenial,
  parseDNSKEY,
  parseDS,
  parseRRSIG,
  prepareRRset,
  verifySignature,
  type RR,
  type Resolver,
} from '@namefi/dnssec-audit';

/**
 * IANA root zone KSKs (https://data.iana.org/root-anchors/root-anchors.xml): DS digests, SHA-256.
 * Reviewed constants. KSK-2017 stays listed while it is published in the root DNSKEY RRset.
 */
export const ROOT_ANCHORS: readonly { keyTag: number; algorithm: number; digestType: number; digest: Uint8Array; name: string }[] = [
  { keyTag: 20326, algorithm: 8, digestType: 2, digest: hexToBytes('E06D44B80B8F1D39A95C0B0D7C65D08458E880409BBC683457104237C7F8EC8D'), name: 'KSK-2017' },
  { keyTag: 38696, algorithm: 8, digestType: 2, digest: hexToBytes('683D2D0ACB8C9B712A1948B27F741219298D0A450D612C483AF444A4C0FB2B16'), name: 'KSK-2024' },
];

const ZONE_FLAG = 0x0100;

/**
 * An RRSIG whose label count is below its owner's was made for a wildcard (`*.parent`) and is
 * valid for any name under it. Proving that no closer name exists needs the RFC 4035 5.3.4 denial,
 * which this walker does not do, so such signatures are refused: otherwise a resolver could answer
 * for `alice` with the zone's catch-all record. A count above the owner's is malformed.
 */
export function signsOwnerItself(rrsigLabels: number, owner: string): boolean {
  return rrsigLabels === nameLabels(canonicalName(owner)).length;
}

export type ChainVerdict = 'secure-positive' | 'secure-nodata' | 'secure-nxdomain' | 'insecure' | 'bogus';

export interface ChainResult {
  readonly verdict: ChainVerdict;
  /** Why, for logs and tests only: never shown to a user. */
  readonly detail: string;
  /** The verified answer RRset; set only for `secure-positive`. */
  readonly records?: readonly RR[];
}

interface Check { ok: boolean; detail: string }

const bogus = (detail: string): ChainResult => ({ verdict: 'bogus', detail });

function isZoneKey(rr: RR): boolean {
  const key = parseDNSKEY(rr);
  return (key.flags & ZONE_FLAG) !== 0 && key.protocol === 3;
}

function parentOf(zone: string): string {
  const c = canonicalName(zone);
  if (c === '.') return '.';
  const rest = c.slice(c.indexOf('.') + 1);
  return rest === '' ? '.' : rest;
}

function closestZone(qname: string, keys: Map<string, RR[]>): string {
  let best = '.';
  for (const zone of keys.keys()) {
    if (isSubdomainOrEqual(qname, zone) && zone.length > best.length) best = zone;
  }
  return best;
}

/** At least one RRSIG over `rrset`, in its validity window, by one of `signers` (zone keys). */
async function verifyRrset(rrset: RR[], rrsigs: RR[], signers: RR[], at: Date): Promise<Check> {
  if (rrset.length === 0) return { ok: false, detail: 'empty RRset' };
  if (rrsigs.length === 0) return { ok: false, detail: 'no RRSIG' };
  const prepared = prepareRRset(rrset);
  const now = Math.floor(at.getTime() / 1000);
  const reasons: string[] = [];
  for (const sigRR of rrsigs) {
    const sig = parseRRSIG(sigRR);
    if (sig.typeCovered !== prepared.type) continue;
    if (!signsOwnerItself(sig.labels, prepared.ownerCanonical)) {
      reasons.push(`RRSIG ${sig.keyTag} is a wildcard expansion`);
      continue;
    }
    if (now < sig.signatureInception || now > sig.signatureExpiration) {
      reasons.push(`RRSIG ${sig.keyTag} outside its validity window`);
      continue;
    }
    if (!isAlgoSupported(sig.algorithm)) {
      reasons.push(`unsupported algorithm ${algoName(sig.algorithm)}`);
      continue;
    }
    const key = signers.find((k) => canonicalName(k.name) === canonicalName(sig.signerName)
      && isZoneKey(k) && computeKeyTag(k) === sig.keyTag && parseDNSKEY(k).algorithm === sig.algorithm);
    if (!key) {
      reasons.push(`no key ${sig.keyTag} for ${sig.signerName}`);
      continue;
    }
    try {
      if (await verifySignature(sig.algorithm, parseDNSKEY(key).publicKey, sig.signature, buildSigningInput(sig, sigRR, prepared))) {
        return { ok: true, detail: `signed by ${sig.keyTag}` };
      }
      reasons.push(`bad signature ${sig.keyTag}`);
    } catch {
      reasons.push(`crypto error ${sig.keyTag}`);
    }
  }
  return { ok: false, detail: reasons.join('; ') || 'no RRSIG for this type' };
}

/** Each owner's records must carry a valid signature (denial records come in several owners). */
async function verifyGrouped(rrs: RR[], rrsigs: RR[], signers: RR[], at: Date): Promise<Check> {
  if (rrs.length === 0) return { ok: false, detail: 'empty RRset' };
  const groups = new Map<string, RR[]>();
  for (const rr of rrs) {
    const owner = canonicalName(rr.name);
    groups.set(owner, [...(groups.get(owner) ?? []), rr]);
  }
  for (const [owner, set] of groups) {
    const check = await verifyRrset(set, rrsigs.filter((r) => canonicalName(r.name) === owner), signers, at);
    if (!check.ok) return { ok: false, detail: `${owner}: ${check.detail}` };
  }
  return { ok: true, detail: 'denial signed' };
}

/** DNSKEYs of `zone` whose digest matches one of the DS (or anchor) entries. */
async function anchoredKeys(zone: string, keys: RR[], ds: readonly { keyTag: number; algorithm: number; digestType: number; digest: Uint8Array }[]): Promise<RR[]> {
  const matched: RR[] = [];
  for (const key of keys) {
    if (!isZoneKey(key)) continue;
    const tag = computeKeyTag(key);
    const alg = parseDNSKEY(key).algorithm;
    for (const entry of ds) {
      if (entry.keyTag !== tag || entry.algorithm !== alg) continue;
      if (entry.digestType === 1) continue; // SHA-1 DS proves nothing (RFC 8624: MUST NOT validate)
      let digest: Uint8Array;
      try {
        digest = await dsDigest(entry.digestType, encodeName(zone), key.rdata);
      } catch {
        continue; // a digest type we do not know proves nothing
      }
      if (bytesEqual(digest, entry.digest)) {
        matched.push(key);
        break;
      }
    }
  }
  return matched;
}

/** Verifies `qname`/`qtype` from the root trust anchors down, through `resolver`. Never trusts the AD bit. */
export async function verifyChain(qname: string, qtype: number, resolver: Resolver, at: Date = new Date()): Promise<ChainResult> {
  const qcanon = canonicalName(qname);
  const keys = new Map<string, RR[]>();

  // Root: the DNSKEY RRset, signed by any root key that matches a pinned anchor.
  const rootResp = await resolver.query('.', TYPE.DNSKEY);
  const rootKeys = rootResp.message.answers.filter((r) => r.type === TYPE.DNSKEY && canonicalName(r.name) === '.');
  const rootSigs = rootResp.message.answers.filter((r) => r.type === TYPE.RRSIG && canonicalName(r.name) === '.');
  const rootKsks = await anchoredKeys('.', rootKeys, ROOT_ANCHORS);
  if (rootKsks.length === 0) return bogus('no root key matches a trust anchor');
  const rootCheck = await verifyRrset(rootKeys, rootSigs, rootKsks, at);
  if (!rootCheck.ok) return bogus(`root DNSKEY: ${rootCheck.detail}`);
  keys.set('.', rootKeys);

  // Each ancestor of qname, most general first: a zone cut has a signed DS in its parent.
  const labels = nameLabels(qcanon);
  const candidates: string[] = [];
  for (let i = labels.length - 1; i >= 0; i--) candidates.push(`${labels.slice(i).join('.')}.`);
  let insecureAt: string | null = null;

  for (const zone of candidates) {
    const parentKeys = keys.get(closestZone(parentOf(zone), keys));
    if (!parentKeys) return bogus(`no keys above ${zone}`);
    const dsResp = await resolver.query(zone, TYPE.DS);
    const dsRRs = dsResp.message.answers.filter((r) => r.type === TYPE.DS && canonicalName(r.name) === zone);
    const dsSigs = dsResp.message.answers.filter((r) => r.type === TYPE.RRSIG && canonicalName(r.name) === zone);

    if (dsRRs.length > 0) {
      const dsCheck = await verifyRrset(dsRRs, dsSigs, parentKeys, at);
      if (!dsCheck.ok) return bogus(`DS ${zone}: ${dsCheck.detail}`);
      const keyResp = await resolver.query(zone, TYPE.DNSKEY);
      const zoneKeys = keyResp.message.answers.filter((r) => r.type === TYPE.DNSKEY && canonicalName(r.name) === zone);
      const zoneKeySigs = keyResp.message.answers.filter((r) => r.type === TYPE.RRSIG && canonicalName(r.name) === zone);
      const ksks = await anchoredKeys(zone, zoneKeys, dsRRs.map((ds) => parseDS(ds)));
      if (ksks.length === 0) return bogus(`no DNSKEY of ${zone} matches its DS`);
      const keyCheck = await verifyRrset(zoneKeys, zoneKeySigs, ksks, at);
      if (!keyCheck.ok) return bogus(`DNSKEY ${zone}: ${keyCheck.detail}`);
      keys.set(zone, zoneKeys);
      continue;
    }

    // No DS: either no zone cut here, or a delegation proven unsigned.
    const ns = dsResp.message.authorities.filter((r) => r.type === TYPE.NSEC);
    const ns3 = dsResp.message.authorities.filter((r) => r.type === TYPE.NSEC3);
    if (ns.length === 0 && ns3.length === 0) continue; // not a cut; a forged "no cut" fails at the answer's signer
    const denial = ns.length > 0 ? ns : ns3;
    const denialType = ns.length > 0 ? TYPE.NSEC : TYPE.NSEC3;
    const denialSigs = dsResp.message.authorities.filter((r) => r.type === TYPE.RRSIG && parseRRSIG(r).typeCovered === denialType);
    const denialCheck = await verifyGrouped(denial, denialSigs, parentKeys, at);
    if (!denialCheck.ok) return bogus(`DS denial ${zone}: ${denialCheck.detail}`);
    const verdict = ns.length > 0 ? nsecDenial(zone, TYPE.DS, ns) : await nsec3Denial(zone, TYPE.DS, ns3);
    // "No DS here" is also what a name inside the parent zone gets (`_bitcoin-payment.example.com`):
    // it is no zone cut, so the walk goes on. A delegation that really is unsigned then fails at the
    // answer, whose signer has no verified keys: bogus instead of insecure, refused either way.
    if (verdict.kind === 'nodata') continue;
    if (verdict.kind === 'insecure-delegation') {
      insecureAt = zone;
      break;
    }
    if (verdict.kind === 'nxdomain') return { verdict: 'secure-nxdomain', detail: `no ${zone}` };
    return bogus(`DS denial ${zone} proves nothing`);
  }

  if (insecureAt && isSubdomainOrEqual(qcanon, insecureAt)) return { verdict: 'insecure', detail: `unsigned below ${insecureAt}` };

  // The answer, signed by the keys of the closest verified zone.
  const signingZone = closestZone(qcanon, keys);
  const signers = keys.get(signingZone) ?? [];
  const leaf = await resolver.query(qcanon, qtype);
  const answer = leaf.message.answers.filter((r) => r.type === qtype && canonicalName(r.name) === qcanon);
  if (answer.length > 0) {
    const answerSigs = leaf.message.answers.filter((r) => r.type === TYPE.RRSIG && canonicalName(r.name) === qcanon);
    const check = await verifyRrset(answer, answerSigs, signers, at);
    if (!check.ok) return bogus(`answer: ${check.detail}`);
    return { verdict: 'secure-positive', detail: `signed by ${signingZone}`, records: answer };
  }

  const ns = leaf.message.authorities.filter((r) => r.type === TYPE.NSEC);
  const ns3 = leaf.message.authorities.filter((r) => r.type === TYPE.NSEC3);
  if (ns.length === 0 && ns3.length === 0) return bogus('no answer and no denial');
  const denial = ns.length > 0 ? ns : ns3;
  const denialType = ns.length > 0 ? TYPE.NSEC : TYPE.NSEC3;
  const denialSigs = leaf.message.authorities.filter((r) => r.type === TYPE.RRSIG && parseRRSIG(r).typeCovered === denialType);
  const denialCheck = await verifyGrouped(denial, denialSigs, signers, at);
  if (!denialCheck.ok) return bogus(`denial: ${denialCheck.detail}`);
  const verdict = ns.length > 0 ? nsecDenial(qcanon, qtype, ns) : await nsec3Denial(qcanon, qtype, ns3);
  if (verdict.kind === 'nodata') return { verdict: 'secure-nodata', detail: verdict.detail };
  if (verdict.kind === 'nxdomain') return { verdict: 'secure-nxdomain', detail: verdict.detail };
  if (verdict.kind === 'insecure-delegation') return { verdict: 'insecure', detail: verdict.detail };
  return bogus(verdict.detail);
}
