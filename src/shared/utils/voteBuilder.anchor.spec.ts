// A vote's rationale anchor, followed to the bytes that are signed: the link and the hash the
// voter reviewed are the ones in the transaction body, for one vote and for each vote of a batch,
// and an anchor a node would refuse never becomes a transaction.
import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { bech32 } from 'bech32';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { serializeCardanoJsSdkTx } from '@/chrome/cardanoJsSdkCbor';
import { WalletBg } from '@/chrome/walletBg';
import { Blockchain, CoinTypes, HARDENED, Network, WalletType, WalletTypePurpose } from '@/models/types';
import { buildCardanoTransaction } from './builder';
import { resolvePrivateKey } from './resolver';
import { buildVotingProcedures, type VoteIntent } from './voteBuilder';

vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));

const CRED = '463796d2a39623a5441e9eab1594c2d21f96d2a544f49f82bc023bff';
const ACTION_A = '941502b0aa104c850d1979232594459ad5be55bd7b18b6285bbaa32d5566213d';
const ACTION_B = 'a'.repeat(64);
const LINK = 'https://raw.githubusercontent.com/example/drep/main/votes/1-no.jsonld';
const HASH = '1ec21eca58736c26079d1a42cfc2ef2b84e1d0753ee3747040a0f755aa93f946';
const IPFS = 'ipfs://bafybeickzy3mupolsvukd2pt7huyba7a3wkln7vcfr47wnjkna7no6g72u';
const HASH_B = 'cd'.repeat(32);
const epochParams = { minFeeCoefficient: 44, minFeeConstant: 155381, coinsPerUtxoByte: 4310, maxValueSize: 5000,
  maxTxSize: 16384, prices: { memory: 0.0577, steps: 0.0000721 } };
const hexOf = (text: string): string => Buffer.from(text, 'utf8').toString('hex');

/** The published test mnemonic, a disconnected wallet and one synthetic input. */
async function buildVoteTx(votes: VoteIntent[]): Promise<Cardano.Tx> {
  const root = resolvePrivateKey(`${'abandon '.repeat(23)}art`);
  const account = root.derive([WalletTypePurpose.CIP1852, CoinTypes.CARDANO, HARDENED]).toPublic();
  const publicKey = bech32.encode('xpub', bech32.toWords(account.bytes()), 1023);
  const wallet = new WalletBg({ id: 136, chain: Blockchain.CARDANO, network: Network.PREPROD,
    name: 'vote test', type: WalletType.Normal, publicKey } as ConstructorParameters<typeof WalletBg>[0]);
  const keys = wallet.resolvePathsForMissingAddresses([]);
  const address = Cardano.PaymentAddress(keys.payment[0].address);
  const utxos: Cardano.Utxo[] = [[
    { txId: Cardano.TransactionId('11'.repeat(32)), index: 0, address }, { address, value: { coins: 8_000_000n } },
  ]];
  return buildCardanoTransaction({
    votingProcedures: buildVotingProcedures(keys.drep129[0].address, votes),
    utxos, epochParams, changeAddress: address, tip: { slot: 1000 }, walletContext: { keys },
  } as Parameters<typeof buildCardanoTransaction>[0]);
}

/** The bytes the wallet hands its signer (`useTransactionSigning`), and the body a node reads back from them. */
function decoded(tx: Cardano.Tx): { body: Cardano.TxBody; cbor: string; id: string } {
  const cbor = serializeCardanoJsSdkTx(tx);
  const read = Serialization.Transaction.fromCbor(Serialization.TxCBOR(cbor));
  return { body: read.toCore().body, cbor, id: read.getId() };
}

