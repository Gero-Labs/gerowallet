import { describe, expect, it } from 'vitest';
import { assessProposal, proposalBlockMessage, type ProposalLike } from './proposalChains';
import { BITCOIN_MAINNET, CARDANO_MAINNET, CARDANO_PREPROD } from './chainUtils';

const EIP155 = 'eip155:1';
const MAINNET = { chain: 'Cardano', network: 'Mainnet' };
const PREPROD = { chain: 'Cardano', network: 'Preprod' };
const ns = (...chains: string[]) => ({ chains, methods: [], events: [] });

describe('assessProposal: the approval table', () => {
  it.each<[string, ProposalLike, { chain: string; network: string }, boolean, string | null]>([
    ['optional eip155 + cip34 mainnet', { optionalNamespaces: { eip155: ns(EIP155), cip34: ns(CARDANO_MAINNET) } }, MAINNET, true, null],
    ['required eip155, optional cip34', { requiredNamespaces: { eip155: ns(EIP155) }, optionalNamespaces: { cip34: ns(CARDANO_MAINNET) } }, MAINNET, false, 'REQUIRED_UNSUPPORTED'],
    ['optional eip155 only', { optionalNamespaces: { eip155: ns(EIP155) } }, MAINNET, false, 'NO_SUPPORTED_NETWORK'],
    ['optional cip34 mainnet on a preprod wallet', { optionalNamespaces: { cip34: ns(CARDANO_MAINNET) } }, PREPROD, false, 'NO_MATCHING_CHAIN'],
    ['required cip34 mainnet, optional cip34 preprod', { requiredNamespaces: { cip34: ns(CARDANO_MAINNET) }, optionalNamespaces: { cip34: ns(CARDANO_PREPROD) } }, MAINNET, true, null],
    ['no chains at all', { requiredNamespaces: {}, optionalNamespaces: {} }, MAINNET, false, 'NO_CHAINS'],
  ])('%s', (_name, proposal, wallet, canApprove, reason) => {
    const result = assessProposal(proposal, wallet);
    expect(result.canApprove).toBe(canApprove);
    expect(result.reason).toBe(reason);
  });

  it('refuses a proposal with no chains for any wallet, and with no wallet', () => {
    expect(assessProposal({}, PREPROD).reason).toBe('NO_CHAINS');
    expect(assessProposal({}, { chain: 'Bitcoin', network: 'Mainnet' }).reason).toBe('NO_CHAINS');
    expect(assessProposal({}, null).reason).toBe('NO_CHAINS');
  });
});

