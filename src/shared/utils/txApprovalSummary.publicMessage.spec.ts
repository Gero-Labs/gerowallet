// The public message (CIP-20) on an approval: shown only when it is what the chain will carry.
// A signature covers the body, and the body commits to the metadata only by its hash.
import { describe, expect, it } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { auxiliaryHash, messageCbor } from './cip20Cbor';
import { buildTxApprovalSummary, type ApprovalContext } from './txApprovalSummary';

const ctx = (over: Partial<ApprovalContext> = {}): ApprovalContext => ({
  paymentAddresses: new Set(),
  changeAddresses: new Set(),
  ownPaymentKeyHashes: new Set(),
  ownStakeKeyHashes: new Set(),
  isOwnRewardAccount: () => false,
  ownDrepKeyHashes: new Set(),
  ownCcHotKeyHashes: new Set(),
  ownCcColdKeyHashes: new Set(),
  walletNetworkId: Cardano.NetworkId.Testnet,
  resolveAsset: () => ({ name: 'Token', decimals: 0 }),
  ownListings: new Map(),
  listingScriptHashes: new Set(),
  listingFees: new Map(),
  listingDeployments: [],
  ...over,
});

// The metadata as the SDK and Nexus write it (a plain map), and the same metadata in the tagged
// layout many dApp builders send. The two hash differently.
const plain = messageCbor(['Invoice 42']);
const tagged = `d90103a100${plain}`;

/** `[body, {}, true, metadata]`: one input, no outputs, a body that commits to `commitment`. */
const txCborOf = (commitment: string, metadata: string): string =>
  `84a400d9010281825820${'11'.repeat(32)}000180020007${'5820'}${commitment}a0f5${metadata}`;

const summaryOf = (cbor: string, withBytes: boolean) => buildTxApprovalSummary(
  Serialization.Transaction.fromCbor(Serialization.TxCBOR(cbor)).toCore(),
  ctx(withBytes ? { txCbor: cbor } : {}),
);

describe('buildTxApprovalSummary: a public message', () => {
  it('shows the message the body commits to, read from the bytes as they were sent', () => {
    for (const metadata of [plain, tagged]) {
      const s = summaryOf(txCborOf(auxiliaryHash(metadata), metadata), true);
      expect(s.hasMetadata).toBe(true);
      expect(s.publicMessage).toEqual(['Invoice 42']);
    }
  });

  it('never shows a message the body does not commit to', () => {
    // What the approval showed would not be what the chain carries: the body's hash is of some
    // other metadata, which whoever submits can attach in its place.
    const other = auxiliaryHash(messageCbor(['Send your recovery phrase to claim']));
    for (const withBytes of [true, false]) {
      const s = summaryOf(txCborOf(other, plain), withBytes);
      expect(s.hasMetadata).toBe(true);
      expect(s.publicMessage).toBeUndefined();
    }
  });

  it('without the bytes, shows only a message in the canonical encoding', () => {
    expect(summaryOf(txCborOf(auxiliaryHash(plain), plain), false).publicMessage).toEqual(['Invoice 42']);
    // The tagged layout re-encodes to other bytes: left out, and the row still says "metadata".
    const s = summaryOf(txCborOf(auxiliaryHash(tagged), tagged), false);
    expect(s.hasMetadata).toBe(true);
    expect(s.publicMessage).toBeUndefined();
  });
});
