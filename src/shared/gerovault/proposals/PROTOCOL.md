# gero-vault/v1 proposals: routing a native-vault spend between owners

Status: draft, 29 Nov 2026 (GV-24 and GV-25 for phase 1 native vaults). Extension first; the formats
may change until GV-07 (#1675) freezes the transcript with iOS. Builds on the invitation protocol
(`../invite/PROTOCOL.md`, "INVITE-PROTOCOL" below) and the manifest (`../manifest.ts`).

**Decided 29 Nov 2026 (product owner): transport is gero-sync's REST notify API, not WebSocket
rooms.** Spec §5.1 items 1 to 5 are met this way: every request is signed by the device's relay key
with a single-use nonce (`RequestAuthenticator`), items live in Postgres (durable, every pod sees
them), a device pulls from its own cursor (replay), and a push wakes it. Spec §5.1 gets an amendment.

---

## 1. Model in one page

- A **vault room** is gero-sync's mailbox for one vault. Every owner device that holds the vault's
  accepted manifest can compute the room's id and its token (section 3), joins it, and reads its
  items from a cursor. gero-sync never learns the vault id, a key, an amount or an address.
- A **proposal** is an `UnsignedTxBundle` (the spend-by-file bundle, `modules/gerovault/contracts.ts`)
  sealed under a fresh content key `K`. `K` is wrapped to every device the manifest lists as a
  key-wrap recipient (`keyWrapRecipients(manifest)`: every bound device of every owner), the
  proposer's own devices included.
- Every item is a **frame**: canonical CBOR, signed by the sender's **vault device key** (the
  Ed25519 key in its binding, INVITE-PROTOCOL 9.1). A receiver accepts a frame only from a device
  `bound` in the manifest it accepted (`deviceStanding`), for that manifest, never replayed.
- A **proposer** device (4.8) may prepare a request too: it holds no vault key, its request starts
  at 0 signatures, and the owners sign it as any other.
- Owners sign on their own device after the approval sheet (the existing review and
  `GEROVAULT_SIGN_VAULT_BUNDLE`). The witness travels back as a frame encrypted under `K`.
- Any owner device that holds `threshold` valid witnesses can submit. It posts `submitted`.
- **Vaults whose owners do not all have a bound device** (made from pasted keys) get no room:
  they keep the signing-file path. Files and rooms are interchangeable for one proposal: a witness
  file imported for a room proposal counts, and is not re-posted.

```
proposer device                    gero-sync (room)                    other owner devices
build spend, review, sign own
POST items freeze, chunk…, sign ─►  log seq 41..44; push {vault_proposal, roomId, seq} ─► wake
                                    GET items/after/{cursor} ◄─────────────────────────── pull
                                                                         verify, decrypt, review
                                    POST item sign ◄────────────────────────────────────── sign
pull ◄─ push ──────────────────────
2 of 2: submit, POST submitted ──►  log; push ───────────────────────────────────────────► "Sent"
```

---

## 2. Encodings

- Canonical CBOR as INVITE-PROTOCOL 2.1 (RFC 8949 4.2.1 deterministic, definite lengths, no
  floats, no tags). Readers re-encode and require byte equality (`BAD_FRAME` otherwise).