describe('a vote built with a rationale', () => {
  it('carries the link and the hash in the signed body, byte for byte', async () => {
    const tx = await buildVoteTx([{ govActionId: `${ACTION_A}#0`, choice: 'No', anchor: { url: LINK, dataHash: HASH } }]);
    expect(tx.body.votingProcedures?.[0].votes[0].votingProcedure.anchor).toEqual({ url: LINK, dataHash: HASH });

    const { body, cbor } = decoded(tx);
    const vote = body.votingProcedures?.[0].votes[0];
    expect(vote?.actionId).toEqual({ id: ACTION_A, actionIndex: 0 });
    expect(vote?.votingProcedure.vote).toBe(Cardano.Vote.no);
    expect(vote?.votingProcedure.anchor).toEqual({ url: LINK, dataHash: HASH });
    // The anchor as the ledger writes it: [url as text, 32-byte hash]. 69 characters: 0x78 0x45.
    expect(LINK).toHaveLength(69);
    expect(cbor).toContain(`827845${hexOf(LINK)}5820${HASH}`);
  });

  it('writes no anchor for a vote without one, and the body is smaller by the anchor', async () => {
    const plain = await buildVoteTx([{ govActionId: `${ACTION_A}#0`, choice: 'No' }]);
    const withReasons = await buildVoteTx([{ govActionId: `${ACTION_A}#0`, choice: 'No', anchor: { url: LINK, dataHash: HASH } }]);
    const plainRead = decoded(plain);
    expect(plainRead.body.votingProcedures?.[0].votes[0].votingProcedure.anchor).toBeNull();
    expect(plainRead.cbor).not.toContain(hexOf(LINK));
    // The fee pays for the bytes the anchor adds: a rationale is never free-ridden into the size.
    expect(withReasons.body.fee).toBeGreaterThan(plain.body.fee);
    // And the anchor is inside what is signed: the body's hash is another one with it.
    expect(decoded(withReasons).id).not.toBe(plainRead.id);
  });

  it('keeps each anchor with its own vote in a batch, in one voter group', async () => {
    const tx = await buildVoteTx([
      { govActionId: `${ACTION_A}#0`, choice: 'No', anchor: { url: LINK, dataHash: HASH } },
      { govActionId: `${ACTION_B}#2`, choice: 'Yes' },
      { govActionId: `${ACTION_B}#3`, choice: 'Abstain', anchor: { url: IPFS, dataHash: HASH_B } },
    ]);
    const { body } = decoded(tx);
    expect(body.votingProcedures).toHaveLength(1);
    const byAction = new Map(body.votingProcedures?.[0].votes.map(v => [`${v.actionId.id}#${v.actionId.actionIndex}`, v.votingProcedure]));
    expect(byAction.get(`${ACTION_A}#0`)).toEqual({ vote: Cardano.Vote.no, anchor: { url: LINK, dataHash: HASH } });
    expect(byAction.get(`${ACTION_B}#2`)).toEqual({ vote: Cardano.Vote.yes, anchor: null });
    expect(byAction.get(`${ACTION_B}#3`)).toEqual({ vote: Cardano.Vote.abstain, anchor: { url: IPFS, dataHash: HASH_B } });
  });
});

describe('an anchor a vote may not carry', () => {
  const vote = (anchor: { url: string; dataHash: string }): VoteIntent[] => [{ govActionId: `${ACTION_A}#0`, choice: 'Yes', anchor }];

  it.each([
    ['a link over the ledger\'s 128 bytes', `https://example.org/${'a'.repeat(109)}`],
    ['128 characters that are 129 bytes', `https://example.org/${'a'.repeat(107)}é`],
    ['plain http', 'http://example.org/why.jsonld'],
    ['a scheme no reader fetches', 'data:application/json,{}'],
    ['a link with white space around it', ` ${LINK}`],
    ['no link', ''],
  ])('throws on %s instead of building', (_, url) => {
    expect(() => buildVotingProcedures(CRED, vote({ url, dataHash: HASH }))).toThrow(/https or ipfs link/i);
  });

  it.each([
    ['a short hash', 'ab'],
    ['upper-case hex', HASH.toUpperCase()],
    ['a hash with a prefix', `0x${HASH}`],
  ])('throws on %s instead of building', (_, dataHash) => {
    expect(() => buildVotingProcedures(CRED, vote({ url: LINK, dataHash }))).toThrow(/blake2b-256/i);
  });

  it('takes 128 bytes exactly, and an ipfs link', () => {
    const longest = `https://example.org/${'a'.repeat(108)}`;
    expect(buildVotingProcedures(CRED, vote({ url: longest, dataHash: HASH }))[0].votes[0].votingProcedure.anchor?.url).toBe(longest);
    expect(buildVotingProcedures(CRED, vote({ url: IPFS, dataHash: HASH }))[0].votes[0].votingProcedure.anchor?.url).toBe(IPFS);
  });
});
