import { describe, it, expect } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';
import { dappStakedLockedLovelace, dappStakedPositions, reduceDappStaked } from './dappStaked';
import type { DappStakingDeployment } from '@/utils/dappStakingDeployments';

const SCRIPT = 'aa'.repeat(28);
const OTHER_SCRIPT = 'ab'.repeat(28);
const PROOF = 'cc'.repeat(28);
const STAKE = '01'.repeat(28);
const FLDT = `${'dd'.repeat(28)}464c4454`;
const EXTRA = `${'ee'.repeat(28)}58`;

const DEPLOYMENT: DappStakingDeployment = {
  id: 'fx',
  dappName: 'Fixture',
  scriptHash: SCRIPT,
  stakedUnits: [FLDT],
  proofPolicy: PROOF,
  evidence: { stakingTx: '0'.repeat(64), source: 'fixture', reviewedAt: '2026-12-09' },
};

function addr(script: string): Cardano.PaymentAddress {
  return Cardano.BaseAddress.fromCredentials(
    Cardano.NetworkId.Mainnet,
    { hash: Hash28ByteBase16(script), type: Cardano.CredentialType.ScriptHash },
    { hash: Hash28ByteBase16(STAKE), type: Cardano.CredentialType.KeyHash },
  ).toAddress().toBech32() as Cardano.PaymentAddress;
}

let seq = 0;
function utxo(script: string, lovelace: bigint, assets: Record<string, bigint>): Cardano.Utxo {
  seq += 1;
  return [
    { txId: seq.toString(16).padStart(64, '0') as Cardano.TransactionId, index: 0, address: addr(script) },
    {
      address: addr(script),
      value: {
        coins: lovelace,
        assets: new Map(Object.entries(assets).map(([k, v]) => [k as Cardano.AssetId, v])),
      },
    },
  ] as unknown as Cardano.Utxo;
}

const proof = (n: string) => `${PROOF}${n}`;

