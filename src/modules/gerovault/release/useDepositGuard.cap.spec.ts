// The Send screens' deposit guard with the release cap (GV-37): a built transaction's outputs to a
// capped vault are checked against what it holds at this wallet's price; past the cap, or with its
// value unknown, the send is refused with a message that says so; addresses alone never cap.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { defineComponent, h } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { Cardano } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';
import type { VaultRecord, VaultStore } from '@/modules/gerovault/contracts';
import { GEROVAULT_CAP_INPUTS, GEROVAULT_DRILL_INPUTS, GEROVAULT_FUNDING_VERIFIER, GEROVAULT_NETWORK_GATE, GEROVAULT_STORE, GEROVAULT_WALLET, type GerovaultCapInputs } from '@/modules/gerovault/detail/contextKeys';
import { depositBlockMessage, isDepositWarning, useDepositGuard } from '@/modules/gerovault/detail/useDepositGuard';
import type { DrillInputs, DrillState } from '@/modules/gerovault/release/firstSpendDrill';

enableAutoUnmount(afterEach);

const ADA = 1_000_000n;
const PRICE = 0.5;
let address: string;
let record: VaultRecord;

beforeAll(() => {
  const script = (hash: string) => ({ type: Cardano.CredentialType.ScriptHash, hash: Hash28ByteBase16(hash) });
  address = Cardano.BaseAddress.fromCredentials(Cardano.NetworkId.Mainnet, script('a1'.repeat(28)), script('a2'.repeat(28))).toAddress().toBech32();
  record = {
    vaultId: 'ab'.repeat(32), network: 'mainnet', status: 'accepted', name: 'Ops treasury',
    paymentScriptHash: 'a1'.repeat(28), stakeScriptHash: 'a2'.repeat(28), manifest: { cbor: '', hash: '', version: 1 },
  } as unknown as VaultRecord;
});

/** The vault has spent once already (the first-spend drill is over): only the cap is left. */
const DRILL_DONE: DrillState = { kind: 'done', txId: 'cd'.repeat(32) };
const drillOf = (state: DrillState): DrillInputs => ({ state: async () => state });

function guard(inputs: GerovaultCapInputs, mainnetOpen = true, drill: DrillInputs = drillOf(DRILL_DONE), vault: VaultRecord = record, verified: boolean | (() => Promise<boolean>) = true) {
  let api!: ReturnType<typeof useDepositGuard>;
  const Host = defineComponent({ setup() { api = useDepositGuard(() => []); return () => h('div'); } });
  mount(Host, {
    global: {
      provide: {
        [GEROVAULT_STORE as symbol]: { list: async () => [vault] } as unknown as VaultStore,
        [GEROVAULT_WALLET as symbol]: () => ({ walletId: 7, network: 'mainnet' }),
        [GEROVAULT_FUNDING_VERIFIER as symbol]: typeof verified === 'function' ? verified : async () => verified,
        [GEROVAULT_CAP_INPUTS as symbol]: inputs,
        // The mainnet flag is on (off, nothing is sent at all: the kill switch).
        [GEROVAULT_NETWORK_GATE as symbol]: () => mainnetOpen,
        [GEROVAULT_DRILL_INPUTS as symbol]: drill,
      },
    },
  });
  return api;
}

const out = (lovelace: bigint, assets = 0) => ({ address, value: { coins: lovelace, assets: new Map(Array.from({ length: assets }, (_, i) => [`t${i}`, 1n])) } });
const t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);

describe('the deposit guard with no dollar cap', () => {
  it('lets any amount and tokens into a mainnet vault, with or without an ADA price, and reads no holding', async () => {
    let read = 0;
    const held = async () => { read++; return { lovelace: 0n, assets: 0 }; };
    expect(await guard({ held, adaUsd: () => PRICE }).check([address], [out(5_000_000n * ADA, 2)])).toBeNull();
    expect(await guard({ held, adaUsd: () => null }).check([address], [out(ADA)])).toBeNull();
    expect(read).toBe(0);
  });

  it('with the mainnet flag off sends nothing to the vault at all, before any cap is read', async () => {
    let read = 0;
    const api = guard({ held: async () => { read++; return { lovelace: 0n, assets: 0 }; }, adaUsd: () => PRICE }, false);
    const block = await api.check([address], [out(ADA)]);
    expect(block).toMatchObject({ reason: 'RELEASE_CLOSED', vaultId: record.vaultId });
    expect(depositBlockMessage(block!, t)).toBe('gerovault.release.depositsClosed {"name":"⁨Ops treasury⁩"}');
    expect(await api.check([address])).toMatchObject({ reason: 'RELEASE_CLOSED' });
    expect(read).toBe(0);
  });
});

