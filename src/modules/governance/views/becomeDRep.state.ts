import type { Cardano } from '@cardano-sdk/core';
import { isImageUrl, isSha256Hex, MAX_REFERENCES, type Cip119Profile, type Cip119Reference } from '@/shared/utils/cip119';

/**
 * Flow-state rules for the Become a DRep view.
 *
 * These live outside the SFC so they can be tested directly: both encode a rule
 * that, if it gets it wrong, produces a permanent, deposit-bearing on-chain
 * mistake rather than a cosmetic one.
 */

/**
 * The subset of gero-backend's `/api/dreps/{id}` row this view reads. Kept
 * structural on purpose: `blockchain-api.getDRepById` returns `any` and every
 * field on that row has been seen absent. The full shape is documented as
 * `DelegatedDRepRecord` in `useDelegationHealth.ts`.
 */
export interface DRepRegistryRecord {
  /** `false` means retired (a deregistration certificate). See below. */
  registered?: boolean | null;
}

/**
 * Whether this wallet's DRep is currently registered, and so should be offered
 * the retire path instead of the registration flow.
 *
 * The polarity is `!== false`, not `=== true`, and the difference matters in
 * both directions:
 *
 *   - A RETIRED DRep still has a row, with `registered: false`. Treating the
 *     mere existence of the row as registration (`!!record`) strands that user
 *     on the retire panel forever, unable to register again.
 *   - The field is OPTIONAL. `=== true` would treat a row whose `registered`
 *     the backend never projected as "not registered", offering an already
 *     registered DRep a second registration: a deposit-bearing signature on a
 *     transaction the chain rejects, and a confusing dead end. Given this
 *     projection has dropped fields before, that is the more dangerous
 *     failure of the two.
 *
 * So only an explicit `false` counts as retirement, which is exactly the rule
 * `useDelegationHealth` states: "`registered: false` is retirement".
 */
export function isRegisteredDRep(record: DRepRegistryRecord | null | undefined): boolean {
  return !!record && record.registered !== false;
}

/**
 * Identity of the anchor a built registration transaction carries.
 *
 * The on-chain anchor is the PAIR (url, dataHash), so a transaction is only
 * reusable while BOTH still match what the form holds. Watching the document
 * hash alone lets an edited URL slip through: build against URL A, go back,
 * change the URL to B, return to the review step, and the transaction still
 * anchored at A is what gets signed onto a permanent registration.
 *
 * Compare the identity rather than the individual fields so there is one thing
 * to watch and one thing to compare.
 */
export function anchorIdentity(url: string, dataHash: string): string {
  return `${url.trim()}|${dataHash.trim().toLowerCase()}`;
}

/**
 * The network fee to show for a built registration or retirement, in lovelace:
 * the one in the transaction the user signs, never the `estimated_fee` Nexus
 * reports beside it. The build service is not trusted to describe its own
 * transaction (nexus-tx-api verifies the bytes), so the review step must read
 * the same bytes.
 */
export function signedFeeLovelace(tx: Pick<Cardano.Tx, 'body'>): string {
  return BigInt(tx.body.fee).toString();
}

// ---------------------------------------------------------------------------
// A registered DRep's current profile, to start "Update profile" from
// ---------------------------------------------------------------------------

/** What the update form can be started from. */
export interface CurrentDRepProfile {
  /** The fields the form holds, as the directory reports them. Nothing here is proven: the owner reviews it. */
  profile: Required<Pick<Cip119Profile, 'givenName' | 'objectives' | 'motivations' | 'qualifications' | 'paymentAddress'>> & {
    image: { contentUrl: string; sha256?: string } | null;
    references: Cip119Reference[];
  };
  /**
   * Parts of the published document the form has no field for, by the document's own key
   * (`doNotList`, an inline `image`, a reference of a type the form does not offer). The new
   * document replaces the old one whole, so publishing removes them, and the form has to say so.
   */
  notCarried: string[];
}

/** The longest text taken from the directory for one field: far above what the form accepts, far below "anything". */
const MAX_CARRIED_TEXT = 5000;
/** How many keys the "not carried over" line names, and how much of each. */
const MAX_NOT_CARRIED = 6;
const MAX_KEY_LENGTH = 40;

const FORM_FIELDS = new Set(['givenName', 'objectives', 'motivations', 'qualifications', 'paymentAddress', 'image', 'references']);
const REFERENCE_TYPES: readonly Cip119Reference['type'][] = ['Link', 'Identity', 'Other'];

