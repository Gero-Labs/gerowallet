import { describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { useProvenApprovalUtxos } from './useProvenApprovalUtxos';

const keyCred = (c: string) => ({ type: Cardano.CredentialType.KeyHash, hash: c.repeat(56) as Cardano.Credential['hash'] });
const base = (pay: string, stake: string) =>
  Cardano.BaseAddress.fromCredentials(Cardano.NetworkId.Testnet, keyCred(pay), keyCred(stake)).toAddress().toBech32();
const OWN = base('a', 'b');
const OTHER = base('c', 'd');

/** The real transaction that created the wallet's UTxO: 1,000 ADA to OWN at index 0. */
function creatingTx() {
  const core = {
    id: '0'.repeat(64),
    body: { inputs: [{ txId: '1'.repeat(64), index: 0 }], outputs: [{ address: OWN, value: { coins: 1_000_000_000n } }], fee: 200_000n },
    witness: { signatures: new Map() },
  } as unknown as Cardano.Tx;
  const tx = Serialization.Transaction.fromCore(core);
  return { cbor: tx.toCbor(), hash: String(tx.getId()) as Cardano.TransactionId };
}

const created = creatingTx();
const history = [{ tx_hash: created.hash, cbor: created.cbor }];
const txIn = { txId: created.hash, index: 0 } as Cardano.TxIn;
const spending = { body: { inputs: [txIn], outputs: [], fee: 200_000n } } as unknown as Cardano.Tx;
const utxo = (address: string, coins: bigint): Cardano.Utxo =>
  [txIn as Cardano.HydratedTxIn, { address: address as Cardano.PaymentAddress, value: { coins } }];

async function settle() {
  await vi.waitFor(async () => { await nextTick(); });
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
}

describe('useProvenApprovalUtxos', () => {
  it('keeps the UTxO list when it says what the chain says', async () => {
    const claimed = ref<readonly Cardano.Utxo[]>([utxo(OWN, 1_000_000_000n)]);
    const { ownUtxos, misreported } = useProvenApprovalUtxos(ref(spending), claimed, ref('Preview'), () => history);
    await settle();
    expect(misreported.value).toBe(false);
    expect(ownUtxos.value).toBe(claimed.value);
  });

  it('replaces an understated input with its proven value and asks for an acknowledgement', async () => {
    const claimed = ref<readonly Cardano.Utxo[]>([utxo(OWN, 1_000_000n)]);
    const { ownUtxos, misreported } = useProvenApprovalUtxos(ref(spending), claimed, ref('Preview'), () => history);
    await settle();
    expect(misreported.value).toBe(true);
    expect(ownUtxos.value[0][1].value.coins).toBe(1_000_000_000n);
  });

  it('drops an input the list wrongly calls the wallet\'s', async () => {
    const otherIn = { txId: created.hash, index: 0 } as Cardano.HydratedTxIn;
    const claimed = ref<readonly Cardano.Utxo[]>([[otherIn, { address: OTHER as Cardano.PaymentAddress, value: { coins: 1_000_000_000n } }]]);
    const { ownUtxos, misreported } = useProvenApprovalUtxos(ref(spending), claimed, ref('Preview'), () => history);
    await settle();
    expect(misreported.value).toBe(true);
    expect(ownUtxos.value).toEqual([]);
  });

  // A page's UTxO list came through the walletStore broadcast: tokens as a plain object,
  // quantities as strings. Until 2026-11-29 comparing that with the proof threw inside the
  // watcher, so a dApp transaction spending a token UTxO was never checked at all.
  describe('a UTxO holding a token, as a page holds it', () => {
    const TOKEN = `${'e'.repeat(56)}474552`;
    const withToken = (() => {
      const core = {
        id: '0'.repeat(64),
        body: {
          inputs: [{ txId: '2'.repeat(64), index: 0 }],
          outputs: [{ address: OWN, value: { coins: 5_000_000n, assets: new Map([[TOKEN, 7n]]) } }],
          fee: 200_000n,
        },
        witness: { signatures: new Map() },
      } as unknown as Cardano.Tx;
      const tx = Serialization.Transaction.fromCore(core);
      return { cbor: tx.toCbor(), hash: String(tx.getId()) as Cardano.TransactionId };
    })();
    const tokenIn = { txId: withToken.hash, index: 0 } as Cardano.HydratedTxIn;
    const spendsToken = { body: { inputs: [tokenIn], outputs: [], fee: 200_000n } } as unknown as Cardano.Tx;
    const pageUtxo = (tokens: string): Cardano.Utxo =>
      [tokenIn, { address: OWN, value: { coins: '5000000', assets: { [TOKEN]: tokens } } }] as unknown as Cardano.Utxo;
    const tokenHistory = [{ tx_hash: withToken.hash, cbor: withToken.cbor }];

    it('keeps a list that says what the chain says', async () => {
      const claimed = ref<readonly Cardano.Utxo[]>([pageUtxo('7')]);
      const { ownUtxos, misreported } = useProvenApprovalUtxos(ref(spendsToken), claimed, ref('Preview'), () => tokenHistory);
      await settle();
      expect(misreported.value).toBe(false);
      expect(ownUtxos.value).toBe(claimed.value);
    });

    it('asks for an acknowledgement when the list misstates the token count', async () => {
      const claimed = ref<readonly Cardano.Utxo[]>([pageUtxo('1')]);
      const { misreported } = useProvenApprovalUtxos(ref(spendsToken), claimed, ref('Preview'), () => tokenHistory);
      await settle();
      expect(misreported.value).toBe(true);
    });

    // tokenEntries throws on a quantity it cannot read (the swap signer refuses on it).
    // Here that threw out of the approval's setup.
    it('asks for an acknowledgement when the token quantity of a proven input cannot be read', async () => {
      const claimed = ref<readonly Cardano.Utxo[]>([pageUtxo('not a number')]);
      let check: ReturnType<typeof useProvenApprovalUtxos> | undefined;
      expect(() => {
        check = useProvenApprovalUtxos(ref(spendsToken), claimed, ref('Preview'), () => tokenHistory);
      }).not.toThrow();
      await settle();
      expect(check!.misreported.value).toBe(true);
      expect(check!.ownUtxos.value[0][1].value.assets?.get(TOKEN as Cardano.AssetId)).toBe(7n);
    });

    it('never blocks on an unreadable token quantity it cannot prove', async () => {
      const claimed = ref<readonly Cardano.Utxo[]>([pageUtxo('not a number')]);
      let check: ReturnType<typeof useProvenApprovalUtxos> | undefined;
      expect(() => {
        check = useProvenApprovalUtxos(ref(spendsToken), claimed, ref('Preview'), () => []);
      }).not.toThrow();
      await settle();
      expect(check!.misreported.value).toBe(false);
      expect(check!.ownUtxos.value).toBe(claimed.value);
    });

    it('checks again once the quantity can be read', async () => {
      const claimed = ref<readonly Cardano.Utxo[]>([pageUtxo('not a number')]);
      const { misreported } = useProvenApprovalUtxos(ref(spendsToken), claimed, ref('Preview'), () => tokenHistory);
      await settle();
      expect(misreported.value).toBe(true);
      claimed.value = [pageUtxo('7')];
      await settle();
      expect(misreported.value).toBe(false);
    });
  });

  it('never blocks when an input cannot be proven', async () => {
    const claimed = ref<readonly Cardano.Utxo[]>([utxo(OWN, 1_000_000n)]);
    const { ownUtxos, misreported } = useProvenApprovalUtxos(ref(spending), claimed, ref('Preview'), () => []);
    await settle();
    expect(misreported.value).toBe(false);
    expect(ownUtxos.value).toBe(claimed.value);
  });
});
