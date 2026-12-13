# gero-vault-invite/v1: GeroVault cosigner invitations

Wire contract for inviting cosigners into a GeroVault (issues #1771 GV-85, #1772 GV-86, #1773 GV-87).
Written for the implementers of gero-sync (Java), the extension (TypeScript, this folder), iOS
(Swift) and Android (Kotlin).

**Status: PROVISIONAL.** Frozen once gero-sync, iOS and Android reproduce
`__fixtures__/invite-vectors.json` byte for byte. Any change to a tag, a field, an encoding or a
limit below is a contract change: it regenerates the vectors and every client follows.

The TypeScript reference is pure (no clock, no randomness, no storage):

| File | What it holds |
|---|---|
| `constants.ts` | every tag, limit and wire name in this document |
| `codec.ts` | strict base64url, the X25519 key check, the strict CBOR record reader |
| `payloads.ts` | INVITE, ACCEPT, DECLINE, REVOKE: encode, decode, digests, full checks |
| `bindings.ts` | the vault a setup's keys give, and the checks on one owner's device binding (section 9) |
| `setupState.ts` | BINDING and SETUP_STATE: encode, decode, full checks (section 9) |
| `seal.ts` | encryption with per-recipient wraps, the link-key seal, server decoys |
| `link.ts` | QR / link payload, capability derivations |
| `flows.ts` | what each side runs on what arrives |

---

## 1. Model in one page

- The **initiator** creates a vault setup on one device. Each **cosigner** is invited either
  remotely (by stake credential, through gero-sync's mailbox) or in person / by link (a QR or
  `https://gerowallet.io/vault-invite#…` carrying a one-time capability).
- Every device has an **X25519 invite key pair**, separate from its Ed25519 relay key. The public
  key is published with `PUT /device` (`inviteKey`); the secret stays in the background's private
  store (extension-origin IndexedDB, `privateStore.ts`), never in `chrome.storage.local`.
- gero-sync is a **mailbox**. It stores ciphertext, routes it to devices, and pushes a pointer
  (`{ t, setupId }`). It never sees a vault name, a label, a key, a participant or a digest.
- The **trust anchor is the GV-61 ceremony** (the 40-digit verification number, #1729). Nothing in
  this protocol verifies a vault. An opened invitation is shown; an opened ACCEPT fills a cosigner
  card as **Unverified**; funding opens only after the ceremony.

```
initiator device                     gero-sync                           cosigner device(s)
POST /vault-setups            ─────►  setup (owner = device)
POST /vault-invites/recipients ────►  5 × {slot, inviteKey}  (real ≤5, rest decoys)
seal INVITE to all 5 keys
POST …/invites                 ────►  stores; push {t:vault_invite, setupId} ─────► wake
                                      GET /vault-invites  ◄────────────────────────  fetch own wrap
                                                                                     open, show, approve
                                      POST …/responses (ACCEPT sealed to replyKey) ◄─ accept
push {t:vault_response} ◄──────────── store
GET …/responses ───────────────────►  ACCEPT ciphertext
open, check, fill card "Unverified" … GV-61 number read over a call … Verified
```

---

## 2. Encodings

### 2.1 Canonical CBOR

All payloads are CBOR maps with **text keys**, written in RFC 8949 section 4.2.1 core
deterministic encoding, the same writer as the vault manifest (`../canonicalCbor.ts`):

- shortest integer and length heads, definite lengths only;
- map keys sorted by the bytewise order of their encodings (for text keys: shorter first, then
  bytewise);
- only unsigned integers, byte strings, text strings, arrays and maps. No negative integers, floats,
  booleans, `null`, tags or other simple values appear in this protocol.

**Reading rule (all clients, fail closed):** decode strictly (refuse indefinite lengths, non-minimal
heads, tags, floats, simple values, invalid UTF-8, duplicate keys, trailing bytes), check every
field against section 4, then **re-encode canonically and require byte equality** with the input.
A map with an unknown key, a missing required key, or a key of the wrong type is refused. Optional
keys are omitted when absent (never `null`).

Kotlin / Swift: any CBOR library is fine for reading if you apply the rule above; for writing,
sort keys yourself and emit definite lengths.

### 2.2 Other encodings

| Value | Encoding |
|---|---|
| fixed-size bytes in JSON (keys, ids, hashes, nonces, wraps) | lowercase hex, exact length; uppercase is refused |
| ciphertexts in JSON, the QR/link payload, a REVOKE in JSON | base64url (RFC 4648 section 5) **without padding**; refuse `=`, `+`, `/`, whitespace, a length ≡ 1 (mod 4), and non-zero unused trailing bits |
| times inside payloads and the QR | unix **seconds**, unsigned integer |
| times in the REST API | unix **milliseconds** (as the notify API: `serverTime`, `expiresAt`) |
| network | `"cardano-mainnet"`, `"cardano-preprod"`, `"cardano-preview"` (as the manifest and the notify API) |
| setupId | 16 random bytes chosen by the initiator |
| stake credential | 28 bytes: the key hash of a key-based stake credential (script stake credentials are not supported, as in notify) |
| labels (vault name, participant and inviter labels) | the label rules of `../labels.ts`: readers accept well-formed text of at most 64 UTF-8 bytes without C0/C1 controls and never change it; writers NFC-normalise, trim, and refuse format, private-use, unassigned and blank-looking code points; screens isolate and escape (`displayLabel`) |

### 2.3 Tags

Every hash, MAC, KDF and AAD input is domain-separated with an ASCII prefix that starts
`gero-vault-invite/v1|`. The prefixes are byte-exact, with no terminator other than what is shown.

| Use | Prefix |
|---|---|
| INVITE digest | `gero-vault-invite/v1\|INVITE\|` |
| ACCEPT digest | `gero-vault-invite/v1\|ACCEPT\|` |
| ACCEPT MAC | `gero-vault-invite/v1\|ACCEPT-MAC\|` |
| body AAD | `gero-vault-invite/v1\|<KIND>\|` with KIND ∈ `INVITE`, `LINK`, `ACCEPT`, `DECLINE`, `BINDING`, `SETUP-STATE` |
| wrap HKDF info and wrap AAD | `gero-vault-invite/v1\|WRAP\|<KIND>\|` |
| capability derivations (HKDF info, whole string) | `gero-vault-invite/v1\|LINK\|join-token`, `…\|LINK\|content-key`, `…\|LINK\|mac-key` |
| server decoys (HMAC input) | `gero-vault-invite/v1\|DECOY\|<network>\|` |

---

## 3. Keys and encryption

### 3.1 Device invite key

- 32 random bytes `s`; public `P = X25519(s, 9)` (RFC 7748; `s` is clamped by X25519 itself).
- A **usable** X25519 public key: 32 bytes, top bit (bit 255) clear, `u < p = 2^255 − 19`, and not
  one of the canonical small-order points:
  `00…00`, `01 00…00`,
  `e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800`,
  `5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157`,
  `ecff…ff7f` (p − 1). Every reader also refuses an all-zero shared secret.
- One key for the device's life. A device that loses it (reinstall) publishes a new one; invitations
  sealed to the old key are lost to that device and the initiator re-sends ("Remind" after a new
  directory lookup).

### 3.2 Seal (INVITE, ACCEPT, DECLINE, BINDING, SETUP-STATE)

Inputs: KIND, `setupId` (16 bytes), plaintext (canonical CBOR, section 4), recipients
`[(slot, R)]`. INVITE has exactly 5 recipients at slots 0 to 4 (the directory, section 7.4);
ACCEPT, DECLINE and BINDING have exactly 1, at slot 0: the initiator's reply key. SETUP-STATE has
exactly 1, at slot 0: the invite key of the one cosigner device it is for (section 9).

```
K        = 32 random bytes                     (content key)
N        = 24 random bytes
bodyAAD  = "gero-vault-invite/v1|<KIND>|" || setupId
ct       = XChaCha20-Poly1305(K, N, bodyAAD, plaintext)          (plaintext || 16-byte tag)

for each (slot, R):
  e        = 32 random bytes;  E = X25519(e, 9)
  ss       = X25519(e, R)                                        refuse if all zero
  wrapKey  = HKDF-SHA256(IKM = ss, salt = setupId,
                         info = "gero-vault-invite/v1|WRAP|<KIND>|" || slot(1 byte) || E || R, L = 32)
  wN       = 24 random bytes
  wrapAAD  = "gero-vault-invite/v1|WRAP|<KIND>|" || setupId || slot(1 byte)
  wrapped  = XChaCha20-Poly1305(wrapKey, wN, wrapAAD, K)          (48 bytes)
  wrap     = { slot, recipientKey: hex(R), ephemeralKey: hex(E), nonce: hex(wN), wrappedKey: hex(wrapped) }

sealed = { wraps: [wrap…], nonce: hex(N), ciphertext: base64url(ct) }
```

HKDF is RFC 5869 with HMAC-SHA256 (extract with the given salt, then expand; for L = 32 that is
`OKM = HMAC(HMAC(salt, ss), info || 0x01)`). XChaCha20-Poly1305 is the IETF construction
(libsodium `crypto_aead_xchacha20poly1305_ietf`).

A recipient is handed `{ wrap, nonce, ciphertext }` for its own key only. It checks
`wrap.recipientKey == own P` (else `WRONG_RECIPIENT`), recomputes `ss = X25519(s, E)` and
`wrapKey` with **its own** P as R, opens `K`, then the body. Any failure is `DECRYPT_FAILED`.

### 3.3 Plaintext caps

| KIND | max plaintext | max ciphertext (decoded) |
|---|---|---|
| INVITE, LINK | 6144 bytes | 6160 bytes |
| ACCEPT | 4096 bytes | 4112 bytes |
| DECLINE | 128 bytes | 144 bytes |
| BINDING | 3072 bytes | 3088 bytes |
| SETUP-STATE | 32768 bytes | 32784 bytes |

Readers check the decoded ciphertext length before decrypting.

### 3.4 Server decoys (reference for gero-sync)

```
scalar = HMAC-SHA256(serverSecret, "gero-vault-invite/v1|DECOY|<network>|" || credential(28) || slot(1))
decoy  = X25519(scalar, 9)
```

`serverSecret` is at least 32 random bytes, held only by gero-sync (a Kubernetes secret), and never
rotated casually: rotating it changes every decoy at once (see 8.3). `decoyInviteKey()` in
`seal.ts` is the reference; the vectors pin three decoys.

---

## 4. Payloads

`?` marks an optional key. `bstr N` is a byte string of exactly N bytes. Every payload starts with
`v: 1` (other values: `UNKNOWN_VERSION`) and `kind` (other values: `WRONG_KIND`), except the
signed wrappers, whose `body` does.

### 4.1 INVITE (initiator → cosigner; sealed as KIND `INVITE`, or `LINK` for the link copy)

```
SignedInvite = { body: InviteBody, sig: Attestation }

InviteBody = {
  v: 1, kind: "invite",
  network:      text,                       // section 2.2
  setupId:      bstr 16,
  vault: { name: label, template: "standard", threshold: uint, owners: uint },
  inviter: { label: label, stakeCredential: bstr 28, ? handle: text },
  ? invitee:    bstr 28,                    // the stake credential addressed; absent on a link copy
  participants: [ { label: label, status: "waiting" | "accepted" | "verified" } ],
  replyKey:     bstr 32,                    // the initiator device's invite key (usable X25519)
  vaultKeys: { payment: bstr 32, stake: bstr 32 },   // the initiator's vault keys, raw Ed25519
  revokeHash:   bstr 32,                    // SHA-256(revokeSecret), section 4.4
  issuedAt:     uint,
  expiresAt:    uint,
  ? role:       "viewer" | "proposer"       // section 12; absent for an owner, and then
                                            // invitee may be present; with it, never
}

Attestation = { method: 0 | 1, proof: bstr (1..2048) }
```

Rules (a reader refuses anything else):

- `template` is `"standard"` this round. `2 ≤ owners ≤ 20`, `2 ≤ threshold ≤ owners`.
- `participants` lists the other participants for display, never the inviter; at most
  `min(19, owners − 1)` entries. Status vocabulary is the canvas's (Waiting, Accepted, Verified);
  a declined cosigner is left out.
- `handle` matches `^\$[a-z0-9_.-]{1,15}$`. It is what the inviter's wallet resolved and is shown
  as "resolved by provider", never trusted.
- `vaultKeys.payment` and `vaultKeys.stake` are Ed25519 public keys in the prime-order subgroup
  (canonical, not small order, torsion-free: `isUsableEd25519Key` in `../attestation.ts`), and
  differ. Never an extended key, never an account or role key (#1683).
- `expiresAt > issuedAt` and `expiresAt − issuedAt ≤ 604800` (7 days), else `LIFETIME_TOO_LONG`.
- `revokeSecret` is 32 fresh random bytes **per sealed INVITE** (each cosigner's invitation and
  each link copy has its own); the initiator keeps it in its private store.

**Digest and signature.**
`inviteDigest = BLAKE2b-256("gero-vault-invite/v1|INVITE|" || canonicalCBOR(InviteBody))`.
`sig` is an attestation by the vault payment key named in `vaultKeys.payment` over that 32-byte
digest, in the stored form of `../attestation.ts`, with attested kind `invite`:

- method 0, CIP-8: `proof = [ bstr COSE_Sign1, bstr COSE_Key ]`, payload = the digest;
- method 1, expired transaction: auxiliary data `{ 18541: { 5: digest } }` (metadatum key 5 =
  invitation, 6 = acceptance), body naming the vault's network.

The credential the attestation must match is `BLAKE2b-224(vaultKeys.payment)`.

**Checks when opening** (`openSignedInvite`, in this order): canonical structure (above); the
channel's expectations (`setupId` the server filed it under → `WRONG_SETUP`; for a link copy also
the QR's `network` → `WRONG_NETWORK` and `replyKey` → `BAD_KEY`); `issuedAt ≤ now + 300` else
`NOT_YET_VALID`; `now < expiresAt` else `EXPIRED`; the attestation (`BAD_SIGNATURE`, with the
attestation's own code as detail). A link copy must also carry no `invitee` and must not expire
before the QR (`link.exp ≤ expiresAt + 300`).

### 4.2 ACCEPT (cosigner → initiator; sealed as KIND `ACCEPT` to `replyKey`)

```
SignedAccept = { body: AcceptBody, sig: Attestation, ? mac: bstr 32, ? binding: bstr }

AcceptBody = {
  v: 1, kind: "accept",
  network:         text,
  setupId:         bstr 16,
  invite:          bstr 32,       // the inviteDigest of the INVITE body being accepted
  label:           label,         // how the cosigner names themselves
  stakeCredential: bstr 28,       // the accepting wallet's, so the initiator can save a contact
  vaultKeys: { payment: bstr 32, stake: bstr 32 },   // the cosigner's vault keys for this vault
  device: { ed25519Pub: bstr 32, x25519Pub: bstr 32 },   // the accepting device (section 9)
  acceptedAt:      uint
}
```

- `acceptDigest = BLAKE2b-256("gero-vault-invite/v1|ACCEPT|" || canonicalCBOR(AcceptBody))`;
  `sig` attests it with the cosigner's vault payment key (attested kind `inviteAccept`, metadatum
  key 6). Accepting takes the cosigner's next free vault index (#1683) and needs a backed-up
  recovery phrase (#1742); that is client policy, not wire.
- `device` is always present: `ed25519Pub` is the device's vault device key (a usable Ed25519 key,
  9.1) and `x25519Pub` its invite key (3.1), where the initiator seals SETUP_STATE for this
  cosigner. The two differ.
- `binding` is the cosigner's device binding (9.1, a byte string), present **exactly** when the
  invitation says `owners == 2`; its checks are in 9.2 (`BAD_BINDING`).
- `mac` is present **exactly** when the cosigner joined by QR or link:
  `mac = HMAC-SHA256(macKey, "gero-vault-invite/v1|ACCEPT-MAC|" || acceptDigest)` (section 5).

**Checks when opening** (`openSignedAccept`): structure; `setupId`, `network` and `invite` equal to
the invitation the response was filed under (`WRONG_SETUP`, `WRONG_NETWORK`, `WRONG_INVITE`);
`acceptedAt ≤ now + 300` (`NOT_YET_VALID`); `acceptedAt < invite.expiresAt` (`EXPIRED`); MAC
verifies with the link's MAC key when the response came by link, and is absent otherwise
(`BAD_MAC`); the attestation (`BAD_SIGNATURE`); the binding, present or absent as the owner count
says, and valid (`BAD_BINDING`, 9.2). The initiator then also refuses vault keys that are already
in the setup (its own or another cosigner's).

### 4.3 DECLINE (cosigner → initiator; sealed as KIND `DECLINE`)

```
Decline = { v: 1, kind: "decline", setupId: bstr 16, invite: bstr 32 }
```

Nothing about the wallet. `invite` is the inviteDigest: only someone who decrypted the invitation
knows it, so gero-sync (which knows the initiator's public invite key) cannot forge a decline. No
reason is ever sent.

### 4.4 REVOKE (initiator → cosigner, through gero-sync, **not encrypted**)

```
Revoke = { v: 1, kind: "revoke", setupId: bstr 16, secret: bstr 32, revokedAt: uint }
```

Valid for an invitation iff the `setupId` matches and `SHA-256(secret) == revokeHash`
(`BAD_REVOKE`). It needs no signing approval (no password, no hardware tap) and cannot be forged by
gero-sync before the initiator publishes it. It carries nothing private. `revokedAt` is
informational: once published, the secret is known to gero-sync, so treat `revokedAt` as the
relay's word. Max 128 bytes.

---

## 5. QR and link

```
LinkPayload = { v: 1, kind: "link", network: text, setupId: bstr 16, replyKey: bstr 32, cap: bstr 32, exp: uint }

QR string  = "gvi1" || base64url(canonicalCBOR(LinkPayload))        (≈ 208 characters)
link       = "https://gerowallet.io/vault-invite#" || QR string
```

- `cap` is 32 fresh random bytes **per QR shown and per link copied**. The in-person QR changes
  after every scan that leads to an ACCEPT (UX rule 9): one QR fills one cosigner card.
- `exp`: a QR is short-lived (the extension uses 10 minutes); a copied link lives at most as long
  as its invitation. Readers refuse `now ≥ exp` (`EXPIRED`) and `exp > now + 7 days + 300 s`
  (`LIFETIME_TOO_LONG`).
- Parsing is exact: the input is either the QR string or the link with exactly that scheme, host
  and path; no whitespace, no query, nothing after the payload; at most 512 characters. A `gvi`
  prefix with another digit is `UNKNOWN_VERSION`.
- The fragment never reaches a web server. gerowallet.io's page reads nothing from it; with the
  extension installed the extension opens the invitation; without it the page shows the store
  link and says to open the same link again after installing (extensions have no deferred deep
  link).

Derivations (HKDF-SHA256, `IKM = cap`, `salt = setupId`, L = 32):

| Output | info | Who gets it |
|---|---|---|
| `joinToken` | `gero-vault-invite/v1\|LINK\|join-token` | gero-sync, when the joiner presents it; the initiator uploads only `joinTokenHash = SHA-256(joinToken)` |
| `contentKey` | `gero-vault-invite/v1\|LINK\|content-key` | never leaves devices; the link copy is sealed under it (KIND `LINK`, no wraps, `bodyAAD = "gero-vault-invite/v1\|LINK\|" \|\| setupId`) |
| `macKey` | `gero-vault-invite/v1\|LINK\|mac-key` | never leaves devices; authenticates the ACCEPT (4.2) |

The joiner seals its ACCEPT or DECLINE to `replyKey` **as read from the QR**, so the reply key is
authenticated by the in-person channel, not by gero-sync.

**GV-61, amendment 2 (decided 29 Nov 2026).** In a **two-owner** vault, a cosigner who joined by
scanning the in-person invite QR counts as verified, on both sides, recorded as a `qr`
verification over the final manifest's verification digest:

- **Initiator:** the ACCEPT came through a link this device made as an in-person QR (not a copied
  link) and its MAC verified under that QR's capability.
- **Cosigner:** this device's camera scanned the QR. A pasted code or link never counts, whatever
  it was copied from.

The QR carries the reply key and the capability over the in-person channel, the link copy is
sealed under that capability (so the inviter's vault keys the cosigner reads are the ones the
inviter's screen showed), and the MAC proves the ACCEPT came from whoever scanned it. A **copied
link never verifies**: it authenticates only whoever held it. In a vault with **three or more**
owners the QR only joins: the 40-digit number is still read with every other owner, because the
scan says nothing about the owners who were not in the room.

---

## 6. Flows (client side)

**Initiator, remote invite.**
1. `POST /vault-setups` with a fresh `setupId` and `expiresAt` (≤ 7 days).
2. Resolve the entry ("Name, $handle or address") to `(network, stakeCredential)` locally.
3. `POST /vault-invites/recipients` → 5 entries. Check each key is usable (a bad key is a broken
   server: stop).
4. Build the InviteBody (fresh `revokeSecret`, `invitee` = the credential), have the vault payment
   key attest it (one approval), seal to the 5 entries, `POST /vault-setups/{setupId}/invites`.
   Keep `inviteId`, the inviteDigest, `revokeSecret` and `expiresAt` in the private store.
5. On a `vault_response` push (or when the screen opens), `GET …/responses`, open each with the
   reply secret (`openAcceptResponse` / `openDeclineResponse`), dedupe by acceptDigest, and fill
   the card as Accepted + Unverified, or Declined.

**Initiator, QR or link.** Fresh `cap`, its own link copy (same as step 4 but no `invitee`, no
wraps: `sealWithLinkKey`), `PUT /vault-setups/{setupId}/links/{joinTokenHash}`, show the QR or copy
the link. After an ACCEPT through it, show a new QR (new `cap`) and `DELETE` the old link.

**Cosigner.** On a `vault_invite` push: `GET /vault-invites`, open each open invitation
(`openMailboxInvite`), show it (from a known contact or shared vault → "Needs you", otherwise →
"Requests"). Accept: next free index, vault keys, attestation, seal to `replyKey`,
`POST …/responses {kind: "accept", inviteId}`. Decline: `{kind: "decline", inviteId}`. By link:
`parseInviteLink`, `POST /vault-invites/by-link {joinToken}`, `openLinkInvite`, then answer with
`joinToken` and the MAC.

**Revoke.** `POST …/invites/{inviteId}/revoke` with the REVOKE (base64url). The cosigner device
shows "Revoked by <inviter label>" only after `openRevoke` succeeds against its stored invitation;
otherwise "no longer available".

Both sides dedupe by digest: gero-sync may redeliver anything.

---

## 7. gero-sync API

### 7.1 Common rules

- Base: the notify API, `https://sync.gerowallet.io/api/notify/v1`. Every route below is
  **signed exactly like `PUT /device`** (`RequestAuthenticator`): headers `X-Gero-Device`,
  `X-Gero-Ts`, `X-Gero-Nonce`, `X-Gero-Sig` over
  `gero-notify/v1|METHOD|PATH|TS|NONCE|sha256(body)`, the same order of checks, the same nonce
  store, the same per-IP and per-device limits. No query strings (`query_not_allowed`).
- The caller must be a registered device (`device_unknown` otherwise).
- JSON bodies, `Content-Type: application/json`, at most 16 KiB (`body_too_large`); unknown body
  fields are refused (`invalid_field`). Every success body carries `serverTime` (ms).
- Hex is lowercase; base64url as in 2.2. A path parameter that is not the right hex is
  `not_found`.
- Error envelope and existing codes as in the notify contract (`{ error: { code, message?, details? } }`).

New error codes:

| HTTP | code | When |
|---|---|---|
| 403 | `forbidden` | an owner-only route on a setup that exists and belongs to another device (only reachable by someone who already holds the random `setupId`) |
| 404 | `not_found` | unknown setup, invitation or link, or a caller that is not a recipient of that invitation (indistinguishable on purpose) |
| 409 | `setup_exists` | `POST /vault-setups` with a `setupId` owned by another device, or the same id with other values |
| 409 | `already_answered` | an invitation already accepted or declined, or a link already used |
| 409 | `already_joined` | an `accept` from a device that already filed one in this setup (two accounts of one profile): one device holds one owner of a vault (9.1) |
| 410 | `expired` | the setup, invitation or link has expired |
| 410 | `revoked` | the invitation was revoked or the setup deleted; for an invitation, `details.revoke` is the REVOKE (base64url) when the initiator published one |
| 422 | `too_many_pending` | the device already owns 10 open setups; `details = { limit: 10, open: [{ setupId, expiresAt }] }` (the device's own setups, so the UI can offer Cancel) |
| 422 | `limit_exceeded` | per-setup caps; `details.limit` is `invitesPerSetup` (19) or `linksPerSetup` (20) |
| 422 | `invite_key_missing` | `POST /vault-setups`, an invitation, a link or a reminder from (or for a setup owned by) a device that holds no invite key: every answer would be refused (`invalid_field: wraps`), so nothing is created. Register the key with `PUT /device` and try again |
| 429 | `rate_limited` | any rate limit in 7.6, with `Retry-After` |

### 7.2 Shared JSON shapes

```
Wrap      = { "slot": 0..4, "recipientKey": hex32, "ephemeralKey": hex32, "nonce": hex24, "wrappedKey": hex48 }
Sealed    = { "wraps": [Wrap…], "nonce": hex24, "ciphertext": base64url }
Delivery  = { "wrap": Wrap, "nonce": hex24, "ciphertext": base64url }
```

(`hexN` = 2N lowercase hex characters.) The server checks shapes and sizes only; it never
decrypts.

### 7.3 `PUT /device` (changed)

Body gains `"inviteKey": hex32` (optional). Present: stored, after the usable-key check of 3.1
(`invalid_field`, `details.field = "inviteKey"`). Absent: the device has no invite key and is never
a directory entry. `caps` gains `"vault_invites"`: vault pushes go only to devices that declare it
(as `announcements`). `DeviceView` echoes `"inviteKey": hex32 | null`.

The relay key signs the request, so the binding device ↔ invite key is as strong as the device
registration. Other parties learn invite keys only through gero-sync, which is untrusted anyway
(8.1).

### 7.4 `POST /vault-invites/recipients`: the directory

Request: `{ "network": text, "stakeCredential": hex28 }`

Response 200, for **any** well-formed request:

```
{ "network": text, "stakeCredential": hex28,
  "entries": [ { "slot": 0, "inviteKey": hex32 }, … exactly 5, slots 0..4 in order ],
  "serverTime": ms }
```

- Real entries: devices with a **verified** wallet link (`WalletControlProof`) to that network and
  stake credential, a current `inviteKey` and the `vault_invites` cap, that have not blocked the
  caller (7.5.9). Newest link first, ties by `deviceId`; at most 5. They take slots 0..k−1.
- Slots k..4: decoys (3.4).
- Same status, shape, size and work for every credential: compute all five decoys on every
  request and only then substitute real keys; no early return, no cache that only real
  credentials hit.

### 7.5 Routes

All owner-only routes answer `forbidden` to another device. `{setupId}` is hex16,
`{inviteId}` hex16 (server-random), `{joinTokenHash}` hex32.

1. **`POST /vault-setups`**, body `{ "setupId": hex16, "network": text, "expiresAt": ms }`.
   `expiresAt` in `(now, now + 7 d + 5 min]` else `invalid_field`. 201 `SetupView`
   `{ setupId, network, state: "open", createdAt, expiresAt, serverTime }`; the same request
   again by the same device is 200 with the same view; otherwise `setup_exists`. At most 10 open
   setups per device (`too_many_pending`).

2. **`POST /vault-setups/{setupId}/invites`** (owner), body
   `{ "stakeCredential": hex28, "wraps": [5 × Wrap], "nonce": hex24, "ciphertext": base64url ≤ 6160 bytes decoded }`.
   Exactly 5 wraps, slots 0..4 once each. **202 always**
   `{ "inviteId": hex16, "expiresAt": ms, "serverTime": ms }`, whether or not any device matches,
   with comparable timing (store first, fan out asynchronously). Delivery: every device that has a
   verified link to (setup network, credential), whose current `inviteKey` equals some wrap's
   `recipientKey`, that has the cap and has not blocked the sender, gets that wrap and a push.
   The server never refuses or reorders a wrap because a `recipientKey` is not current (that would
   tell the sender which slots are real). A second invitation to the same credential in the same
   setup replaces the open one (old state `replaced`). At most 19 open invitations per setup.

3. **`POST /vault-setups/{setupId}/invites/{inviteId}/remind`** (owner), empty JSON object
   `{}`. 202 `{ serverTime }`; re-pushes to the current recipients; at most once per 6 h per
   invitation (`rate_limited`).

4. **`POST /vault-setups/{setupId}/invites/{inviteId}/revoke`** (owner), body
   `{ "revoke": base64url ≤ 128 bytes decoded }`. 200 `{ inviteId, state: "revoked", serverTime }`.
   Stores the REVOKE opaque (it is checked by the cosigner, not the server), deletes the
   ciphertext after the grace (7.7). Revoking an answered invitation is `already_answered`.

5. **`PUT /vault-setups/{setupId}/links/{joinTokenHash}`** (owner), body
   `{ "nonce": hex24, "ciphertext": base64url ≤ 6160 bytes decoded, "expiresAt": ms ≤ setup's }`.
   201 new / 200 same `{ joinTokenHash, state: "open", expiresAt, serverTime }`. At most 20 open
   links per setup.

6. **`DELETE /vault-setups/{setupId}/links/{joinTokenHash}`** (owner). 204. Withdrawn.

7. **`GET /vault-invites`**. 200 `{ "invites": [InviteView…], "serverTime" }`, newest first, at
   most 50:
   ```
   InviteView = { inviteId, setupId, network, stakeCredential,
                  state: "open" | "accepted" | "declined" | "revoked" | "expired" | "replaced",
                  createdAt, expiresAt, ? answeredAt, ? answeredHere: bool,
                  ? delivery: Delivery,          // state "open" only: this device's own wrap
                  ? revoke: base64url }          // state "revoked", when published
   ```
   Lists invitations to credentials this device has a verified link to **now** and holds a wrap
   for; a device whose link was deleted sees nothing more. Closed ones stay listed 7 days after
   closing, without ciphertext, so another device can say "already accepted".

8. **`POST /vault-invites/by-link`**, body `{ "joinToken": hex32 }`. 200
   `{ setupId, network, expiresAt, nonce, ciphertext, serverTime }` (the link copy). `not_found`
   (unknown or withdrawn), `already_answered` (used), `expired`, `revoked` (setup deleted). The
   server compares `SHA-256(joinToken)` with stored hashes in constant time and never stores or
   logs the token.

9. **`POST /vault-invites/{inviteId}/block`** (a recipient device), `{}`. Blocks the sending
   device for the credential(s) this device received the invitation under, for 90 days: its
   directory lookups get decoys there, and its later invitations are accepted (202) and dropped.
   `200 { blockId: uuid, expiresAt: ms }` (blocking again returns the existing block's id); a
   gero-sync from before block ids answers 204 with no body, and clients take both.

10. **`POST /vault-setups/{setupId}/responses`**, body
    `{ "kind": "accept" | "decline" | "binding", ? "inviteId": hex16, ? "joinToken": hex32, "wraps": [1 × Wrap], "nonce": hex24, "ciphertext": base64url }`.
    Exactly one of `inviteId` / `joinToken`, except `binding`, which carries neither (below). The one wrap is slot 0 and its `recipientKey` must be
    the owner device's current `inviteKey` (`invalid_field`). Ciphertext ≤ 4112 bytes decoded for
    accept, ≤ 144 for decline, ≤ 3088 for binding.
    - With `inviteId`: the caller must be a current recipient (else `not_found`); the invitation
      must be open (`already_answered`, `expired`, `revoked`).
    - With `joinToken`: it must hash to an open link of this setup (`not_found`,
      `already_answered`, `expired`); the link becomes `used`.
    - `kind: "binding"` (section 9): `inviteId` or `joinToken` present is `invalid_field`. Only a
      device that filed an `accept` in this setup (else `not_found`), while the setup exists and has
      not expired (`expired`; a closed setup is fine). One binding per device per setup: a new one
      replaces the previous row and gets a new `responseId`.
    202 `{ "responseId": hex16, "serverTime" }`; push `vault_response` to the owner device.

11. **`GET /vault-setups/{setupId}/responses`** (owner). 200
    ```
    { setupId, network, state: "open" | "closed" | "expired", expiresAt,
      invites:   [ { inviteId, stakeCredential, state, createdAt, ? answeredAt } ],
      links:     [ { joinTokenHash, state: "open" | "used" | "withdrawn" | "expired", expiresAt } ],
      responses: [ { responseId, kind, ? inviteId, ? joinTokenHash, receivedAt, delivery: Delivery } ],
      serverTime }
    ```
    A `binding` response carries neither `inviteId` nor `joinTokenHash`.

12. **`DELETE /vault-setups/{setupId}`** (owner). 204. Closes the setup (the vault was created, or
    the initiator cancelled): open invitations become `revoked` (with no REVOKE unless route 4 ran
    first), open links `withdrawn`, the setup stops counting toward the 10.

13. **`PUT /vault-setups/{setupId}/state/{responseId}`** (owner; section 9), body
    `{ "seq": 1 .. 2147483647, "wraps": [1 × Wrap], "nonce": hex24, "ciphertext": base64url ≤ 32784 bytes decoded }`.
    One request per joined cosigner. This route alone takes a JSON body of up to 64 KiB.
    `{responseId}` (hex16) must be an `accept` response of this setup (`422 invalid_field`,
    `details.field = "responseId"`). The wrap is slot 0 to that responder device's **current**
    invite key (`422 invalid_field`, `details.field = "wraps"`, also when that device is gone).
    `seq` must be greater than the one stored for this `responseId` (`409 stale_seq`); the PUT
    replaces that one item. Another device or an unknown setup is `not_found`; an expired setup
    `expired`. Checks run in the order: body, owner, expiry, rate limit, responseId, wraps, seq.
    202 `{ serverTime }`; push `vault_setup_state` to that responder device.

14. **`GET /vault-setup-states`** (any registered device; section 9). 200
    `{ "states": [ { setupId, responseId, seq, postedAt, delivery: Delivery } ], "serverTime" }`:
    every stored item addressed to the calling device, across setups (closed and expired ones
    included), newest first, at most 20. Clients filter by `setupId` and `seq`.

15. **`GET /vault-blocks`** (any registered device). 200
    `{ "blocks": [ { blockId, network, createdAt, expiresAt } ], "serverTime" }`: the calling device's
    live blocks, newest first, at most 200. Never the blocked device or the credential.

16. **`DELETE /vault-blocks/{blockId}`**. 204; unknown, expired or another device's is `not_found`.
    The sender device's lookups and invitations reach the blocker again at once.

**Blocking an address is the client's job.** gero-sync never sees who an invitation is from (the
inviter's stake credential is inside the sealed INVITE), so routes 9, 15 and 16 are a delivery
filter on one sender device. A client keeps its own list of blocked inviter credentials per network
(never anywhere a web page can read) and, for an invitation whose signed `inviter.stakeCredential`
is on it: stores it as ended, shows it nowhere (no list, no inbox row, a silent generic
notification for the push), offers no Join when it is opened from a link or QR, and **never
answers it**: no DECLINE goes out, so the inviter learns nothing. Unblocking removes the entry and
deletes the server blocks it holds ids for.

### 7.6 Rate limits (initial values, server configuration)

| Scope | Limit |
|---|---|
| directory lookups per device | 60 / hour, 300 / day |
| invitations created per device | 30 / hour |
| invitations to one (network, credential), all senders | 20 / day |
| invitations to one (network, credential) from one device | 3 / day |
| remind | 1 per invitation per 6 hours |
| `by-link` per device | 30 / hour |
| responses per device | 30 / hour |
| `GET /vault-invites`, `GET …/responses`, `GET /vault-setup-states` per device | 120 / hour |
| setup states (`PUT …/state/…`) per device | 120 / hour |

The per-credential limits answer `rate_limited` whatever the credential: they count invitations,
not devices, so they reveal nothing.

### 7.7 Retention

| Data | Deleted |
|---|---|
| invitation ciphertext and wraps | at accept, decline, revoke, replace or setup delete + **10 min** grace; at expiry |
| link ciphertext | at use or withdrawal + 10 min; at expiry |
| response ciphertext | setup delete + 24 h, or setup expiry + 24 h |
| binding ciphertext | 24 h after the later of its receipt and the setup's close, or 24 h after the setup expires. The initiator fetches a binding on the push and on every responses read, and keeps it |
| setup state items | 24 h after the setup closes or expires |
| metadata (states, times, credential, device ids, REVOKE, join token hashes) | setup expiry or delete + 7 days |
| blocks | 90 days |

Never logged in any form: ciphertexts, wraps, join tokens, REVOKE payloads. Invite keys and stake
credentials only at debug level and only hashed.

### 7.8 Push

Category **`vault_invite`**, on by default, switchable per device. Three types:

| `t` | To | When |
|---|---|---|
| `vault_invite` | each matching recipient device | invitation created, reminded |
| `vault_response` | the setup's owner device | a response filed (a binding included) |
| `vault_setup_state` | the responder device a state is addressed to | a setup state stored (section 9); also carries `seq` |

Payload: the standard envelope keys every notify push carries (`v`, `c = "vault_invite"`, `e`,
`ts`, `exp`, `d = "vault"`) plus **only** `t` and `setupId` (hex16). No `w`, no text, no amounts,
no inviter. `e = hex(SHA-256(t + "|" + setupId))[0:32]` (collapse per setup); `exp` = the
invitation's expiry. APNs: `mutable-content: 1` and the generic `PUSH_VAULT_INVITE_*` /
`PUSH_VAULT_RESPONSE_*` / `PUSH_VAULT_SETUP_STATE_*` loc keys; FCM: a data message; Web Push: the encrypted JSON. Clients fetch
and decrypt before showing text ("Adam invited you to co-sign Ops petty cash"), else the generic
line ("You have a vault invitation").

---

## 8. Threat notes

### 8.1 gero-sync and the directory are untrusted

- gero-sync can drop, delay, reorder, replay and misattribute anything. It cannot read a payload
  sealed to a real device key, forge an INVITE or ACCEPT (attested by vault payment keys), forge a
  DECLINE (needs the inviteDigest) or a REVOKE before it is published (needs the revoke secret),
  or forge a link-path ACCEPT (needs the MAC key, which never leaves devices).
- **An active gero-sync can man-in-the-middle a remote invitation**: it answers the directory with
  its own keys, reads the invitation, and can present the cosigner a different vault signed by a
  key it controls, or the initiator a different "cosigner". This is why the **GV-61 ceremony is
  the trust anchor**: the 40-digit number covers every participant's vault keys, so a substituted
  key is caught before funding (#1729, adversarial tests in #1772 / #1773). Confidentiality
  against gero-sync holds only while gero-sync is honest-but-curious.
- Labels, handles and stake credentials inside an invitation are self-declared by the inviter.
  Only "known contact or shared vault" moves an invitation from Requests to Needs you, and that is
  decided on the device.

### 8.2 What gero-sync sees

Device ids and invite keys; for each setup: owner device, network, `setupId`, times, the recipient
stake credentials, which devices fetched what and when, sizes, join token hashes (and a token when
presented), REVOKE payloads, response kinds (accept/decline). Never: vault names, labels,
participants, vault keys, digests, the capability, the content or MAC keys.

### 8.3 Decoys and enumeration

The directory always answers 5 well-formed keys, so a sender cannot tell whether a credential has
Gero devices, and the invitation answer (202) and timing are the same. Residual leaks, accepted
for this round:

- **Change over time.** Decoys are stable per (network, credential, slot); real entries change
  when a device links, unlinks or rotates its key. A sender who queries the same credential
  repeatedly can see a change and infer real devices. Rate limits bound this; rotating the decoy
  secret changes every credential at once and hides nothing.
- **Answers.** An ACCEPT or DECLINE proves a device read the invitation. A sender learns nothing
  from silence.
- **Timing.** Mitigated by constant work (7.4) and asynchronous fan-out (7.5.2); gero-sync tests
  compare timings (GV-86 acceptance).

### 8.4 Links

- A link or QR is a bearer capability: whoever holds it can fetch the copy and answer once. The
  MAC proves the answer came from a holder of that capability, not who they are; a forwarded link
  can be used by the wrong person, which the number ceremony catches (that person cannot read the
  right key set back on a call with the initiator).
- The fragment does not reach gerowallet.io; the join token reaches gero-sync only when presented,
  and only its hash is stored.

### 8.5 Keys at rest and forward secrecy

The device invite secret is static: whoever later steals it can open stored invitations sealed to
it. Ciphertexts are therefore deleted early (7.7), and the invitation carries nothing that lets a
reader spend: only vault public keys, which go into the manifest anyway. Wraps use a fresh
ephemeral per recipient. Responses are sealed to the initiator's static key under the same rule.

### 8.6 Replay

Every AAD, HKDF info and digest names `setupId` and the KIND; the wrap key also binds the slot and
both public keys. A replayed invitation or response is a duplicate (dedupe by digest). An ACCEPT
names the exact invitation (digest) and its terms (vault name, threshold, owners), so it cannot be
moved to another setup or to changed terms.

---

## 9. Device bindings and setup state

Decided 29 Nov 2026 (GV-22, #1690, D1 to D3). This section is what lets deposits open for a vault
set up by invitation: every owner's device binding reaches every owner, in a manifest each device
checks itself.

### 9.1 Why, and the vault device key (D1)

A device binding (`DeviceBindingBody`, `../manifest.ts`) contains the `vaultId`, and the vault id
hashes every owner's keys. So:

- In a **two-owner** vault the cosigner knows both key sets at ACCEPT time (the invitation carries
  the inviter's vault keys) and makes its binding then: it rides in the ACCEPT (9.2).
- In a vault with **three or more** owners no cosigner knows the others' keys until the initiator
  holds every ACCEPT. The initiator sends the manifest to each cosigner (SETUP_STATE `bindings`),
  each cosigner answers with a BINDING, and the initiator sends the final manifest (SETUP_STATE
  `final`).
- In both cases the initiator's own binding can only be made after the last ACCEPT, and reaches
  the cosigners in a SETUP_STATE.

**The vault device key.** Each device (extension profile, phone) holds one random Ed25519 key, the
vault device key: created on first use, kept for the device's life, in the same private store as the
device invite key (3.1) and never anywhere a page or a content script can read. It is **not** the
notify relay key: resetting notifications never re-keys a vault device.

**One device, one owner.** A device's vault device key sits in one owner's binding of a vault. A
client refuses to accept an invitation of a setup that another wallet on the same device already
joined or started, before sending anything; gero-sync refuses the second accept as well
(`409 already_joined`).

In a binding: `ed25519Pub` is the vault device key; `x25519Pub` is the device invite key (3.1);
`deviceId = SHA-256(ed25519Pub)[0:16]`; `role` is `"owner"`; `label` is how the owner named
themselves; `bindingVersion` is 1.

- `deviceSig` = Ed25519 by the vault device key over
  `bindingDeviceDigest = BLAKE2b-256("gero-vault/v1|binding-device|" || canonicalCBOR(body))`.
- `attestation` = the owner's attestation by their **vault payment key** over
  `bindingDigest = BLAKE2b-256("gero-vault/v1|binding|" || canonicalCBOR(body))`, attested kind
  `binding` (metadatum key 0), in the stored form of `../attestation.ts`. The extension makes
  CIP-8 (method 0), as for INVITE and ACCEPT.

**A binding on the wire** is a byte string: the canonical CBOR of the binding exactly as the manifest
writes one entry of `devices` (`encodeParticipantBinding`): the body fields, `deviceSig`,
`attestation: { method, proof }` and `admittedBy: {}`. Readers decode it with the manifest's own
rules and require byte equality after re-encoding (`BAD_BINDING` otherwise). At most 3,072 bytes.

**Checks on any binding** (`checkOwnerBinding`; each failure is `BAD_BINDING`): `role` is `owner`;
`vaultId` is the one the checker computed from the owners' keys; `vaultKeys` are exactly that
owner's; when the owner named a device (an ACCEPT's `device`), `ed25519Pub` and `x25519Pub` equal
it; `deviceSig` verifies; the attestation verifies against `BLAKE2b-224(vaultKeys.payment)`.

**The vault of a setup.** The standard template, `threshold` of the owners, each script's key
hashes sorted bytewise (`../scripts.ts`), so every owner computes the same scripts and vault id
from the same keys, whatever order they joined in.

### 9.2 ACCEPT (changes 4.2)

`AcceptBody.device` is always present and is inside the attested body, so gero-sync cannot swap
it. `SignedAccept.binding` (a byte string, 9.1) is present **exactly** when the invitation says
`owners == 2`. Opening checks, after those of 4.2: presence as above; the vault id of the inviter's
keys and the ACCEPT's keys at the invitation's threshold; then the binding checks of 9.1 with the
ACCEPT's own `vaultKeys` and `device`.

Measured (the `bindings.twoOwner.accept` vector, CIP-8 attestations): a two-owner ACCEPT with its
binding is **1,306 bytes** of plaintext (1,322 of ciphertext); the binding alone is 673. The cap of
4,096 leaves room for expired-transaction attestations and long labels.

### 9.3 BINDING (cosigner to initiator; sealed as KIND `BINDING` to `replyKey`)

```
Binding = { v: 1, kind: "binding", setupId: bstr 16, seq: uint, binding: bstr }
```

`seq` is the SETUP_STATE `seq` it answers (`1 ≤ seq ≤` the last one the initiator sent, else
`BAD_FIELD`). `binding` as in 9.1. The initiator finds the cosigner by the binding's vault payment
key (a key of nobody in the setup is `BAD_BINDING`) and runs the checks of 9.1 against that
cosigner's ACCEPT (keys and `device`) and the vault id it computed. Plaintext at most 3,072 bytes.

Making the binding needs the cosigner's vault payment key, so on a wallet that asks for a
credential this is **one approval** after the `bindings` state arrived.

### 9.4 SETUP_STATE (initiator to one cosigner; sealed as KIND `SETUP-STATE`)

```
SetupState = { v: 1, kind: "setup-state", setupId: bstr 16, seq: uint (1 .. 2^31 − 1),
               status: "bindings" | "final", manifest: bstr }

SetupState = { v: 1, kind: "setup-state", setupId: bstr 16, seq: uint,
               status: "cancelled", secret: bstr 32 }                    (9.8)
```

Sealed to that cosigner's `device.x25519Pub` (one wrap, slot 0). `manifest` is the canonical CBOR
of the `VaultManifest` (`encodeManifest`), version 1. Plaintext at most 32,768 bytes (a manifest
of 20 owners with one binding each is about 19 KiB).

- `bindings`: only for three or more owners, or when keyless joiners are in the setup (section 12). The manifest carries the initiator's binding and any
  cosigner bindings already received.
- `final`: every owner entry carries at least one binding.

**Cosigner checks** (`openSetupState`, in this order): the `setupId` is one it accepted
(`WRONG_SETUP`); `seq` is above the last one applied (`STALE_SEQ`: ignored); the manifest is on
the invitation's network (`WRONG_NETWORK`), version 1, with owners only (and in `final` the
viewers and proposers of section 12), the standard template,
the invitation's threshold and owner count (`BAD_MANIFEST`); its own entry holds exactly the vault
keys it accepted with, and the inviter's entry the keys the INVITE carried (`BAD_MANIFEST`); the
scripts and the vault id are the ones these owners' keys give, computed by the cosigner
(`BAD_MANIFEST`); every binding present passes 9.1 for its own entry (`BAD_BINDING`); `bindings`
is refused for two owners (`BAD_FIELD`); `final` needs a binding for every owner, this device's
own among them (`BAD_MANIFEST`).

### 9.5 After `final`

Each device runs the manifest acknowledgement (`../manifestCheck.ts`) with its own keys and stores
the manifest with its vault record (a cosigner of a vault with three or more owners saves the
vault record here: it could not build one before). The funding gate is
`fundingVerified(manifest, ack, records)`: the acknowledgement of that manifest, every owner with
an attested binding, and every other owner verified (the number, or 5's in-person QR). The
acknowledgement is not stored: a device keeps what it needs to make it again (its own CIP-1854
account public key, its index, its device keys) and re-runs the check.

### 9.6 Flows

**Initiator.** After the last ACCEPT: compute the vault, make its own binding (one attestation,
its vault payment key), build the manifest, and `PUT …/state/{responseId}` once per joined
cosigner (7.5.13). Two owners: `final` at `seq` 1. Three or more: `bindings` at `seq` 1, collect
BINDING responses from `GET …/responses` (`kind: "binding"`), then `final` at the next `seq`.
Each PUT is retried on its own until gero-sync answers 202; `409 stale_seq` means it already
holds that state (a lost answer). A cosigner whose PUT keeps failing stays "waiting" without
holding the others. The setup is left open on gero-sync until it expires, so states and bindings
keep flowing after the vault was saved; its unused links are withdrawn. An initiator whose vault
key closed before it made its own binding (a restart) is asked for its credential again, on the
Create page or on the saved vault's own screen.

**Cosigner.** On a `vault_setup_state` push, and whenever the mailbox is read:
`GET /vault-setup-states`, take the newest item of each joined setup, open and check it (9.4).
`bindings`: make the binding (one approval) and `POST …/responses {kind: "binding"}`; sent again
until it is taken (gero-sync keeps one per device). `final`: acknowledge, store. A state is gone
from gero-sync 24 h after its setup closes or expires (7.7): a cosigner who was offline for longer
stays waiting, and the vault stays closed to deposits on that device.

### 9.7 What gero-sync sees more

For each setup: which accept a state is addressed to, its `seq`, sizes and times, and that a
device filed a binding. Never a binding, a manifest, a vault id or a device key: all are inside
sealed payloads. It can drop or delay a state (the vault stays closed to deposits, nothing worse)
and cannot forge one: a manifest must recompute from keys the cosigner already holds, and every
binding is attested by its owner's vault payment key. It can replay an old state (ignored by
`seq`) and cannot move one to another setup or cosigner (AAD and wrap bind both).

### 9.8 A cancelled setup (`status: "cancelled"`)

gero-sync's `DELETE /vault-setups/{setupId}` revokes **open** invitations only, and an answered one
cannot be revoked (`already_answered`). A cosigner who joined by QR or link has no invitation row at
all. So a cosigner who already joined would wait for a vault that never comes. The initiator tells
them itself, through the same relay:

- **Payload.** `status: "cancelled"`, `secret` = the 32-byte revoke secret of the very INVITE (the
  mailbox invitation, the one a reminder replaced, or the link copy) that cosigner accepted, and **no
  `manifest`**. A `cancelled` state with a manifest, or without a secret, is `BAD_FIELD`; so is a
  `bindings` or `final` state that carries a secret.
- **Proof.** The cosigner takes it only when the setup is the one it joined (`WRONG_SETUP`), the
  `seq` is above the last state applied (`STALE_SEQ`), and `SHA-256(secret)` equals the `revokeHash`
  of the invitation it accepted (`BAD_REVOKE`): the same check as a REVOKE (4.4). Only the initiator
  holds that secret, so gero-sync cannot cancel a setup in its name. An initiator therefore keeps
  the revoke secret of every invitation **and of every link copy** (private store), and with each
  ACCEPT which of them it answered.
- **Initiator.** On cancel, for every joined cosigner, one `PUT …/state/{responseId}` with the `seq`
  after every state sent before, **before** the `DELETE` (the route also takes it on a closed setup;
  only an expired one refuses). Retried like any state: a failed PUT is sent again later,
  `409 stale_seq` reads as sent. A setup whose vault was saved is never cancelled this way.
- **Cosigner.** The join ends (the client's `cancelled` state): its vault index is released, and a
  binding or a manifest it held for the setup is dropped. A cosigner that already stored the vault
  from a `final` state ignores a cancel: that setup was completed.
- A cosigner whose secret the initiator no longer holds is not told; its join ends when the
  invitation expires, as before.

---

## 10. Open questions

1. **GV-61 amendment 2** (#1771): **decided 29 Nov 2026.** In a two-owner vault a cosigner who
   joined by scanning the in-person invite QR is verified on both sides; a copied link never is;
   three or more owners still read the number (section 5).
2. **"Already accepted on another device: name that device"** (GV-85 edge states): gero-sync has
   no device names. Proposal: `answeredHere` only, and the UI says "on another of your devices".
3. **Setup state relay**: **decided 29 Nov 2026** (GV-22, #1690): the light relay of section 9
   (`PUT …/state/{responseId}`, `GET /vault-setup-states`, a `binding` response). Still open, for
   the vault rooms (GV-04, GV-05, #1673): moving these payloads into the durable vault store, and
   bindings for a vault set up by pasting keys (no invitation, so no channel). Telling a joined
   cosigner that the setup was cancelled is 9.8.
4. **Hardware wallets**: both attestation methods are allowed; which devices can sign an
   invitation or acceptance waits on GV-06 (#1674).
5. **Directory change leak** (8.3): accept, or have devices rotate invite keys on a schedule
   (costs lost invitations), or answer stale-looking directories for unchanged ones. Needs a
   decision with the #1731 threat-model review.
6. **Backup template**: invitations carry `template: "standard"` only.

---

## 11. Test vectors

`__fixtures__/invite-vectors.json`, checked by `inviteVectors.spec.ts`:

- `deviceKeys`, `decoys`, `directory`: X25519 keys, three server decoys and the 5-slot directory.
- `invite`: the body (readable and CBOR), digest, CIP-8 and expired-transaction signed forms, and
  the full 5-slot seal with per-wrap intermediates (`ephemeralKey`, `sharedSecret`, `wrapKey`,
  `wrapAad`) so a port can locate ECDH vs HKDF vs AEAD faults.
- `link`: fields, QR payload, URL, CBOR, `joinToken`, `joinTokenHash`, `contentKey`, `macKey`, and
  the link copy (body, digest, signed CBOR, sealed).
- `accept` (both signature methods, sealed), `linkAccept` (with MAC), `decline`, `revoke`.
- `negative`: 61 inputs every reader must refuse, each with its `target` and refusal `code`
  (targets: `link`, `signedInvite`, `signedAccept`, `delivery`, `revoke`, `x25519`, `base64url`;
  the spec's switch shows the exact call for each).
- `bindings` (section 9): the three devices' vault device keys; `twoOwner` (the invitation, the
  cosigner's binding with its two digests, the ACCEPT that carries it with its measured size, and
  the `final` state sealed for the cosigner, and the `cancelled` state with its secret and the
  revoke hash it opens); `threeOwner` (each owner's binding, the `bindings` state, the cosigner's
  BINDING, the `final` state, each sealed); and its own `negative` list of 23 inputs (targets:
  `accept`, `acceptThree`, `binding`, `setupState`, `setupStateTwo`).
- `keyless` (section 12): a two-owner vault with a viewer and a proposer invited by link: the four
  devices' keys, both role invitations, both keyless ACCEPTs (digest, device signature, MAC), the
  keyless body digests, the `bindings` state to the cosigner (with the proposer to admit) and to the
  keyless devices, the cosigner's BINDING with its admission (and its size), both keyless BINDINGs,
  the `final` state; and its own `negative` list of 29 inputs (targets: `keylessAccept`,
  `keylessBinding`, `admissions`, `keylessState`, `ownerState`, `ownerAccept`, `invite`,
  `inviteOpen`; a case with a `field` must be refused for that rule). Plaintexts only: the seal
  is that of section 3, with the kinds named in section 12.

Every secret is `BLAKE2b-256("gero-vault-invite vectors|<label>")`; the vault keys are the manifest
specs' test participants. The spec also re-derives every sealed object from the file alone with
libsodium and a hand-written HKDF over HMAC-SHA256, independent of this module's code.
Regenerate only after a deliberate contract change:
`WRITE_INVITE_VECTORS=1 npx vitest run src/shared/gerovault/invite/inviteVectors.spec.ts`.

---

## 12. Viewers and proposers at setup (GV-153, added 4 Dec 2026)

Decided 3 Dec 2026 (#1928, decisions A and (i)): a **viewer** (follows the vault) and a **proposer**
(prepares requests, GV-111) join **at setup only**, by QR or link. Neither holds a vault key, so
neither signs with one: the vault device key (9.1) signs for them. Nothing here changes an owner's
bytes: an INVITE without `role`, an ACCEPT, a BINDING without `admissions` and a SETUP_STATE without
`proposers` are exactly as before.

### 12.1 INVITE

`role: "viewer" | "proposer"` (4.1). An invitation with a role is a link copy: `invitee` absent
(`BAD_FIELD`). One QR or link per keyless invitee, as for an owner. At most 20 viewers and 10
proposers per setup (the manifest's bounds, and the size of 12.7); they take no owner slot and the
relay waits for owners only. One device joins a setup once, in one role: the initiator refuses a
second ACCEPT from a device key already in the setup.

- **Opening fails closed.** `openSignedInvite` (and `openLinkInvite`) refuse an invitation with a
  role unless the caller lists that role (`roles`; owner only by default): `BAD_FIELD`, `body.role`.
  A client without this section therefore never answers a viewer's or proposer's link as an owner.
- **An owner ACCEPT never answers it.** The initiator opens a response to a role invitation with
  `inviteRole` set, and `openSignedAccept` then refuses whatever it holds (`BAD_FIELD`, `role`): the
  holder of a viewer link has its MAC key, and could otherwise seat itself as an owner.

### 12.2 KEYLESS ACCEPT (keyless joiner → initiator; sealed as KIND `ACCEPT`)

```
SignedKeylessAccept = { body: KeylessAcceptBody, deviceSig: bstr 64, mac: bstr 32 }

KeylessAcceptBody = {
  v: 1, kind: "accept-keyless",
  network:    text,
  setupId:    bstr 16,
  invite:     bstr 32,                     // the inviteDigest of the invitation it answers
  role:       "viewer" | "proposer",        // the role that invitation named
  label:      label,                        // how the joiner names its device
  device: { ed25519Pub: bstr 32, x25519Pub: bstr 32 },
  acceptedAt: uint
}
```

- `keylessAcceptDigest = BLAKE2b-256("gero-vault-invite/v1|ACCEPT-KEYLESS|" || canonicalCBOR(body))`.
- `deviceSig` = Ed25519 by `device.ed25519Pub` (the vault device key) over that digest.
- `mac` = `HMAC-SHA256(macKey, "gero-vault-invite/v1|ACCEPT-MAC|" || digest)`, always (link only).
- Filed as gero-sync response kind `accept` with the link's `joinToken` (7.5.10), so no relay change.
- `label` is already in its written form (`writeLabel`: NFC, trimmed, no format, separator,
  private-use or unassigned character), else `BAD_FIELD` `body.label`: it becomes the binding's
  label, and a label only the read rule takes would make the body unbuildable for everyone. The
  same holds for each label in `proposers` (12.4).
- **Checks** (`openSignedKeylessAccept`): structure; `setupId`, `network`, `invite` (`WRONG_*`);
  `role` equal to the invitation's (`BAD_FIELD`); `acceptedAt` ≤ now + 300 (`NOT_YET_VALID`) and before the
  invitation's expiry (`EXPIRED`); the MAC (`BAD_MAC`); `deviceSig` (`BAD_SIGNATURE`).

- **Not taken.** An ACCEPT that comes after the bindings round started, from a device key (Ed25519
  or X25519) already in the setup, or past the bounds, is not used. Neither is a joiner the initiator
  removes before the round. Each is sent one `cancelled` state (9.8) proven by its link's revoke
  secret, at `seq` 2³¹ − 1, so its device stops waiting. The initiator withdraws its open viewer
  and proposer links when the round starts. A keyless join that hears nothing ends a week after
  its invitation expired.

### 12.3 The keyless binding body

`keylessBody = deviceBinding({ vaultId, role, ed25519Pub, x25519Pub, label })`, `bindingVersion` 1,
no credential and no vault keys (`../manifest.ts`). It is fixed by the ACCEPT and the vault id, so
the initiator and every owner compute it themselves; the keyless device only signs it.

### 12.4 The bindings round with keyless joiners

After the last owner's ACCEPT, the initiator runs a `bindings` round (9.4) whenever a keyless joiner
is in the setup, **two owners included**:

- To each keyless joiner, `bindings` with the owners-only manifest. It checks the state against
  the invitation (network, threshold, owner count, the inviter's keys, the scripts and vault id
  from the owners' keys, every binding) and answers:
  ```
  KeylessBinding = { v: 1, kind: "binding-keyless", setupId: bstr 16, seq: uint,
                     deviceId: bstr 16, deviceSig: bstr 64 }
  ```
  sealed as KIND `BINDING`, filed as response kind `binding` (gero-sync takes it: the device filed
  an `accept`). `deviceSig` is the device key's over `bindingDeviceDigest(keylessBody)`. The
  initiator checks it against the joiner of that device id (`openKeylessBindingMessage`:
  `WRONG_SETUP`, `BAD_FIELD` for a `seq` not sent, `BAD_BINDING`).
- To each cosigner, `bindings` with `proposers: [{ ed25519Pub, x25519Pub, label }]` (sorted by
  `ed25519Pub`, 1 to 10, `bindings` only, else `BAD_FIELD`) when proposers joined. The cosigner's
  BINDING then carries
  `admissions: [{ proposer: bstr 16, signature: bstr 64 }]` (sorted by `proposer`, one each): its
  device key over `proposerAdmissionDigest(keylessBody)` of each proposer it admits.
  `openBindingMessage` checks each against a proposer the states named (`BAD_FIELD`) and the
  sender's device key (`BAD_SIGNATURE`). Admitting is the owner's decision: its client shows who it
  admits before the BINDING goes, and admits only the proposers the owner named (none by default). A two-owner cosigner, whose binding rode in its ACCEPT, sends it
  again with its admissions.

### 12.5 Admission and the final manifest

- A **viewer** is admitted by the initiator's device (`admittedBy`, over `viewerAdmissionDigest`);
  `openSetupState` takes no other admitter (`BAD_BINDING`, `viewer.admittedBy`).
- A **proposer** needs admissions from owner devices of at least `threshold` distinct owners (the
  initiator's and the cosigners'), as the manifest requires (GV-111).
- `final` carries every keyless joiner whose `deviceSig` arrived and whose admissions are complete;
  one that is not by the time every owner is bound is left out, and the initiator is told.

### 12.6 SETUP_STATE checks, keyless

`openSetupState` takes `viewers` and `proposers` in a `final` manifest (never in `bindings`:
`BAD_MANIFEST`), and verifies each binding's `deviceSig` and each admission by a device the
manifest binds to an owner (`BAD_BINDING`). A keyless device checks with `keyless: { role }`
instead of its own vault keys (both, or neither: `BAD_FIELD`, `expectation`).

- **Owners opt in.** An owner's client takes proposers to admit and keyless entries only with
  `allowKeyless` (else `BAD_FIELD` `proposers`, `BAD_MANIFEST` `roles`): one that cannot show who
  else joins never accepts them unseen. The same refusal is what a client written before this
  section answers, so a setup with keyless joiners finishes only when every owner's client
  implements it; until clients say so in their ACCEPT (an open question), the initiator offers
  viewers and proposers only where its owners run such a client, and shows an owner whose client
  refuses the state as waiting.
- **Every state names the inviter.** A `bindings` or `final` state must carry the inviter's own
  attested binding (`BAD_MANIFEST`, `inviter-unbound`), as 9.4 says it does. Without it a state is
  anybody's: it could ask a keyless device to sign for a vault the inviter never set up, or stall
  any device with a high `seq`. In `final`, its own binding must be there in that role with exactly
its device keys (`BAD_MANIFEST`, detail `own-device`: it was left out). After `final` it
acknowledges the manifest as a keyless participant and keeps it as a keyless record
(`keylessVaultStore`, #1939). It compares the verification number with the initiator as an owner
does; the number covers the keyed roles only.

### 12.7 Sizes

- **BINDING.** A CIP-8 binding with one admission is 846 bytes (vectors); ten admissions add about
  900. That fits the BINDING cap of 3,072 bytes (gero-sync: 3,088 of ciphertext) with the
  extension's CIP-8 bindings. An expired-transaction binding with ten admissions could exceed it: a
  client that makes those sends fewer admissions, or the cap is raised with gero-sync first.
- **SETUP_STATE.** A viewer entry is about 480 bytes and a proposer entry about 460 plus 104 per
  admission. Twenty owners alone are about 19 KiB (9.4), so the full 20 viewers and 10 proposers do
  not fit the 32,768-byte cap for a large vault. The initiator checks the final state before it
  sends it (`fitsSetupState`) and leaves out the keyless joiners that do not fit (last joined
  first), telling the initiator; it stops offering keyless invitations once the owners and the
  keyless joiners so far would not leave room for another. The cap is not raised.

