/**
 * The checks each side runs on what arrives, composed from `seal.ts`, `payloads.ts` and
 * `link.ts` (`PROTOCOL.md` section 6). Every function fails closed and never throws for untrusted
 * input. Nothing here decides anything about the vault: an opened invitation is shown, an opened
 * ACCEPT fills a cosigner card, and only the GV-61 ceremony verifies.
 */
import { CLOCK_SKEW_S, InviteNetwork, KeylessInviteRole } from './constants';
import { InviteResult, attempt, refuse } from './codec';
import { InviteLink, deriveLinkSecrets } from './link';
import { DeclineBody, InviteVaultKeys, SignedAccept, SignedInvite, openDecline, openSignedAccept, openSignedInvite } from './payloads';
import { WireDelivery, openForRecipient, openWithLinkKey } from './seal';
import { BindingMessage, SetupCancelMessage, SetupStateExpectation, SetupStateMessage, openBindingMessage, openSetupState } from './setupState';
import { KeylessBindingMessage, KeylessJoiner, SignedKeylessAccept, decodeKeylessBindingMessage, openKeylessBindingMessage, openSignedKeylessAccept } from './keyless';

/** A cosigner device opens an invitation from `GET /vault-invites` with its invite secret. */
export async function openMailboxInvite(setupId: Uint8Array, delivery: WireDelivery, inviteSecret: Uint8Array, now: number): Promise<InviteResult<SignedInvite>> {
  const plaintext = openForRecipient('INVITE', setupId, delivery, inviteSecret);
  if (plaintext.ok === false) return plaintext;
  return openSignedInvite(plaintext.value, now, { setupId });
}

/**
 * A joiner opens the link copy (`POST /vault-invites/by-link`) with the scanned QR or link. The
 * copy must name the setup, network and reply key the QR named, address nobody, and outlive the QR.
 */
export async function openLinkInvite(
  link: InviteLink,
  sealed: { readonly nonce: unknown; readonly ciphertext: unknown },
  now: number,
  /** The roles the caller can answer (`openSignedInvite`); owner only by default. */
  roles?: readonly ('owner' | KeylessInviteRole)[],
): Promise<InviteResult<SignedInvite>> {
  const { contentKey } = deriveLinkSecrets(link.cap, link.setupId);
  const plaintext = openWithLinkKey(link.setupId, sealed, contentKey);
  if (plaintext.ok === false) return plaintext;
  const opened = await openSignedInvite(plaintext.value, now, { setupId: link.setupId, network: link.network, replyKey: link.replyKey, ...(roles ? { roles } : {}) });
  if (opened.ok === false) return opened;
  return attempt(() => {
    if (opened.value.body.invitee !== undefined) refuse('BAD_FIELD', 'body.invitee');
    if (link.exp > opened.value.body.expiresAt + CLOCK_SKEW_S) refuse('BAD_FIELD', 'exp');
    return opened.value;
  });
}

export interface ResponseContext {
  readonly setupId: Uint8Array;
  readonly network: InviteNetwork;
  /** The digest of the INVITE this response answers (the mailbox invitation or the link copy). */
  readonly inviteDigest: string;
  readonly inviteExpiresAt: number;
  /** The link's MAC key when the response came through a QR or link; absent for a mailbox answer. */
  readonly macKey?: Uint8Array;
  /** The invitation's terms and the inviter's own vault keys (an ACCEPT's device binding is checked against them). */
  readonly vault: { readonly owners: number; readonly threshold: number; readonly inviterKeys: InviteVaultKeys };
  /** The role the answered invitation named, if any (GV-153): then no owner ACCEPT is taken. */
  readonly inviteRole?: KeylessInviteRole;
}

/** The initiator opens an ACCEPT from `GET /vault-setups/{setupId}/responses` with its reply secret. */
export async function openAcceptResponse(delivery: WireDelivery, replySecret: Uint8Array, ctx: ResponseContext, now: number): Promise<InviteResult<SignedAccept>> {
  const plaintext = openForRecipient('ACCEPT', ctx.setupId, delivery, replySecret);
  if (plaintext.ok === false) return plaintext;
  return openSignedAccept(plaintext.value, now, ctx);
}

/** The initiator opens a DECLINE. */
export function openDeclineResponse(delivery: WireDelivery, replySecret: Uint8Array, ctx: Pick<ResponseContext, 'setupId' | 'inviteDigest'>): InviteResult<DeclineBody> {
  const plaintext = openForRecipient('DECLINE', ctx.setupId, delivery, replySecret);
  if (plaintext.ok === false) return plaintext;
  return openDecline(plaintext.value, ctx);
}

/** The initiator opens a cosigner's BINDING (`GET …/responses`, `kind: "binding"`) with its reply secret. */
export async function openBindingResponse(
  delivery: WireDelivery,
  replySecret: Uint8Array,
  expect: Parameters<typeof openBindingMessage>[1],
): Promise<InviteResult<BindingMessage>> {
  const plaintext = openForRecipient('BINDING', expect.setupId, delivery, replySecret);
  if (plaintext.ok === false) return plaintext;
  return openBindingMessage(plaintext.value, expect);
}

/** The initiator opens a viewer's or proposer's ACCEPT (GV-153, section 12.2) with its reply secret. */
export async function openKeylessAcceptResponse(
  delivery: WireDelivery,
  replySecret: Uint8Array,
  ctx: Parameters<typeof openSignedKeylessAccept>[2],
  now: number,
): Promise<InviteResult<SignedKeylessAccept>> {
  const plaintext = openForRecipient('ACCEPT', ctx.setupId, delivery, replySecret);
  if (plaintext.ok === false) return plaintext;
  return openSignedKeylessAccept(plaintext.value, now, ctx);
}

/**
 * The initiator opens any BINDING response (GV-153): a keyless joiner's (section 12.4) when it reads
 * as one, else a cosigner's with its admissions. Each is checked as its own opener checks it.
 */
export async function openAnyBindingResponse(
  delivery: WireDelivery,
  replySecret: Uint8Array,
  expect: Parameters<typeof openBindingMessage>[1] & { joinerOf(deviceId: string): KeylessJoiner | undefined },
): Promise<InviteResult<{ readonly kind: 'owner'; readonly message: BindingMessage } | { readonly kind: 'keyless'; readonly message: KeylessBindingMessage & { readonly joiner: KeylessJoiner } }>> {
  const plaintext = openForRecipient('BINDING', expect.setupId, delivery, replySecret);
  if (plaintext.ok === false) return plaintext;
  if (decodeKeylessBindingMessage(plaintext.value).ok) {
    const keyless = await openKeylessBindingMessage(plaintext.value, { setupId: expect.setupId, vaultId: expect.vaultId, sentSeq: expect.sentSeq, joinerOf: expect.joinerOf });
    if (keyless.ok === false) return keyless;
    return { ok: true, value: { kind: 'keyless', message: keyless.value } };
  }
  const owner = await openBindingMessage(plaintext.value, expect);
  if (owner.ok === false) return owner;
  return { ok: true, value: { kind: 'owner', message: owner.value } };
}

/** A cosigner device opens a setup state (`GET /vault-setup-states`) with its invite secret. */
export async function openSetupStateDelivery(delivery: WireDelivery, inviteSecret: Uint8Array, expect: SetupStateExpectation): Promise<InviteResult<SetupStateMessage | SetupCancelMessage>> {
  const plaintext = openForRecipient('SETUP-STATE', expect.setupId, delivery, inviteSecret);
  if (plaintext.ok === false) return plaintext;
  return openSetupState(plaintext.value, expect);
}