describe('assessProposal: details', () => {
  it('reads chains given as the namespace key', () => {
    const result = assessProposal({ optionalNamespaces: { [EIP155]: { methods: [] }, [CARDANO_MAINNET]: { methods: [] } } }, MAINNET);
    expect(result.canApprove).toBe(true);
    expect(result.chains.map(c => c.id)).toEqual([EIP155, CARDANO_MAINNET]);
  });

  it('enforces a required chain given as the namespace key', () => {
    const result = assessProposal({ requiredNamespaces: { [EIP155]: {} }, optionalNamespaces: { cip34: ns(CARDANO_MAINNET) } }, MAINNET);
    expect(result.reason).toBe('REQUIRED_UNSUPPORTED');
  });

  it('never lets an optional entry hide a required one under the same key', () => {
    const result = assessProposal({ requiredNamespaces: { cip34: ns(CARDANO_MAINNET) }, optionalNamespaces: { cip34: ns(CARDANO_PREPROD) } }, PREPROD);
    expect(result.canApprove).toBe(false);
    expect(result.reason).toBe('REQUIRED_OTHER_CHAIN');
    expect(result.chains).toEqual([
      expect.objectContaining({ id: CARDANO_MAINNET, required: true, supported: true, active: false }),
      expect.objectContaining({ id: CARDANO_PREPROD, required: false, supported: true, active: true }),
    ]);
  });

  it('counts a chain both required and optional as required', () => {
    const result = assessProposal({ requiredNamespaces: { cip34: ns(CARDANO_MAINNET) }, optionalNamespaces: { cip34: ns(CARDANO_MAINNET) } }, MAINNET);
    expect(result.chains).toEqual([expect.objectContaining({ id: CARDANO_MAINNET, required: true })]);
    expect(result.canApprove).toBe(true);
  });

  it('refuses a required chain Gero supports but the active wallet does not serve', () => {
    const result = assessProposal({ requiredNamespaces: { bip122: ns(BITCOIN_MAINNET) }, optionalNamespaces: { cip34: ns(CARDANO_MAINNET) } }, MAINNET);
    expect(result.reason).toBe('REQUIRED_OTHER_CHAIN');
  });

  it('accepts a proposal whose required chains the SDK moved into optional (sign-client >= 2.21)', () => {
    const result = assessProposal({ requiredNamespaces: {}, optionalNamespaces: { eip155: ns(EIP155), cip34: ns(CARDANO_MAINNET, CARDANO_PREPROD) } }, PREPROD);
    expect(result.canApprove).toBe(true);
    expect(result.activeChain).toBe(CARDANO_PREPROD);
  });

  it('treats a required namespace that names no chain as an unsupported requirement', () => {
    const result = assessProposal({ requiredNamespaces: { eip155: { methods: ['eth_sign'] } }, optionalNamespaces: { cip34: ns(CARDANO_MAINNET) } }, MAINNET);
    expect(result.reason).toBe('REQUIRED_UNSUPPORTED');
    expect(result.chains[0]).toMatchObject({ id: 'eip155', required: true, supported: false });
  });

  it('refuses when no wallet, or a wallet on a chain WalletConnect cannot serve, is active', () => {
    const proposal = { optionalNamespaces: { cip34: ns(CARDANO_MAINNET) } };
    expect(assessProposal(proposal, null).reason).toBe('NO_WALLET');
    expect(assessProposal(proposal, { chain: 'Midnight', network: 'Mainnet' }).reason).toBe('NO_WALLET');
  });

  it('marks each chain for display: supported, active and its Gero name', () => {
    const result = assessProposal({ optionalNamespaces: { eip155: ns(EIP155), cip34: ns(CARDANO_MAINNET, CARDANO_PREPROD) } }, MAINNET);
    expect(result.chains).toEqual([
      { id: EIP155, required: false, supported: false, active: false, label: 'Ethereum' },
      { id: CARDANO_MAINNET, required: false, supported: true, active: true, label: 'Cardano Mainnet' },
      { id: CARDANO_PREPROD, required: false, supported: true, active: false, label: 'Cardano Preprod' },
    ]);
  });

  it('ignores malformed entries instead of throwing', () => {
    const proposal = { optionalNamespaces: { cip34: { chains: [CARDANO_MAINNET, 7, null] }, junk: null } } as unknown as ProposalLike;
    expect(assessProposal(proposal, MAINNET).canApprove).toBe(true);
    expect(assessProposal(null, MAINNET).reason).toBe('NO_CHAINS');
  });
});

