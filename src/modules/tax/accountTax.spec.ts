// An account's History › Tax: the stake address it reads (mainnet, a key stake address only), how
// each wallet type proves it, and what it can be read together with (other accounts only with a
// grant held, vaults always, never itself twice, at most 19 others).
import { describe, expect, it } from 'vitest';
import { WalletType } from '@/models/types';
import { accountTaxStakeAddress, accountTaxTogether, isTaxMainnetAccount, taxNetworkOf, taxProofMethod, type TaxAccountRecord } from './accountTax';
import { accountStake, VAULT_STAKE } from './__fixtures__/taxFixtures';

const ME = accountStake('11');
const record = (id: number, extra: Partial<TaxAccountRecord> = {}): TaxAccountRecord => ({
  id, name: `Wallet ${id}`, chain: 'Cardano', network: 'Mainnet', type: WalletType.Normal, stakeAddress: accountStake((10 + id).toString(16).padStart(2, '0')), ...extra,
});

describe('the stake address an account reads', () => {
  it('is the first mainnet key stake address of the record or its keys', () => {
    expect(accountTaxStakeAddress({ chain: 'Cardano', network: 'Mainnet' }, [undefined, ME])).toBe(ME);
    expect(accountTaxStakeAddress({ chain: 'Cardano', network: 'Mainnet' }, ['addr1qx', ME])).toBe(ME);
    expect(accountTaxStakeAddress({ chain: 'Cardano', network: 'Mainnet' }, [VAULT_STAKE])).toBeUndefined();
  });

  it('is none off mainnet or on another chain', () => {
    expect(accountTaxStakeAddress({ chain: 'Cardano', network: 'Preprod' }, [ME])).toBeUndefined();
    expect(accountTaxStakeAddress({ chain: 'Bitcoin', network: 'Mainnet' }, [ME])).toBeUndefined();
    expect(isTaxMainnetAccount(null)).toBe(false);
    expect(taxNetworkOf({ network: 'Mainnet' })).toBe('mainnet');
    expect(taxNetworkOf({ network: 'Preprod' })).toBe('preprod');
  });
});

describe('how an account proves its stake key', () => {
  it.each([
    [{ type: WalletType.Normal }, 'password'],
    [{ type: WalletType.Normal, encryptionMethod: 'prf' as const }, 'passkey'],
    [{ type: WalletType.Normal, prfEncryptedPrivateKey: 'x', webAuthnCredentialId: 'y' }, 'passkey'],
    [{ type: WalletType.Google, encryptionMethod: 'mpc' as const }, 'mpc'],
    [{ type: WalletType.Google }, 'unavailable'],
    [{ type: WalletType.Ledger }, 'ledger'],
    [{ type: WalletType.Trezor }, 'trezor'],
    [{ type: WalletType.Keystone }, 'keystone'],
    [{ type: WalletType.Watch }, 'unavailable'],
    [{ type: WalletType.Normal, chain: 'Bitcoin' }, 'unavailable'],
  ])('%o signs by %s', (extra, method) => {
    expect(taxProofMethod(record(1, extra))).toBe(method);
  });
});

describe('what an account is read together with', () => {
  const vault = { id: 'v1', name: 'Ops treasury', stakeAddress: VAULT_STAKE };

  it('offers other mainnet accounts only with a grant held, then the vaults; never itself', () => {
    const wallets = [record(1), record(2), record(3), record(4, { network: 'Preprod' }), record(5, { chain: 'Bitcoin' }), record(6, { type: WalletType.Watch })];
    const proved = new Set([wallets[1].stakeAddress!, wallets[5].stakeAddress!]);
    const out = accountTaxTogether({ id: 1 }, wallets, w => accountTaxStakeAddress(w, [w.stakeAddress]), a => proved.has(a), [vault]);
    expect(out.offered).toEqual([
      { id: 'account:2', name: 'Wallet 2', stakeAddress: wallets[1].stakeAddress },
      { id: 'vault:v1', name: 'Ops treasury', stakeAddress: VAULT_STAKE },
    ]);
    // Wallet 3 waits for its proof; testnet, Bitcoin and watch wallets are never offered.
    expect(out.unproved).toBe(1);
  });

  it('names an added account within its wallet, and lists a stake address once', () => {
    const wallets = [record(1), record(2, { name: 'Account #1', parentWalletId: 1, accountIndex: 1 }), record(3, { stakeAddress: record(2).stakeAddress })];
    const out = accountTaxTogether({ id: 1 }, wallets, w => w.stakeAddress, () => true);
    expect(out.offered).toEqual([{ id: 'account:2', name: 'Wallet 1 · Account #1', stakeAddress: wallets[1].stakeAddress }]);
  });

  it('never offers the account\'s own stake address again, and stops at 19 others', () => {
    const wallets = Array.from({ length: 30 }, (_, i) => record(i + 1));
    const out = accountTaxTogether({ id: 1 }, [...wallets, record(99, { stakeAddress: wallets[0].stakeAddress })], w => w.stakeAddress, () => true);
    expect(out.offered).toHaveLength(19);
    expect(out.offered.some(o => o.stakeAddress === wallets[0].stakeAddress)).toBe(false);
  });
});
