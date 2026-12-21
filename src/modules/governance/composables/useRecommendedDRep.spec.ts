// Whether Gero's own DRep is suggested to this wallet right now. Every case that could make the
// suggestion wrong or unwelcome has to end in "nothing to show": these are the rules listed in
// utils/recommendedDRep.ts, held one by one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, type EffectScope } from 'vue';

const getDRepById = vi.fn();
vi.mock('@/api/blockchain-api', () => ({ default: { getDRepById: (...args: unknown[]) => getDRepById(...args) } }));

import { walletStore } from '@/stores/walletStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { parseDRepId, toCip129 } from '@/shared/utils/drepId';
import { RECOMMENDED_DREP_MAINNET } from '@/utils/recommendedDRep';
import {
  delegateTargetOf,
  resetRecommendedDRepForTests,
  useRecommendedDRep,
  type UseRecommendedDRep,
} from './useRecommendedDRep';

const HEX = parseDRepId(RECOMMENDED_DREP_MAINNET)!.credentialHex;

function gero(over: Record<string, unknown> = {}) {
  return {
    drep_id: RECOMMENDED_DREP_MAINNET,
    hex: HEX,
    has_script: false,
    registered: true,
    active: true,
    amount: '7000000',
    votes: [{ proposal_id: 'p0', vote: 'Yes', block_time: 1_700_000_000 }],
    delegators: [{ stake_address: 'stake1' }, { stake_address: 'stake2' }],
    metadata: { meta_json: { body: { givenName: 'Gero', references: [{ '@type': 'Link', label: 'Website', uri: 'https://gerowallet.io/' }] } } },
    ...over,
  };
}

let scope: EffectScope | null = null;

async function ask(): Promise<UseRecommendedDRep> {
  scope = effectScope();
  const answer = scope.run(() => useRecommendedDRep())!;
  for (let i = 0; i < 4; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
  return answer;
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetRecommendedDRepForTests();
  getDRepById.mockResolvedValue(gero());
  walletStore.loggedWallet = { chain: 'Cardano', network: 'Mainnet' } as never;
  walletStore.account = { drep_id: '' } as never;
  walletStore.keys = null;
  vi.spyOn(featureFlagsStore, 'isRecommendedDRepEnabled').mockReturnValue(true);
  vi.spyOn(featureFlagsStore, 'isGovernanceEnabled').mockReturnValue(true);
});

afterEach(() => {
  scope?.stop();
  scope = null;
  vi.restoreAllMocks();
});