describe('proposalBlockMessage', () => {
  it('is null when Approve is on', () => {
    expect(proposalBlockMessage(assessProposal({ optionalNamespaces: { cip34: ns(CARDANO_MAINNET) } }, MAINNET))).toBeNull();
  });

  it('names the required chains Gero does not support', () => {
    const result = assessProposal({ requiredNamespaces: { eip155: ns(EIP155, 'eip155:137') }, optionalNamespaces: { cip34: ns(CARDANO_MAINNET) } }, MAINNET);
    expect(proposalBlockMessage(result)).toEqual({ key: 'walletConnect.block.requiredUnsupported', params: { chains: 'Ethereum, Polygon' } });
  });

  it('leaves unknown identifiers in the details instead of the blocking explanation', () => {
    const result = assessProposal({ requiredNamespaces: { unknown: ns('unknown:123') } }, MAINNET);
    expect(result.canApprove).toBe(false);
    expect(proposalBlockMessage(result)).toEqual({ key: 'walletConnect.block.unknownRequired', params: {} });
    expect(result.chains[0].id).toBe('unknown:123');
  });

  it('names the required network the wallet is not on', () => {
    const result = assessProposal({ requiredNamespaces: { cip34: ns(CARDANO_MAINNET) } }, PREPROD);
    expect(proposalBlockMessage(result)).toEqual({ key: 'walletConnect.block.requiredOtherChain', params: { chains: 'Cardano Mainnet' } });
  });

  it('distinguishes a fixable mismatch from no network Gero can serve', () => {
    const offers = { optionalNamespaces: { eip155: ns(EIP155), cip34: ns(CARDANO_MAINNET) } };
    expect(proposalBlockMessage(assessProposal(offers, PREPROD))).toEqual({
      key: 'walletConnect.block.noMatchingChain', params: { chains: 'Cardano Mainnet' },
    });
    expect(proposalBlockMessage(assessProposal({ optionalNamespaces: { eip155: ns(EIP155) } }, MAINNET))?.key)
      .toBe('walletConnect.block.noSupportedNetwork');
  });

  it('never recommends switching back and forth between required networks', () => {
    const both = { requiredNamespaces: { cip34: ns(CARDANO_MAINNET), bip122: ns(BITCOIN_MAINNET) } };
    for (const wallet of [MAINNET, { chain: 'Bitcoin', network: 'Mainnet' }]) {
      expect(assessProposal(both, wallet)).toMatchObject({ canApprove: false, reason: 'MULTIPLE_REQUIRED' });
    }
  });

  it.each(['methods', 'events'])('blocks missing required %s only', field => {
    const namespace = { [CARDANO_MAINNET]: { [field]: ['missing'] } };
    expect(assessProposal({ requiredNamespaces: namespace }, MAINNET)).toMatchObject({
      canApprove: false, reason: 'UNSUPPORTED_CAPABILITY', missingCapabilities: ['missing'],
    });
    expect(assessProposal({ optionalNamespaces: namespace }, MAINNET).canApprove).toBe(true);
  });

  it('allows supported requirements and rejects a Bitcoin method the worker does not handle', () => {
    const cip34 = { ...ns(CARDANO_MAINNET), methods: ['cardano_signTx'], events: ['cardano_onAccountChange'] };
    expect(assessProposal({ requiredNamespaces: { cip34 } }, MAINNET).canApprove).toBe(true);
    const bitcoin = { chain: 'Bitcoin', network: 'Mainnet' };
    const appKit = { ...ns(BITCOIN_MAINNET), methods: ['sendTransfer', 'signMessage', 'signPsbt', 'getAccountAddresses'] };
    expect(assessProposal({ requiredNamespaces: { bip122: appKit } }, bitcoin).canApprove).toBe(true);
    const unknown = { ...ns(BITCOIN_MAINNET), methods: ['signTransaction'] };
    expect(assessProposal({ requiredNamespaces: { bip122: unknown } }, bitcoin).canApprove).toBe(false);
  });

  it('names the wallet\'s Testnet by the Testnet4 genesis, not Testnet3\'s', () => {
    const wallet = { chain: 'Bitcoin', network: 'Testnet' };
    expect(assessProposal({ optionalNamespaces: { bip122: ns('bip122:00000000da84f2bafbbc53dee25a72ae') } }, wallet).canApprove).toBe(true);
    expect(assessProposal({ optionalNamespaces: { bip122: ns('bip122:000000000933ea01ad0ee984209779ba') } }, wallet).canApprove).toBe(false);
  });

  it('has a message for no chains and no wallet', () => {
    expect(proposalBlockMessage(assessProposal({}, MAINNET))?.key).toBe('walletConnect.block.noChains');
    expect(proposalBlockMessage(assessProposal({ optionalNamespaces: { cip34: ns(CARDANO_MAINNET) } }, null))?.key).toBe('walletConnect.block.noWallet');
  });
});
