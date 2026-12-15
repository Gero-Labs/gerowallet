// The staking and governance screens show what the stake key delegates: the stake-level total
// (`delegatedStakeLovelace`), locked UTxOs and withdrawable rewards included. The store's
// `controlled_amount` is the spendable part only, so none of them may show it as the stake.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');

describe('stake figures on the staking and governance screens', () => {
  it.each([
    ['the staking card total', '../dashboard/components/StakingCard.vue'],
    ['the start card "would stake"', './components/StakingStartCard.vue'],
    ['the delegate receipt and its yield estimate', './dialogs/DelegateDialog.vue'],
    ['the DRep delegation amount and donation estimate', '../governance/dialogs/DRepDelegateDialog.vue'],
    ['the voting power on My governance', '../governance/views/MyGovernance.vue'],
  ])('%s reads the stake-level total', (_what, path) => {
    const source = read(path);
    expect(source).toContain('delegatedStakeLovelace(');
    expect(source).not.toContain('controlled_amount');
  });
});
