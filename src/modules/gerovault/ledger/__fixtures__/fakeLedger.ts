// A stand-in for a Ledger's Cardano app, from test entropy: the account keys it exports and a
// CIP-8 `signMessage` in KEY_HASH mode as the app's spec describes it (protected header
// `{ 1: -8, "address": <key hash> }`, the payload as given). It shows that what Gero rebuilds and
// verifies agrees with that description; only a physical device shows the app agrees too.
// Never a real wallet.
import { Bip32PrivateKey, ready } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { accountXpub, cardanoAccountPath } from '@/shared/utils/walletAccount';
import { encodeCanonicalCbor, type CborWritable } from '@/shared/gerovault/canonicalCbor';
import { bytesToHex, hexToBytes } from '@/shared/gerovault/cbor';
import type { LedgerSignedDigest } from '../ledgerVaultRules';

const H = 0x80000000;

export interface FakeLedger {
  readonly cardanoAccountKey: string;
  readonly multisigAccountKey: string;
  /** The wallet record's `publicKey` for this device (bech32 xpub of account #0). */
  readonly walletPublicKey: string;
  signMessage(request: { messageHex: string; signingPath: readonly number[] }): LedgerSignedDigest;
}

export async function fakeLedger(fill = 1): Promise<FakeLedger> {
  await ready();
  const root = Bip32PrivateKey.fromBip39Entropy(Buffer.alloc(16, fill), '');
  const xpub = (path: number[]) => root.derive(path).toPublic().hex();
  const cardanoAccountKey = xpub([H + 1852, H + 1815, H]);
  return {
    cardanoAccountKey,
    multisigAccountKey: xpub([H + 1854, H + 1815, H]),
    walletPublicKey: accountXpub(cardanoAccountKey.slice(0, 64), cardanoAccountKey.slice(64), cardanoAccountPath(0)).publicKey,
    signMessage({ messageHex, signingPath }) {
      const key = root.derive([...signingPath]).toRawKey();
      const publicKey = key.toPublic();
      const keyHash = hexToBytes(publicKey.hash().hex()) as Uint8Array;
      const protectedBytes = encodeCanonicalCbor(new Map<number | string, CborWritable>([[1, -8], ['address', keyHash]]));
      const toSign = encodeCanonicalCbor(['Signature1', protectedBytes, new Uint8Array(0), hexToBytes(messageHex) as Uint8Array]);
      return {
        signatureHex: key.sign(HexBlob(bytesToHex(toSign))).hex(),
        signingPublicKeyHex: publicKey.hex(),
        addressFieldHex: bytesToHex(keyHash),
      };
    },
  };
}