/** A CIP-119 value is a bare string or a JSON-LD `{ '@value': … }`. Anything else is not text. */
function carriedText(value: unknown): string {
  const inner = value && typeof value === 'object' && '@value' in value ? (value as Record<string, unknown>)['@value'] : value;
  return typeof inner === 'string' ? inner.trim().slice(0, MAX_CARRIED_TEXT) : '';
}

/**
 * The profile a registered DRep has published, read from the directory row the view already
 * fetched (`blockchainApi.getDRepById`: `metadata.meta_json.body`). The wallet never opens the
 * author's anchor URL, so this row is the only copy it has. Null when the row carries no document.
 *
 * Total, and deliberately narrow: only what the form can hold and publish again is taken. A
 * picture is taken as its link and fingerprint; one published inline (a data: URI) is not, since
 * the form publishes a link. Everything left behind is named in `notCarried`.
 */
export function currentDRepProfile(record: unknown): CurrentDRepProfile | null {
  const metadata = record && typeof record === 'object' ? (record as { metadata?: unknown }).metadata : null;
  const json = metadata && typeof metadata === 'object' ? (metadata as { meta_json?: unknown }).meta_json : null;
  const body = json && typeof json === 'object' ? (json as { body?: unknown }).body : null;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const fields = body as Record<string, unknown>;

  const notCarried = Object.keys(fields).filter((key) => !FORM_FIELDS.has(key));

  let image: CurrentDRepProfile['profile']['image'] = null;
  if (fields['image'] != null) {
    const raw = fields['image'];
    const contentUrl = carriedText(typeof raw === 'object' ? (raw as Record<string, unknown>)['contentUrl'] : raw);
    const sha256 = typeof raw === 'object' ? carriedText((raw as Record<string, unknown>)['sha256']).toLowerCase() : '';
    if (isImageUrl(contentUrl)) image = isSha256Hex(sha256) ? { contentUrl, sha256 } : { contentUrl };
    else notCarried.push('image');
  }

  const references: Cip119Reference[] = [];
  let referenceLeftBehind = false;
  for (const row of Array.isArray(fields['references']) ? fields['references'] : []) {
    const entry = row && typeof row === 'object' ? (row as Record<string, unknown>) : {};
    const type = REFERENCE_TYPES.find((known) => known === entry['@type']);
    const label = carriedText(entry['label']);
    const uri = carriedText(entry['uri']);
    if (type && label && uri && references.length < MAX_REFERENCES) references.push({ type, label, uri });
    else referenceLeftBehind = true;
  }
  if (referenceLeftBehind || (fields['references'] != null && !Array.isArray(fields['references']))) notCarried.push('references');

  const profile: CurrentDRepProfile['profile'] = {
    givenName: carriedText(fields['givenName']),
    objectives: carriedText(fields['objectives']),
    motivations: carriedText(fields['motivations']),
    qualifications: carriedText(fields['qualifications']),
    paymentAddress: carriedText(fields['paymentAddress']),
    image,
    references,
  };
  const empty = !profile.givenName && !profile.objectives && !profile.motivations && !profile.qualifications
    && !profile.paymentAddress && !image && references.length === 0;
  if (empty && notCarried.length === 0) return null;

  return {
    profile,
    notCarried: [...new Set(notCarried)].slice(0, MAX_NOT_CARRIED).map((key) => key.slice(0, MAX_KEY_LENGTH)),
  };
}

// The SDK's certificate type names, as strings: this module imports the SDK for types only.
const REGISTER_DREP: `${Cardano.CertificateType.RegisterDelegateRepresentative}` = 'RegisterDelegateRepresentativeCertificate';
const UNREGISTER_DREP: `${Cardano.CertificateType.UnregisterDelegateRepresentative}` = 'UnregisterDelegateRepresentativeCertificate';
const UPDATE_DREP: `${Cardano.CertificateType.UpdateDelegateRepresentative}` = 'UpdateDelegateRepresentativeCertificate';

/**
 * Which kind of DRep certificate a transaction carries, for the view's two waiting states: a
 * registration or retirement decides whether the DRep exists at all (the "syncing" panel), an
 * update leaves a registered DRep registered (a line on the registered panel).
 */
export function drepCertificateKind(tx: { body?: { certificates?: readonly { __typename?: string }[] | null } | null }): 'registration' | 'update' | null {
  const types = (tx.body?.certificates ?? []).map((certificate) => certificate.__typename);
  if (types.includes(REGISTER_DREP) || types.includes(UNREGISTER_DREP)) return 'registration';
  return types.includes(UPDATE_DREP) ? 'update' : null;
}