describe('useRecommendedDRep', () => {
  it('suggests the reviewed DRep to a mainnet Cardano wallet with no DRep, from its directory record', async () => {
    const { suggestion } = await ask();
    expect(suggestion.value?.drep_id).toBe(RECOMMENDED_DREP_MAINNET);
    expect(getDRepById).toHaveBeenCalledWith(RECOMMENDED_DREP_MAINNET, 'Cardano', 'Mainnet');
  });

  it('reads the record once, however many screens ask', async () => {
    await ask();
    scope?.stop();
    await ask();
    expect(getDRepById).toHaveBeenCalledTimes(1);
  });

  it('suggests nothing and asks nothing when the kill switch is off', async () => {
    vi.spyOn(featureFlagsStore, 'isRecommendedDRepEnabled').mockReturnValue(false);
    const { suggestion } = await ask();
    expect(suggestion.value).toBeNull();
    expect(getDRepById).not.toHaveBeenCalled();
  });

  it('suggests nothing and asks nothing while governance is off', async () => {
    vi.spyOn(featureFlagsStore, 'isGovernanceEnabled').mockReturnValue(false);
    expect((await ask()).suggestion.value).toBeNull();
    expect(getDRepById).not.toHaveBeenCalled();
  });

  it('signs for the reviewed id whatever credential the directory names', async () => {
    getDRepById.mockResolvedValue(gero({ hex: 'ab'.repeat(28), has_script: true }));
    const { suggestion } = await ask();
    expect(suggestion.value).toMatchObject({ drep_id: RECOMMENDED_DREP_MAINNET, hex: HEX, has_script: false });
  });

  it.each([['another DRep', toCip129('ab'.repeat(28))], ['no id', undefined]])(
    'suggests nothing when the directory answers with %s', async (_label, drep_id) => {
      getDRepById.mockResolvedValue(gero({ drep_id }));
      expect((await ask()).suggestion.value).toBeNull();
    },
  );

  it('suggests nothing on a network with no reviewed DRep, or on another chain', async () => {
    walletStore.loggedWallet = { chain: 'Cardano', network: 'Preprod' } as never;
    expect((await ask()).suggestion.value).toBeNull();
    scope?.stop();
    walletStore.loggedWallet = { chain: 'Bitcoin', network: 'Mainnet' } as never;
    expect((await ask()).suggestion.value).toBeNull();
    expect(getDRepById).not.toHaveBeenCalled();
  });

  it.each([
    ['retired', { registered: false }],
    ['inactive', { active: false }],
    ['of unknown standing', { active: undefined }],
  ])('never suggests a DRep that is %s', async (_label, over) => {
    getDRepById.mockResolvedValue(gero(over));
    expect((await ask()).suggestion.value).toBeNull();
  });

  it('suggests nothing when the directory has no record of it, and asks again the next time a screen asks', async () => {
    getDRepById.mockResolvedValueOnce(null);
    expect((await ask()).suggestion.value).toBeNull();

    // The directory has caught up by the next screen: the earlier "not found" was not kept.
    scope?.stop();
    expect((await ask()).suggestion.value?.drep_id).toBe(RECOMMENDED_DREP_MAINNET);
    expect(getDRepById).toHaveBeenCalledTimes(2);
  });

  it('suggests nothing when the read fails, and tries again the next time a screen asks', async () => {
    getDRepById.mockRejectedValueOnce(new Error('offline'));
    expect((await ask()).suggestion.value).toBeNull();
    scope?.stop();
    expect((await ask()).suggestion.value?.drep_id).toBe(RECOMMENDED_DREP_MAINNET);
  });

  it('survives a client that throws before returning a promise', async () => {
    getDRepById.mockImplementationOnce(() => {
      throw new TypeError('not a function');
    });
    expect((await ask()).suggestion.value).toBeNull();
  });

  it('suggests nothing to a wallet that already delegates to it, in whatever form the id is written', async () => {
    walletStore.account = { drep_id: HEX } as never;
    expect((await ask()).suggestion.value).toBeNull();
  });

  it('still suggests it to a wallet that delegates elsewhere, abstains or chose no confidence', async () => {
    for (const drepId of ['drep_always_abstain', 'drep_always_no_confidence']) {
      walletStore.account = { drep_id: drepId } as never;
      expect((await ask()).suggestion.value?.drep_id).toBe(RECOMMENDED_DREP_MAINNET);
      scope?.stop();
    }
  });

  it('tells apart a wallet with no DRep from one that has made a choice already', async () => {
    expect((await ask()).audience.value).toBe('none');
    for (const drepId of ['drep1other', 'drep_always_abstain', 'drep_always_no_confidence']) {
      scope?.stop();
      walletStore.account = { drep_id: drepId } as never;
      expect((await ask()).audience.value).toBe('other');
    }
  });

  it('names no audience before the account is loaded, or when there is nothing to suggest', async () => {
    walletStore.account = null;
    const early = await ask();
    // Still a suggestion for the screens that list DReps; nobody is told "you have no DRep" yet.
    expect(early.suggestion.value).not.toBeNull();
    expect(early.audience.value).toBeNull();

    scope?.stop();
    walletStore.account = { drep_id: HEX } as never;
    expect((await ask()).audience.value).toBeNull();

    scope?.stop();
    walletStore.account = { drep_id: '' } as never;
    const hiddenOne = await ask();
    hiddenOne.hide();
    expect(hiddenOne.audience.value).toBeNull();
  });

  it('suggests nothing to the wallet that is the DRep', async () => {
    walletStore.keys = { drep129: [{ cred: HEX, address: RECOMMENDED_DREP_MAINNET }] } as never;
    expect((await ask()).suggestion.value).toBeNull();
  });

  it('stays hidden once hidden: on this screen, on the next one, and after a reload', async () => {
    const first = await ask();
    expect(first.suggestion.value).not.toBeNull();
    first.hide();
    expect(first.suggestion.value).toBeNull();

    scope?.stop();
    expect((await ask()).suggestion.value).toBeNull();

    // A reload: the page state is gone, what the device remembers is not.
    scope?.stop();
    resetRecommendedDRepForTests();
    expect((await ask()).suggestion.value).toBeNull();
  });
});

describe('useRecommendedDRep across open pages', () => {
  const HIDDEN_KEY = 'gero.recommendedDRep.hidden.v1';
  /** What this page hears when ANOTHER open page of the extension writes to the shared storage. */
  const fromAnotherPage = (key: string | null): void => {
    window.dispatchEvent(new StorageEvent('storage', { key }));
  };

  it('is hidden here at once when another open page hides it, with no reload', async () => {
    const here = await ask();
    expect(here.suggestion.value).not.toBeNull();

    localStorage.setItem(HIDDEN_KEY, '1');
    fromAnotherPage(HIDDEN_KEY);
    expect(here.hidden.value).toBe(true);
    expect(here.suggestion.value).toBeNull();
    expect(here.audience.value).toBeNull();
  });

  it('takes no notice of another key changing', async () => {
    const here = await ask();
    localStorage.setItem(HIDDEN_KEY, '1');
    fromAnotherPage('gero.walletListValues.v1');
    expect(here.suggestion.value).not.toBeNull();
  });

  it('follows the storage when it is cleared as a whole', async () => {
    localStorage.setItem(HIDDEN_KEY, '1');
    resetRecommendedDRepForTests();
    const here = await ask();
    expect(here.suggestion.value).toBeNull();

    localStorage.clear();
    fromAnotherPage(null);
    expect(here.suggestion.value).not.toBeNull();
  });
});

describe('delegateTargetOf', () => {
  it('hands the delegation dialog the record as the directory would', () => {
    expect(delegateTargetOf(gero() as never)).toEqual({
      id: RECOMMENDED_DREP_MAINNET,
      name: 'Gero',
      image: undefined,
      delegators: 2,
      votes: 1,
      voting_power: 7_000_000n,
      hex: HEX,
      has_script: false,
      links: [{ '@type': 'Link', label: 'Website', uri: 'https://gerowallet.io/' }],
    });
  });
});