describe('the deposit guard and the funding gate: a warning to confirm, never a refusal', () => {
  const cap = { held: async () => ({ lovelace: 0n, assets: 0 }), adaUsd: () => PRICE };

  it('warns for a vault not verified on this device until the user confirms it, then lets it through', async () => {
    const api = guard(cap, true, drillOf(DRILL_DONE), record, false);
    const warning = await api.check([address], [out(10n * ADA)]);
    expect(warning).toMatchObject({ blocked: true, reason: 'NOT_VERIFIED', vaultId: record.vaultId });
    expect(isDepositWarning(warning!)).toBe(true);
    api.confirm(record.vaultId);
    expect(api.block.value).toBeNull();
    expect(await api.check([address], [out(10n * ADA)])).toBeNull();
  });

  it('holds a confirmation to that warning on that address: another address of the vault asks again', async () => {
    const api = guard(cap, true, drillOf(DRILL_DONE), record, false);
    expect(await api.check([address])).toMatchObject({ reason: 'NOT_VERIFIED' });
    api.confirm(record.vaultId);
    expect(await api.check([address])).toBeNull();
    // The same payment script without the vault's stake part: funds no vault screen would show.
    const otherStake = Cardano.EnterpriseAddress.fromCredentials(Cardano.NetworkId.Mainnet, { type: Cardano.CredentialType.ScriptHash, hash: Hash28ByteBase16('a1'.repeat(28)) }).toAddress().toBech32();
    expect(await api.check([otherStake], [out(10n * ADA)].map(o => ({ ...o, address: otherStake })))).toMatchObject({ reason: 'OTHER_ADDRESS', vaultId: record.vaultId });
  });

  it('forgets every confirmation when a new payment starts (reset)', async () => {
    const api = guard(cap, true, drillOf(DRILL_DONE), record, false);
    await api.check([address]);
    api.confirm(record.vaultId);
    expect(await api.check([address])).toBeNull();
    api.reset();
    expect(await api.check([address])).toMatchObject({ reason: 'NOT_VERIFIED' });
  });

  it('never shows, in a new payment, an answer asked for the one before (a check still running at reset)', async () => {
    let answer = (_: boolean) => undefined as void;
    const slow = () => new Promise<boolean>(resolve => { answer = resolve; });
    const api = guard(cap, true, drillOf(DRILL_DONE), record, slow);
    await flushPromises();
    const earlier = api.check([address]);
    await flushPromises();
    api.reset();
    answer(false);
    expect(await earlier).toMatchObject({ reason: 'NOT_VERIFIED' });
    expect(api.block.value).toBeNull();
  });

  it('warns for a candidate and a vault with no manifest too, and never for the release gate', async () => {
    const candidate = await guard(cap, true, drillOf(DRILL_DONE), { ...record, status: 'candidate' } as VaultRecord).check([address]);
    expect(candidate).toMatchObject({ reason: 'CANDIDATE' });
    expect(isDepositWarning(candidate!)).toBe(true);
    const bare = await guard(cap, true, drillOf(DRILL_DONE), { ...record, manifest: null } as unknown as VaultRecord).check([address]);
    expect(bare).toMatchObject({ reason: 'NO_MANIFEST' });
    expect(isDepositWarning(bare!)).toBe(true);
    const closed = guard(cap, false, drillOf(DRILL_DONE), record, false);
    const refusal = await closed.check([address]);
    expect(refusal).toMatchObject({ reason: 'RELEASE_CLOSED' });
    expect(isDepositWarning(refusal!)).toBe(false);
    closed.confirm(record.vaultId);
    expect(await closed.check([address])).toMatchObject({ reason: 'RELEASE_CLOSED' });
  });
});

describe('the deposit guard and a vault that has not spent yet (GV-21, a suggestion only)', () => {
  // The funding gate is answered here by the test (`guard` provides a verifier that says yes): the
  // point is that the guard no longer reads the first spend, or who pays, on top of that gate.
  const cap = { held: async () => ({ lovelace: 0n, assets: 0 }), adaUsd: () => PRICE };
  // This wallet's own entry is an owner, or a backup holder.
  const as = (role: 'owner' | 'backupHolder') => ({ ...record, participants: [{ role, self: true }] } as unknown as VaultRecord);

  it('adds no limit of its own: any amount and tokens, whoever pays, and never reads the first spend', async () => {
    let reads = 0;
    const counting: DrillInputs = { state: async () => { reads++; return { kind: 'in_force' }; } };
    expect(await guard(cap, true, counting, as('owner')).check([address], [out(500n * ADA, 2)])).toBeNull();
    expect(await guard(cap, true, counting, as('backupHolder')).check([address], [out(500n * ADA)])).toBeNull();
    expect(reads).toBe(0);
  });
});