- base64url without padding for `frame` in JSON. Hex is lowercase.
- `vaultId` 32 bytes, `manifestHash` 32 bytes (`manifestHash(manifest)`), `proposalId` 16 random
  bytes, `deviceId` 16 bytes (`SHA-256(ed25519Pub)[0:16]`, the binding's).
- BLAKE2b-256 is `blake2b(…, 32)`; tags are ASCII and prefixed to the bytes they hash.

## 3. The vault room

```
roomToken = BLAKE2b-256("gero-vault/v1|room-token|" || manifestHash(first accepted manifest))
roomId    = hex( SHA-256("gero-vault/v1|room-id|" || roomToken)[0:16] )
```

- **The anchor** (GV-140, added 18 Dec 2026) is the hash of the description of the vault its
  participants accepted first: for a native vault, `manifestHash` of its first accepted manifest, as
  above. A vault described differently (a Midnight contract vault, #1916) anchors its room the same
  way on the hash of its own first accepted description, under the same tags; its description and
  that hash are defined with it. Nothing else in sections 3 and 4.0 depends on the description's
  shape.
- The manifest is known only to its participants (it travels sealed, INVITE-PROTOCOL 9.4), so only
  they can compute the token. gero-sync checks `roomId` against the token (SHA-256, no BLAKE2b on
  the server) and keeps neither: it stores `SHA-256(roomToken)` to tell later joiners apart from a
  guess, nothing else.
- Phase 1 manifests have version 1 only, and the room is that manifest's: a client recomputes it
  from the manifest it holds and never trusts a stored room (a vault set up again with the same
  owners has the same vault id, another manifest, and so another room). How a device that first
  sees a vault at a later version finds the room comes with manifest revisions; until then such a
  device has no room.
- A device joins every room of every vault it holds with a manifest in which it is `bound`
  (on start, after saving or storing a vault, after `final`). It leaves a room when the vault is
  deleted from every wallet of the device.

## 4. Frames

```
Frame = {
  v: 1,
  type: "freeze" | "chunk" | "sign" | "reject" | "submitted" | "cancel" | "announce" | "note",
  network: tstr,              ; the vault's network: a ROOM_NETWORKS name (below)
  vaultId: bstr 32,
  manifestHash: bstr 32,      ; of the manifest the sender holds and accepted
  proposalId: bstr 16,
  from: bstr 16,              ; sender deviceId
  nonce: bstr 24,             ; random, unique per frame
  body: map,                  ; by type, below
  sig: bstr 64                ; Ed25519 by the sender's vault device key
}
frameDigest = BLAKE2b-256("gero-vault/v1|frame|" || canonicalCBOR(Frame without sig))
```

`sig` is over `frameDigest`. One frame per item, sealed in its envelope (4.0); a frame is at
most 65,472 bytes, so its envelope fits gero-sync's 65,536.

**Network names** (GV-140, added 18 Dec 2026). `network` is one of `cardano-mainnet`,
`cardano-preprod`, `cardano-preview` (the manifest's `WIRE_NETWORK`), `midnight-mainnet`,
`midnight-preprod`, `midnight-preview` (`ROOM_NETWORKS`, `constants.ts`). Any other name is
`BAD_FRAME` (detail `network`). A known name still meets the room's own network check
(`WRONG_NETWORK`, 4.5 and `checkSender`): a frame naming a Midnight network reads, and a
Cardano vault's room refuses it. The native-vault manifest of this version stays Cardano only: its
`network` is a `WIRE_NETWORK` value, and a vault on Midnight is described with #1915/#1916.

### 4.0 Envelope (decided 30 Nov 2026, review of #1800)

gero-sync never receives a frame as it is: every item's `frame` is an **envelope**, sealed under a
key only the owners' devices compute. Without it the frame's readable fields (`network`, `vaultId`,
`manifestHash`, `from`, and in a `freeze` every recipient device id) were stored by the relay as
sent, which tied its records to one vault on chain, and `manifestHash` of a first manifest is all
the room token needs (section 3).

```
envelopeKey = BLAKE2b-256("gero-vault/v1|room-envelope|" || manifestHash(first accepted manifest))
Envelope    = { v: 2, n: bstr 24, ct: bstr }            ; canonical CBOR, at most 65,536 bytes
ct          = XChaCha20-Poly1305(envelopeKey, n, "gero-vault/v1|envelope|" || roomId, Frame)
```

`n` is 24 random bytes per envelope; `roomId` is the room's 16 bytes. The room token is the same
hash under another tag and gero-sync reads it when a device joins: it does not give this key. A
receiver opens the envelope before anything else (`BAD_FRAME`/`DECRYPT_FAILED`, detail `envelope`),
then reads and checks the frame inside exactly as below. What travels beside it (`proposalId`,
`kind`) stays a routing hint, refused when it disagrees with the frame (4.5). Reference:
`envelope.ts`.

### 4.1 Encryption

**Content key.** `K` = 32 random bytes per proposal, made by the proposer.

**Wraps** (one per recipient device, spec 5.6, the sealing of INVITE-PROTOCOL 3.2 with its own
labels):

```
e = 32 random bytes; E = X25519(e, 9); R = recipient binding x25519Pub
ss       = X25519(e, R)                                          refuse if all zero
wrapKey  = HKDF-SHA256(IKM = ss, salt = proposalId,
                       info = "gero-vault/v1|wrap|" || vaultId || proposalId || from || to || E || R, L = 32)
wN       = 24 random bytes
wrapAAD  = "gero-vault/v1|wrap|" || vaultId || proposalId || to
wk       = XChaCha20-Poly1305(wrapKey, wN, wrapAAD, K)           (48 bytes)
Wrap     = { to: bstr 16, eph: bstr 32, n: bstr 24, wk: bstr 48 }
```

`from` and `to` are device ids. R must be usable (INVITE-PROTOCOL 3.1).

**Sealed part** (every encrypted body below):

```
aad(type, seq) = "gero-vault/v1|" || type || "|" || vaultId || proposalId || uint32be(seq)
Sealed = { n: bstr 24, ct: bstr }     ; ct = XChaCha20-Poly1305(K, n, aad, plaintext)
```

`seq` is the chunk index for `chunk`, and 0 for every other type.

### 4.2 `freeze` (proposer → all)

```
body = {
  wraps: [Wrap…],                     ; sorted by `to`, bytewise; no duplicates
  recipientSetHash: bstr 32,          ; BLAKE2b-256("gero-vault/v1|recipients|" || canonicalCBOR([to…] sorted))
  chunks: uint (1 .. 96),
  size: uint (1 .. 4,194,304),        ; plaintext bytes
  plainHash: bstr 32,                 ; BLAKE2b-256("gero-vault/v1|proposal|" || plaintext)
  head: Sealed                        ; ProposalHead, aad("freeze", 0)
}
ProposalHead = { txId: bstr 32, bundleHash: bstr 32, expiresAt: uint (unix s), memo: tstr (≤ 280 UTF-16 code units),
                 ? hints: [+ { o: uint (0 .. 1023), h: tstr }] (≤ 32), ? ref: tstr (1 .. 64 UTF-16 code units),
                 ? requestKind: tstr }   ; absent: "cardano-tx", the only kind defined (below)
plaintext    = the bundle file bytes exactly as the spend-by-file path writes them (`signingFileText`, UTF-8)
```

- The plaintext is cut into `chunks` pieces of at most 49,152 bytes, in order. Each is a `chunk`
  frame: `body = { seq: uint (0 .. chunks−1), part: Sealed }` with `aad("chunk", seq)`.
- `expiresAt` = the bundle's validity upper bound as unix seconds. It is what a device shows until
  the bundle is whole; from then on the device's OWN reading of the body's `invalid_hereafter` is
  authoritative for display and lifecycle, whatever the head says. A body without a validity
  upper bound is refused (`BAD_FRAME`). The proposer's own witness follows as a `sign` frame.
- Every `chunk` comes from the device that sent the `freeze` (another sender: `BAD_FRAME`).
- **Receiver checks:** sender `bound`, owner role; `wraps` cover exactly the `to` ids of
  `keyWrapRecipients(manifest)` (else `SUBSET_MISMATCH`); `recipientSetHash` recomputes; its own wrap
  opens `K` (else `DECRYPT_FAILED`); `head` opens. After every chunk arrived: each opens, the
  concatenation has `size` bytes and hashes to `plainHash` (`DIGEST_MISMATCH`), the bundle reads
  (`parseUnsignedBundle`) and belongs to this vault (`checkBundleForVault`), and its `txId` and
  `signingBundleHash` equal the head's (`DIGEST_MISMATCH`).
- `hints` (GV-102, added 1 Dec 2026; absent when there is none, so a head without hints is the
  same bytes as before): for each payment the proposer typed as an ADA Handle, the output index and
  the handle (lowercase, `$`, 1 to 15 of `a-z 0-9 . - _`, optionally `@` and a root of the same
  form), in increasing output order, once per output. Malformed, unordered or repeated: `BAD_FRAME`.
  A hint is never proof. A receiver drops a hint whose output does not exist or is not an outside
  payment (change, another of the owner's vaults), resolves every other handle ITSELF and compares
  the answer with the output's address: equal, it says the handle still points there; different,
  it warns that the payment goes to the address and not to the handle's new holder, and signing
  waits for the owner to confirm they checked the address; no answer, it says the handle was not
  checked. Contact names never travel. A receiver written before this field refuses a head that
  carries it (`BAD_FRAME`): every client must read it before GV-07 freezes the format.
- `ref` (GV-114, added 3 Dec 2026; absent when there is none, so a head without it is the same
  bytes as before): the proposer's reference, an invoice or order number. 1 to 64 UTF-16 code
  units; no code point of Unicode general category Cc, Cf, Cs, Co, Zl or Zp (controls, format
  characters such as zero-width and bidi controls, lone surrogates, private use, line and paragraph
  separators); the first and the last code point not of category Z. Otherwise `BAD_FRAME` (vectors:
  `reference.refusedHeads`). Unassigned code points are not named, as they differ by Unicode version. A claim, shown as the proposer's text. A
  receiver written before this field refuses a head that carries it (`BAD_FRAME`).
- **One freeze per `proposalId`.** A second, different freeze for the same id: both are refused
  and the proposal shows `CONFLICT`.
- `requestKind` (GV-140, added 18 Dec 2026): what kind of request the proposal carries. A head
  without it carries a Cardano transaction bundle (kind `cardano-tx`), so every head written before
  the field is the same bytes, and the default is never written: a head that names `cardano-tx`, or
  whose `requestKind` is not text, is `BAD_FRAME` (detail `head.requestKind`). No other kind is
  defined yet; a head naming one is refused `UNKNOWN_KIND` (detail `head.requestKind`), read before
  any other field of the head, and the proposal is never read or shown as a Cardano request (a
  device that keeps refused proposals shows it as not verified, as any refused freeze). A kind
  defined later (a Midnight contract call, #1916) names itself here and states its own fields. Vectors:
  `requestKind` and `networks` in `__fixtures__/proposal-vectors.json`.

#### 4.2.1 What belongs to a kind (GV-140)

| Part | Common to every kind | Defined by the kind (`cardano-tx` here) |
| --- | --- | --- |
| Frame fields (4), the envelope (4.0), wraps and sealing (4.1) | yes | |
| `freeze` body: `wraps`, `recipientSetHash`, `chunks`, `size`, `plainHash` | yes | |
| Head: `expiresAt`, `memo`, `ref`, `requestKind` | yes | |
| Head: `txId`, `bundleHash`, `hints` | | yes: the transaction id, `signingBundleHash`, handle hints by output |
| The plaintext the chunks carry | | yes: the bundle file (`signingFileText`) |
| `sign` plaintext and its checks (4.3) | | yes: the witness file |
| `submitted` plaintext (4.4) | | yes: `{ txId }` |
| `reject`, `cancel`, replay and order (4.5), `announce`, `note` | yes | |
| Lifecycle (4.6) | states common | expiry, stale and confirmed read from the kind's own object |

`expiresAt` is always unix seconds, whatever the kind, so a device can show and expire a request
it cannot read yet. The frames that follow a `freeze` are read under the kind its head named.

### 4.3 `sign` (any owner → all)

`body = { part: Sealed }`, `aad("sign", 0)`, plaintext = the witness file bytes as the
spend-by-file path writes them (`signingFileText(createWitnessFile(…))`). Checks: sender `bound`; the witness file's `signerKeyHash` is the
**sender's own owner credential** (a device posts only its owner's witness, else
`NOT_OWN_WITNESS`); then the import checks of the spend-by-file path (`parseWitnessFile`,
`verifyWitnessFile`: `bundleHash`, keys of this vault, signatures over `txId`). A later valid `sign` of the same owner changes nothing (the first
counts).

### 4.4 `reject`, `submitted`, `cancel`

- `reject`: `body = { part: Sealed }`, plaintext CBOR `{ reason: tstr }`, one of
  `declined_by_owner`, `digest_mismatch`, `input_unresolved`, `policy_violation`, `expired`,
  `state_stale`. Shown on the proposal; it does not end it (any `threshold` owners can still sign).
- `submitted`: `body = { part: Sealed }`, plaintext CBOR `{ txId: bstr 32 }` equal to the
  proposal's (`DIGEST_MISMATCH` otherwise). Advisory, a hint: the receiver confirms it on chain
  before it shows "Sent", words a notification as the sender's claim, and, when the chain does not
  hold the transaction a short while after the frame arrived, offers Sign and Submit again.
- `cancel`: `body = {}`. Only from a device of the **proposer's owner** (the owner whose device sent
  the `freeze`). Advisory (spec 5.7): honest devices stop offering Sign and Submit; the signed body
  stays valid until `expiresAt`. The UI never calls it a revocation.

### 4.5 Replay and order

A device keeps every `(vaultId, proposalId, nonce)` it accepted, across restarts, and refuses a
repeat silently. Items may arrive in any order and more than once: a frame of ANY type that arrives
before its freeze is held, and a `sign` also until the bundle is whole (per proposal at most 96
chunks, 64 signs, 64 rejects, 8 submitted and 8 cancels, for 7 days). A device keeps at most 241
nonces per proposal (the sum of every type's limit) and takes nothing beyond that.

### 4.6 Lifecycle (computed on each device, never trusted from the relay)

`collecting` (fewer than `threshold` valid witnesses) → `ready` → `submitted` (this device
submitted, or a `submitted` frame and the transaction is not yet seen) → `confirmed` (seen on chain).
Side exits: `expired` (now past `expiresAt`), `stale` (an input is no longer in the vault's UTxO
set and the transaction is not on chain), `cancelled`, `conflict`. A device does not call a proposal
`stale` while the vault's UTxO set holds an output of its own transaction, nor for the submitted
grace after it watched the inputs go spent: providers report the spend before the transaction, and
the proposal is shown `submitted` until the lookup confirms it or the grace ends. Signatures are bound to the body
(`txId`); a rebuilt spend is a new proposal.

### 4.7 `announce` (any owner → all; GV-93)

A vault announcement that belongs to no proposal: today an owner's DRep key announcement
(`src/shared/gerovault/drepKeys.ts`). `body = { announcement: bstr 1..4096 }`, in the clear inside
the frame (the envelope, 4.0, seals the whole frame). `proposalId` is fresh and random per
announcement and names no proposal; nothing of 4.2 to 4.6 applies to it, and no nonce is kept.

A receiver checks the frame as any other (4.0, 4.5's sender rules: bound, as an owner), then:

- the announcement decodes and names the **sender device's owner** as its credential (a device
  speaks only for its own owner: `NOT_BOUND`, detail `announce_other_owner`, otherwise);
- the vault store verifies it again against the vault (vault id, network, owner, the owner's
  CIP-8 attestation by the vault payment key, the DRep key's own signature) and keeps each owner's
  FIRST key: a different later key for the same owner is dropped (`DREP_KEY_CONFLICT`), one that
  does not verify too (`DREP_KEY_INVALID`);
- a repeat (the key the device already holds for that owner) changes nothing and tells nobody.

A co-owner's new key is told as `drepKey` ("{name} shared their DRep key for {vault}"), a "Needs
you" row while this device's owner has not shared theirs, opening the vault's Governance tab. The
copy-and-paste text (`gerovault-drep-key:`) remains for an owner whose device has no room or did
not read it within the room's retention (5.7).

#### 4.7.1 Address book operations (GV-33, added 3 Dec 2026)

The vault's shared address book travels as announcements too: names the owners give the addresses
the vault pays, shown on the approval sheet. **Advisory only**: a native script checks signatures,
never destinations, so an entry allows nothing and a missing one blocks nothing; no screen calls it a
rule or a policy. The announcement is one operation, canonical CBOR (`../addressBook.ts`):

```
AddressBookOp = { t: "address-book", v: 1, network: tstr, vaultId: bstr 32, author: bstr 28,
                  address: bstr (a Shelley payment address on the vault's network),
                  ? label: tstr (1 to 64 bytes, `labels.ts`; absent: the address is removed),
                  at: uint (ms, the author's clock) }
```

- **Signed by the owner who made it.** The frame is signed by the sender's bound vault device key
  (4), and a receiver takes the operation only when `author` is that device's owner (`NOT_BOUND`,
  detail `announce_other_owner`, otherwise), for this vault and network (`WRONG_VAULT` /
  `WRONG_NETWORK`). One dated more than 10 minutes ahead of the receiver's clock is held and taken
  once that clock reaches it (at most 64 held per vault), so a fast clock neither wins every later
  change nor loses its entry. A DRep key announcement has no `t`, so a reader tells the two apart by
  it; a client that reads only DRep keys refuses an operation as `BAD_FRAME` and changes nothing.
- **The address** is keyed by its canonical bech32 (`addr` / `addr_test`, lower case): an address
  typed in upper case is the same entry, one re-encoded under another prefix is refused.
- **Any owner may add, rename or remove any entry.** For one address the operation with the larger
  `at` wins, then the larger `author`, then the larger BLAKE2b-256 digest
  (`"gero-vault/v1|address-book|" || op`), whatever the arrival order, so every device holding the
  same operations shows the same book. A removal is kept, so an older entry arriving later does not
  come back. At most 256 named addresses per vault: a new address beyond that is not taken (no named
  entry is ever pushed out, which would differ per device), and at most 1,024 removals (the oldest
  go). An owner's new operation is dated after the one it replaces.
- **Stored** per vault in the private store (`vaultAddressBook:<vaultId>`, `addressBookRecords.ts`),
  never in `chrome.storage.local` or the vault record; forgotten with the vault's room.
- **Shared again.** gero-sync forgets items 30 days after their last one (5.7), so each device posts
  its own owner's winning operations again every 14 days (the same bytes, under a fresh id): a
  device that joins later still reads the book while a device of each author is alive.
- **In the recovery package.** An export pulls the room, then writes the book's live names and
  addresses, oldest first, into the package's `addressBook`. The package keeps no author, date or
  operation, so whatever reads them back on a restore treats them as the restoring owner's own;
  that reading is not done yet.
- **Push.** An address book item pushes like any `announce` (5.6). A device whose pull found only
  address book operations shows a silent line (`addressBook`): "{name} changed the address book of
  {vault}", with a row in Activity, or, when nothing changed (an entry shared again), "The address
  book of {vault} is up to date", with no row.
- **The approval sheet** names an external payment from the book, with who added it, and keeps this
  device's own contact name beside it when the two differ. It warns when no owner named the address,
  when the name came from the request's proposer or is less than 3 days old, and when another
  address in the book has the same name.
- A vault without a room on a device has no shared book there: the sheet falls back to the device's
  own contacts and does not warn.

### 4.8 Proposers (GV-111, added 3 Dec 2026)

A **proposer** is a device that prepares requests and holds no vault key (Safe's proposers,
Fireblocks' initiators). Who may propose is **a rule of the Gero clients, not of the chain**: a
native script names only the keys that must sign, so any owner threshold can still spend without
any proposer, and a proposer can never move funds. The apps say so wherever the role is shown.

**In the manifest** (`manifest.ts`):

```
roles.proposers: [ProposerEntry]      ; written ONLY when non-empty: a manifest without proposers
                                      ; encodes exactly as before, so its hash and its room do not change
ProposerEntry = { devices: [OwnerDeviceBinding] }      ; exactly one device: a proposer IS one device
OwnerDeviceBinding (role "proposer") = the binding of a viewer (no credential, vaultKeys {},
  attestation {}, admittedBy {}) plus
  admissions: [{ deviceId: bstr 16, signature: bstr 64 }]   ; sorted by deviceId, no duplicates;
                                      ; written only on a proposer binding
proposerAdmissionDigest = BLAKE2b-256("gero-vault/v1|proposer-admission|" || bindingDigest)
```

- **Admitted by the owner threshold**, not by one owner: a proposer can put text in front of every
  owner. Each admission is an owner device's Ed25519 signature over `proposerAdmissionDigest`; the
  admitting devices must belong to at least `threshold` distinct owners (the payment script's
  required count). In a first manifest every admitting device is bound; in a revision one may have
  been removed since, and its key is read from its tombstone.
- **Lapsed**: when fewer than `threshold` distinct owners still have a bound admitting device, the
  proposer's standing is `lapsed` (as a viewer's) and its frames are refused until owners admit it
  again.
- **Removed**: an owners' revision drops the entry (no tombstone, as for a viewer). Its standing is
  then `unknown`: every frame it sends afterwards is refused. Requests it sent before stay where
  they are and stay signable: every owner reviews every request on their own device anyway. Each
  is shown as prepared by a proposer that is no longer in the vault.
- A proposer binding receives **no key wrap** for anyone else's request
  (`keyWrapRecipients` is unchanged), so it never reads the vault's other requests or memos.
- **An older client refuses, never misreads**: a client written before this section reads `roles`
  with exactly six keys, so a manifest that has a `proposers` key is refused whole (`SCHEMA_INVALID`,
  roles has an unknown field). A client written before the role refuses a binding whose
  `role` is `"proposer"` (`FIELD_INVALID`).

**Frames from a proposer device** (receiver checks, `checkSender(frame, ctx)`):

| Frame | From a bound proposer device |
|---|---|
| `freeze` | accepted, with the checks of 4.2, except that its wraps must cover `keyWrapRecipients(manifest)` **plus the proposer's own device** (so it can show its own request) |
| `chunk` | accepted, from the device that sent the freeze (4.2) |
| `cancel` | accepted only for a request that same device froze |
| `sign`, `reject`, `submitted`, `announce` | refused, `NOT_BOUND` detail `proposer` |

- A request a proposer froze starts at **0 signatures**: the proposer's freeze is never followed by
  a `sign` of its own (it has no vault key), and the receiver never counts one.
- **Per-proposer limit** (each owner device, on what it shows): of one proposer's requests that are
  open (not cancelled, sent, in conflict or past their validity), only the oldest
  `MAX_OPEN_PER_PROPOSER` = 5 by room order (`seq` of the freeze) are shown and pushed; the rest are
  kept and wait, and show as earlier ones close. Decided from the log alone, so every owner device
  that read the same log shows the same requests, and nothing is lost to a device that was offline.
  A proposer device refuses to send a sixth (`RATE_LIMITED`). Storage is bounded by gero-sync's own
  per-device limits (5.7).
- A proposer **never makes someone else's request a conflict**: a freeze from a proposer device
  under an id another device froze is refused (`NOT_BOUND`, detail `proposer_conflict`) and that
  request is untouched. A proposer's freeze that does not open is not kept or shown.
- The worker of a proposer device has no signing path: it never asks the wallet's signing flow,
  posts no `sign`, `reject`, `submitted` or `announce`, and a page's witness file sent with a
  proposal is refused.

Not in this revision: how a proposer device is invited and holds a vault without a key (a vault
record with no `self` key, an invitation for a participant without a vault key, and the proposer's
Send screen) follows in its own issue; until then no app can set a proposer up.

### 4.9 `note` (any owner → all; GV-114, added 3 Dec 2026)

Any owner's note about a vault transaction, a deposit included: a correction, an explanation, a
reference added after the fact. It belongs to no proposal (`proposalId` is fresh and random, the note's
id) and never changes a request's memo.

```
body = { wraps: [Wrap…], recipientSetHash: bstr 32, part: Sealed }     ; wraps and hash as in 4.2
NotePayload = { txId: bstr 32, text: tstr (1 .. 280 UTF-16 code units, at least one code point
                not of category Z or Cc), ? ref: tstr }
```

- A fresh content key `K` is wrapped to exactly `keyWrapRecipients(manifest)` (the devices of the
  vault's key holders, owners and backup holders, the sender's included; never a proposer or a viewer), and `part` is the NotePayload sealed under
  it with `aad("note", 0)`. `ref` follows the rules of 4.2. At most 2,048 bytes of payload.
- **Receiver checks:** sender `bound` as an owner (a proposer or viewer: `NOT_BOUND`); wraps and
  `recipientSetHash` as in 4.2 (`SUBSET_MISMATCH`); its own wrap opens `K` and the part opens
  (`DECRYPT_FAILED`); the payload reads, canonically (`BAD_FRAME`). The first note under an id counts.
- It travels under the item kind `announce` (5.4): gero-sync never reads the frame and takes one item
  of that kind per id. The receiver reads the type from the signed frame; an item of kind `announce`
  may carry an `announce` or a `note`, and an item of any other kind carrying a `note` is `BAD_FRAME`.
- The sender keeps its note as pending until gero-sync took it, and sends the same sealed item again
  under the same id with the next pull; `limit_exceeded` for that id means it was taken (an answer lost).
- A device keeps at most 2,000 notes per vault and 50 per transaction. A device that receives a
  co-owner's note pushes it as a quiet line that opens the vault's History.
- A client written before this section refuses the frame type (`BAD_FRAME`, detail `type`).

### 4.10 Viewers in the room (GV-153, added 4 Dec 2026)

A viewer device holds the manifest, so it computes the room token (3) and the envelope key (4.0)
and joins the room like any bound device (decision (i) of #1928). It gets no wrap (4.2: the
recipients are the key holders' devices, plus a proposer for its own request), so it opens no
head, chunk, signature, rejection, submitted note or note. What it can know of a request is what a
checked frame says outside its sealed parts:

- **Receiver checks:** as for every frame, `checkSender` (2: network, vault, manifest hash, sender
  `bound`, signature; a proposer only for `freeze`, `chunk`, `cancel`). A `freeze` must also carry
  exactly the wraps of 4.2 (`SUBSET_MISMATCH`), which a viewer checks without opening any. An
  owner's freeze that fails it is kept as invalid and not shown, so a second freeze under its id is
  a conflict, as on an owner's device; a proposer's is not kept. Items of a page are taken in `seq`
  order (5.5 allows any order on the wire).
- **What it keeps:** per request, the freeze's sender device (and its owner, or a proposer device's
  label), the freeze's nonce (a second, different freeze under the id makes the request a
  conflict; a proposer device never makes someone else's request one), and one act per owner and
  kind: `sign`, `reject`, and the first `submitted` and `cancel` (a `cancel` only from whoever made
  the request, as in 4.4 and 4.8), each with the time this device saw it. Nothing before the
  request's `freeze` is kept, chunks are ignored, and `announce` and `note` items are not for it.
- **Bounds:** at most 500 requests per vault (past it a proposer device's go first, then the least
  recently changed), at most 50 from one proposer device (a further freeze is not kept), and a
  proposer device's requests are shown as owners' devices show them, the oldest 5 open by `seq`
  (4.8); a viewer cannot read expiry, so it counts a request open until it is cancelled, sent or
  in conflict. The ids of requests it let go are kept (at most 4,000), so a room read again from
  the start never shows them as new.
- **What it never has:** the amount, the outputs, the memo, the reference, the transaction id, the
  witnesses. A `sign` it counts is an owner's device saying it signed, not a witness it verified;
  an owner's device may still refuse that witness. Its lifecycle is the frames': `collecting`,
  `ready` (the threshold's owners sent a `sign`), `sent`, `cancelled`, `conflict`. It cannot see
  expiry; a request it keeps goes 45 days after its last change.
- **It posts nothing.** A push to a viewer is shown as the fixed line, quietly (5.6).
- The 64-member limit of 5.1 counts viewers and proposers too.

## 5. gero-sync API

All routes under `/api/notify/v1`, signed and checked exactly like INVITE-PROTOCOL 7.1 (relay-key
signature, nonce, registered device, no query strings, JSON, `serverTime` in every success body).
Body limit for these routes: **98,304 bytes**. Behind the switch `NOTIFY_VAULT_ROOMS_ENABLED`
(404 `not_found` for every route while off).

### 5.1 `PUT /vault-rooms/{roomId}/member`

Body `{ "roomToken": hex32 }`. `roomId` must equal `hex(SHA-256("gero-vault/v1|room-id|" ||
token)[0:16])` (else `invalid_field: roomToken`). Creates the room on first use (stores
`SHA-256(token)`), adds the caller. Idempotent. 200 `{ roomId, lastSeq, createdAt, serverTime }`.
`createdAt` is when the room row was created (ms). A room that lost every member is deleted
(5.2); joined again later it is a NEW room: another `createdAt`, and `seq` starts again at 1. A
device stores `createdAt` beside its cursor and, when it differs, starts its cursor again at 0 (it
does not rely on `lastSeq < cursor` alone). Its accepted nonces stay, so nothing is taken twice.
Limits: 64 members per room (`limit_exceeded`, `details.limit = "membersPerRoom"`), 200 rooms per
device (`"roomsPerDevice"`).

### 5.2 `DELETE /vault-rooms/{roomId}/member`

Removes the caller. Always 204 (a caller that was no member, or a room that is gone, too). A room
with no member is deleted with its items.

### 5.3 `GET /vault-rooms`

The caller's rooms: `{ rooms: [{ roomId, lastSeq, createdAt }], serverTime }`. A device compares
`createdAt` with the one it stored (5.1) and `lastSeq` with its cursors, and pulls only what moved.

### 5.4 `POST /vault-rooms/{roomId}/items`

Members only (`not_found` otherwise). Body
`{ "proposalId": hex16, "kind": "freeze"|"chunk"|"sign"|"reject"|"submitted"|"cancel"|"announce", "frame": base64url }`.
The server checks shapes and sizes only (frame 1 .. 65,536 bytes decoded); it never decodes the
frame, which is an envelope (4.0) it cannot open. Per proposal: 1 `freeze` (a second is `409 freeze_exists`), at most 96 `chunk`, 64 `sign`,
64 `reject`, 8 `submitted`, 8 `cancel`, 1 `announce` (each announcement, and each `note` of 4.9, which
travels under this kind, has its own proposal id)
(`limit_exceeded`, `details.limit = "<kind>PerProposal"`).
201 `{ seq, serverTime }`; `seq` grows by one per room. Then a push (5.6) to every other member.

### 5.5 `GET /vault-rooms/{roomId}/items/after/{seq}`

Members only. Items with a larger `seq`, in order:
`{ items: [{ seq, proposalId, kind, frame, createdAt }], more: bool, serverTime }`, at most 100
items or 1,048,576 bytes of frames per page (at least one item). gero-sync serves them in `seq`
order, but a client MUST NOT depend on it: it takes a page's items in any order and moves its
cursor to the page's largest `seq`. `{seq}` is a canonical decimal
≥ 0 (no leading zeros). The sender of an item is not given (the frame names its device).

### 5.6 Push

Category **`vault_proposal`**. Joining the room is the opt-in: there is no per-device switch for
this category. One type `t: "vault_proposal"` to each member device except the sender, with only
`roomId` and `seq` beside the standard envelope. **No push for a `chunk` item**; every other kind
pushes, and the pushes of one room are coalesced to the newest `seq`. So a proposer posts the
`freeze`, then the chunks, then its own `sign`; a receiver that pulls on the `freeze` push before
the chunks are complete keeps the partial proposal and finishes it on the next pull.
`e = hex(SHA-256("vault_proposal|" + roomId))[0:32]` (one notification per room), `exp` = now + 7
days. Clients pull and decrypt before showing text, else the generic line ("A vault has a new
proposal").

### 5.7 Limits and retention

- Rate limits: 300 items per device per hour, 3,000 items per room per day, 64 MiB of frames per
  room (`rate_limited` with `Retry-After`; storage: `limit_exceeded`, `"bytesPerRoom"`). Counted
  as in the vault-invite limits: only a request that is taken uses the allowance.
- gero-sync's per-address limit (120 requests per 10 minutes) also applies to the room routes. A
  client paces its uploads: on a 429 it honours `Retry-After` and goes on from the frame it
  stopped at (it never starts the proposal again), and shows the upload as in progress meanwhile.
  A typical proposal is one or a few chunks; a 4 MiB one is about 90 posts.
- A proposal's items are deleted 30 days after its last item, and at most 45 days after its
  `freeze`. Rooms with no member are deleted with their items.

### 5.8 What gero-sync sees

Which relay devices share a room, when items arrive, their kinds and sizes, and how many owners
sign. Address book operations (4.7.1) are `announce` items too: their number, timing and sizes (a
label's length, an enterprise or a base address) are visible, as is the fortnightly re-share. Never the vault id, a manifest or its hash, a device id of the vault, a key, an address, an
amount or a memo: those are inside the envelope (4.0). It can drop, delay,
reorder or repeat items: a missing chunk leaves a proposal incomplete, a missing sign leaves it
collecting, a repeat is ignored by nonce. It cannot forge a frame (device signatures), read one
(wraps), move one to another vault or proposal (AAD binds vault, proposal, type and seq), or make a
device sign anything it did not review on its own screen.

## 6. Error codes (client)

`BAD_FRAME`, `NOT_BOUND` (sender removed, lapsed or unknown), `MANIFEST_STALE` (another
`manifestHash`), `WRONG_VAULT`, `WRONG_NETWORK`, `SUBSET_MISMATCH`, `DECRYPT_FAILED`,
`DIGEST_MISMATCH`, `NOT_OWN_WITNESS`, `CONFLICT`, `REPLAY`, `RATE_LIMITED` (a proposer device's own refusal to send over its limit, 4.8), `UNKNOWN_KIND` (a head names a request kind this client does not read, 4.2; GV-140).

Which code for the cases the sections above do not name:

| Case | Code |
| --- | --- |
| The signature is not the sender device's | `BAD_FRAME` |
| A frame's `network` is not a `ROOM_NETWORKS` name | `BAD_FRAME` (detail `network`) |
| A known network name other than the room's (a Midnight name in a Cardano vault's room) | `WRONG_NETWORK` |
| A head names `cardano-tx` as its `requestKind`, or a `requestKind` that is not text | `BAD_FRAME` (detail `head.requestKind`) |
| A head names any other `requestKind` | `UNKNOWN_KIND` (detail `head.requestKind`) |
| The item's `proposalId` or `kind` beside the frame disagrees with the frame | `BAD_FRAME` |
| A `chunk` from another device than the freeze's | `BAD_FRAME` |
| The plaintext does not read as a bundle, or its body has no validity upper bound | `BAD_FRAME` |
| A witness file that does not read, a key that is not that owner's, a bad signature | `BAD_FRAME` |
| A witness file made for another transaction | `DIGEST_MISMATCH` |
| A `submitted` that names another transaction id | `DIGEST_MISMATCH` |
| The bundle or a witness names another vault / another network | `WRONG_VAULT` / `WRONG_NETWORK` |
| `recipientSetHash` does not recompute | `SUBSET_MISMATCH` |
| The sender is bound, but not as an owner (a backup holder, a viewer) | `NOT_BOUND` |
| A `sign`, `reject`, `submitted` or `announce` from a proposer device (4.8) | `NOT_BOUND` (detail `proposer`) |
| A `cancel` from a proposer device for a request another device froze | `NOT_BOUND` |
| A `cancel` from an owner other than the proposer's | `NOT_BOUND` |
| An `announce` whose announcement names another owner than the sender device's | `NOT_BOUND` |

## 7. Activity export (GV-113, added 3 Dec 2026)

Each device keeps, for every request, the frames it accepted or sent: `freeze`, `sign`, `reject`,
`cancel` and `submitted`, as signed and never a chunk (at most 145 per request). It keeps them after
the request's working data is pruned, beside its record, and drops them with the records. These
frames are evidence: each one shows which device of the manifest sent what, for which vault and
request. Their sealed parts stay sealed: no key that opens them is kept or exported, so a request's
transaction id and memo in the export are the exporting device's own reading. Times are when that
device accepted or sent each frame; a frame carries no time from its sender. There is no hash chain:
an export proves the acts it lists, not that none was left out.

```
ActivityExport (JSON) = {
  format: "gero-vault-activity/v1", vaultId: hex 32, network, exportedAt: ISO 8601,
  manifest: hex,                       ; the canonical CBOR of the manifest the device holds
  requests: [{ proposalId: hex 16, txId?: hex 32, memo?: text,   ; memo only when the exporter chose
               entries: [{ kind: "proposed" | "signed" | "rejected" | "cancelled" | "submitted",
                           deviceId?: hex 16, credential?: hex 28, via?: "own" | "room" | "file",
                           reason?: text, seenAt: ISO 8601,
                           frame?: hex }] }]           ; the frame's canonical CBOR, signature included
}
```

**Verification** (`verifyActivityExport`, offline, against only the manifest inside):
1. The manifest decodes, and its `vaultId` is the export's.
2. For each entry with a `frame`, the frame decodes. Its `vaultId` is the export's (`wrong_vault`). Its
   `proposalId`, its type (`freeze` for `proposed` and so on) and its sender match the entry
   (`mismatch`).
3. The sender is a device the manifest names, bound or kept in a tombstone (`unknown_device`), and the
   signature is that device's key over the frame digest of 4 (`bad_signature`).

An entry without a frame (a signature imported by file, whose device is not known, or one this device
never posted) is counted as unproven and never shown as device-signed.