describe('reduceDappStaked', () => {
  it('sums one proven UTxO', () => {
    const r = reduceDappStaked(
      [utxo(SCRIPT, 2_611_860n, { [FLDT]: 2_083_786_213n, [proof('01')]: 1n })],
      [DEPLOYMENT],
    );
    expect(r).toEqual({ fx: { dappName: 'Fixture', lovelace: '2611860', units: { [FLDT]: '2083786213' } } });
  });

  it('sums several UTxOs per unit and lovelace', () => {
    const r = reduceDappStaked(
      [
        utxo(SCRIPT, 2_000_000n, { [FLDT]: 10n, [proof('01')]: 1n }),
        utxo(SCRIPT, 3_000_000n, { [FLDT]: 5n, [proof('02')]: 1n }),
      ],
      [DEPLOYMENT],
    );
    expect(r['fx'].lovelace).toBe('5000000');
    expect(r['fx'].units[FLDT]).toBe('15');
  });

  it('does not count a UTxO without a proof token', () => {
    expect(reduceDappStaked([utxo(SCRIPT, 2_000_000n, { [FLDT]: 10n })], [DEPLOYMENT])).toEqual({});
  });

  it('does not count two proof tokens or a proof quantity of two', () => {
    expect(
      reduceDappStaked(
        [
          utxo(SCRIPT, 2_000_000n, { [FLDT]: 10n, [proof('01')]: 1n, [proof('02')]: 1n }),
          utxo(SCRIPT, 2_000_000n, { [FLDT]: 10n, [proof('03')]: 2n }),
        ],
        [DEPLOYMENT],
      ),
    ).toEqual({});
  });

  it('ignores unknown tokens and never lists the proof token', () => {
    const r = reduceDappStaked(
      [utxo(SCRIPT, 2_000_000n, { [FLDT]: 10n, [EXTRA]: 99n, [proof('01')]: 1n })],
      [DEPLOYMENT],
    );
    expect(Object.keys(r['fx'].units)).toEqual([FLDT]);
  });

  it('ignores a UTxO at a script not in the list', () => {
    expect(
      reduceDappStaked([utxo(OTHER_SCRIPT, 2_000_000n, { [FLDT]: 10n, [proof('01')]: 1n })], [DEPLOYMENT]),
    ).toEqual({});
  });

  describe('with a receipt policy', () => {
    const RECEIPT = 'dd'.repeat(28);
    const WITH_RECEIPT = { ...DEPLOYMENT, receiptPolicy: RECEIPT };
    const position = utxo(SCRIPT, 2_000_000n, { [FLDT]: 10n, [proof('01')]: 1n });

    it('counts a position whose matching receipt the wallet holds', () => {
      const r = reduceDappStaked([position], [WITH_RECEIPT], new Set([`${RECEIPT}01`]));
      expect(r['fx'].units[FLDT]).toBe('10');
      expect(r['fx'].lovelace).toBe('2000000');
    });

    it('drops a position whose receipt left the wallet', () => {
      expect(reduceDappStaked([position], [WITH_RECEIPT], new Set())).toEqual({});
    });

    it('drops a position when the wallet holds a receipt for another position', () => {
      expect(reduceDappStaked([position], [WITH_RECEIPT], new Set([`${RECEIPT}02`]))).toEqual({});
    });

    it('needs no receipt for a deployment without a receipt policy', () => {
      expect(reduceDappStaked([position], [DEPLOYMENT], new Set())['fx'].units[FLDT]).toBe('10');
    });
  });

  describe('with reviewed pools', () => {
    const POOLS = { configScriptHash: 'ef'.repeat(28), poolNftPolicy: 'fe'.repeat(28), poolNftNames: ['01'] };
    const WITH_POOLS = { ...DEPLOYMENT, pools: POOLS };
    const position = utxo(SCRIPT, 2_000_000n, { [FLDT]: 10n, [proof('aa')]: 1n });

    it('hides a position with no verdict', () => {
      expect(reduceDappStaked([position], [WITH_POOLS])).toEqual({});
    });

    it('counts a position only when its pool is verified', () => {
      const asked: string[] = [];
      const r = reduceDappStaked([position], [WITH_POOLS], new Set(), (p) => {
        asked.push(`${p.deployment.id}:${p.proofName}`);
        return true;
      });
      expect(asked).toEqual(['fx:aa']);
      expect(r['fx'].units[FLDT]).toBe('10');
      expect(reduceDappStaked([position], [WITH_POOLS], new Set(), () => false)).toEqual({});
    });

    it('does not ask about a deployment without pools', () => {
      let asked = 0;
      const r = reduceDappStaked([position], [DEPLOYMENT], new Set(), () => {
        asked++;
        return false;
      });
      expect(asked).toBe(0);
      expect(r['fx'].units[FLDT]).toBe('10');
    });
  });
});

describe('dappStakedPositions', () => {
  it('lists each UTxO that passes the proof and receipt rules, with its deployment and proof name', () => {
    const good = utxo(SCRIPT, 2_000_000n, { [FLDT]: 10n, [proof('0a0b')]: 1n });
    const stray = utxo(SCRIPT, 1_000_000n, { [FLDT]: 10n });
    const positions = dappStakedPositions([good, stray], [DEPLOYMENT]);
    expect(positions).toEqual([{ utxo: good, deployment: DEPLOYMENT, proofName: '0a0b' }]);
  });
});

describe('dappStakedLockedLovelace', () => {
  it('sums the lovelace of every UTxO, counted or not', () => {
    expect(dappStakedLockedLovelace([
      utxo(SCRIPT, 2_000_000n, { [FLDT]: 10n, [proof('01')]: 1n }),
      utxo(SCRIPT, 1_500_000n, { [FLDT]: 10n }),
    ])).toBe('3500000');
    expect(dappStakedLockedLovelace([])).toBe('0');
  });
});
