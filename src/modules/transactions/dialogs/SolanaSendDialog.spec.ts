// Gero's own SOL send dialog: it checks what the worker will check, sends only the
// recipient, amount and fee level, and shows the worker's code as text, never raw errors.
import * as Vue from 'vue';
import { createTestVuetify } from '@test/helpers/vuetify';
import { deferred } from '@test/helpers/dialogControls';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.hoisted(() => vi.fn());
const prf = vi.hoisted(() => vi.fn());
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: send } }));
vi.mock('@/shared/utils/passkeyPrf', () => ({ evaluateWalletPrf: prf }));
vi.mock('@/stores/walletStore', () => ({
  walletStore: Vue.reactive({ loggedWallet: null as unknown, solana: { lamports: '2000000000' as string | null } }),
}));
vi.mock('@/utils/networks', () => ({ default: { resolveCurrencyTicker: () => 'SOL' } }));
vi.mock('@/utils/assets', () => ({ default: { sendSvg: '' } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({ default: { template: '<div><slot /></div>' } }));
vi.mock('@/shared/components/GButton/GButton.vue', () => ({
  default: {
    props: ['disabled', 'loading'],
    emits: ['click'],
    template: `<button type="button" :disabled="disabled" @click="$emit('click')"><slot /></button>`,
  },
}));

import SolanaSendDialog from './SolanaSendDialog.vue';
import { walletStore } from '@/stores/walletStore';
import { Blockchain, Network } from '@/models/types';
import { MessageTypes } from '@/models/MessageTypes';

const FROM = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
const TO = 'BLeUXTx9thHGT7VJUtF9vHEmfMDgW1nnKZ9UVer2CoLX';
const SIGNATURE = '5'.repeat(88);
const QUOTE = { fees: { standard: '5001', fast: '5012' }, prices: { standard: '1000', fast: '20000' }, live: true };

function answer(sendResult: unknown) {
  send.mockImplementation(async ({ method }: { method: string }) =>
    (method === MessageTypes.SOLANA_SEND_QUOTE ? { data: { success: true, result: QUOTE } } : sendResult));
}

function render() {
  return mount(SolanaSendDialog as unknown as Parameters<typeof mount>[0], {
    props: { modelValue: true },
    global: { plugins: [createTestVuetify()], mocks: { $t: (key: string) => key } },
  });
}

/** A software wallet's final send: the slide control (role slider), confirmed with Enter. */
const slide = (wrapper: ReturnType<typeof render>) => wrapper.find('[role="slider"][data-test="sol-send"]');
async function slideToSend(wrapper: ReturnType<typeof render>) {
  await slide(wrapper).trigger('keydown', { key: 'Enter' });
}

async function fillAndSend(wrapper: ReturnType<typeof render>, amount: string) {
  await wrapper.find('[data-test="sol-recipient"]').setValue(TO);
  await wrapper.find('[data-test="sol-amount"]').setValue(amount);
  await wrapper.find('[data-test="sol-continue"]').trigger('click');
  await wrapper.find('[data-test="sol-password"]').setValue('pw');
  await slideToSend(wrapper);
  await flushPromises();
}

enableAutoUnmount(afterEach);

describe('SolanaSendDialog', () => {
  beforeEach(() => {
    walletStore.loggedWallet = { id: 1, chain: Blockchain.SOLANA, network: Network.DEVNET, publicKey: FROM, encryptionMethod: 'password' } as never;
    (walletStore as unknown as { solana: unknown }).solana = { lamports: '2000000000' };
    send.mockReset();
    answer({ data: { success: true, result: { signature: SIGNATURE } } });
  });

  it('holds Continue on an own address or an amount the balance cannot cover', async () => {
    const wrapper = render();
    await flushPromises();
    await wrapper.find('[data-test="sol-recipient"]').setValue(FROM);
    await wrapper.find('[data-test="sol-amount"]').setValue('1');
    expect(wrapper.text()).toContain('solana.sameAddress');
    expect(wrapper.find('[data-test="sol-continue"]').attributes('disabled')).toBeDefined();

    await wrapper.find('[data-test="sol-recipient"]').setValue(TO);
    await wrapper.find('[data-test="sol-amount"]').setValue('2');
    expect(wrapper.find('[data-test="sol-amount-error"]').text()).toBe('send.insufficientBalance');
    expect(wrapper.find('[data-test="sol-continue"]').attributes('disabled')).toBeDefined();
  });

  it('sends recipient, lamports and the fee level only, then links the signature', async () => {
    const wrapper = render();
    await flushPromises();
    await fillAndSend(wrapper, '0,5');

    expect(send).toHaveBeenLastCalledWith({
      method: MessageTypes.SEND_SOLANA,
      data: { recipientAddress: TO, lamports: '500000000', feeLevel: 'standard', password: 'pw' },
    });
    expect(wrapper.find('[data-test="sol-sent"]').exists()).toBe(true);
    expect(wrapper.find('a').attributes('href')).toBe(`https://solscan.io/tx/${SIGNATURE}?cluster=devnet`);
  });

  it('shows a refusal as its own text and clears the password', async () => {
    answer({ data: { success: false, error: 'RECIPIENT_BELOW_RENT' } });
    const wrapper = render();
    await flushPromises();
    await fillAndSend(wrapper, '0.0001');

    expect(wrapper.find('[data-test="sol-send-error"]').text()).toBe('solana.recipientBelowRent');
    expect((wrapper.find('[data-test="sol-password"]').element as HTMLInputElement).value).toBe('');
  });

  it('never reads an unreported balance as enough', async () => {
    (walletStore as unknown as { solana: unknown }).solana = { lamports: null };
    const wrapper = render();
    await flushPromises();
    await wrapper.find('[data-test="sol-recipient"]').setValue(TO);
    await wrapper.find('[data-test="sol-amount"]').setValue('0.1');
    expect(wrapper.find('[data-test="sol-amount-error"]').text()).toBe('solana.balanceUnknown');
  });
});

// The final send of a password or PassKey wallet is a slide to confirm; Enter on it is the
// keyboard equivalent. It runs confirmSend(), the handler the button ran, and never twice.
describe('SolanaSendDialog: slide to send', () => {
  const SENT = { data: { success: true, result: { signature: SIGNATURE } } };
  const REFUSED = { data: { success: false, error: 'RECIPIENT_BELOW_RENT' } };
  /** The SOL sends that reached the worker (quotes and other calls left out). */
  const sends = () => send.mock.calls.filter(([request]) => request.method === MessageTypes.SEND_SOLANA);
  /** Answers each send in turn with the next of `replies`; quotes as usual. */
  function reply(...replies: unknown[]) {
    send.mockImplementation(async ({ method }: { method: string }) =>
      (method === MessageTypes.SOLANA_SEND_QUOTE ? { data: { success: true, result: QUOTE } } : replies.shift()));
  }
  async function review(wrapper: ReturnType<typeof render>) {
    await flushPromises();
    await wrapper.find('[data-test="sol-recipient"]').setValue(TO);
    await wrapper.find('[data-test="sol-amount"]').setValue('0.5');
    await wrapper.find('[data-test="sol-continue"]').trigger('click');
    await flushPromises();
  }

  beforeEach(() => {
    walletStore.loggedWallet = { id: 1, chain: Blockchain.SOLANA, network: Network.DEVNET, publicKey: FROM, encryptionMethod: 'password' } as never;
    (walletStore as unknown as { solana: unknown }).solana = { lamports: '2000000000' };
    send.mockReset();
    prf.mockReset();
  });

  it('is held until the password is typed, below the whole review; a click never sends', async () => {
    reply(SENT);
    const wrapper = render();
    await review(wrapper);
    expect(slide(wrapper).attributes('aria-label')).toBe('slideConfirm.send');
    expect(slide(wrapper).attributes('aria-disabled')).toBe('true');
    await slideToSend(wrapper);
    await flushPromises();
    expect(sends()).toHaveLength(0);

    // The amount, the recipient and the fee stay above the control.
    const reviewCard = wrapper.get('.sol-review');
    expect(reviewCard.text()).toContain('0.5');
    expect(reviewCard.text()).toContain(TO);
    expect(reviewCard.text()).toContain('send.fee');
    expect(reviewCard.element.compareDocumentPosition(slide(wrapper).element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await wrapper.find('[data-test="sol-password"]').setValue('pw');
    expect(slide(wrapper).attributes('aria-disabled')).toBeUndefined();
    await slide(wrapper).trigger('click');
    await flushPromises();
    expect(sends()).toHaveLength(0);
  });

  it('pending while the send is out, then the sent view: never a second send', async () => {
    const out = deferred<typeof SENT>();
    reply(out.promise);
    const wrapper = render();
    await review(wrapper);
    await wrapper.find('[data-test="sol-password"]').setValue('pw');
    await slideToSend(wrapper);
    expect(sends()).toHaveLength(1);
    expect(sends()[0][0].data).toEqual({ recipientAddress: TO, lamports: '500000000', feeLevel: 'standard', password: 'pw' });
    expect(slide(wrapper).attributes('aria-busy')).toBe('true');
    expect(slide(wrapper).attributes('aria-label')).toBe('slideConfirm.sending');
    await slideToSend(wrapper);
    expect(sends()).toHaveLength(1);

    out.resolve(SENT);
    await flushPromises();
    expect(wrapper.find('[data-test="sol-sent"]').exists()).toBe(true);
    expect(wrapper.find('[role="slider"]').exists()).toBe(false);
    expect(sends()).toHaveLength(1);
  });

  it('after a refusal it offers to slide again, which sends again once the password is typed', async () => {
    reply(REFUSED, SENT);
    const wrapper = render();
    await review(wrapper);
    await wrapper.find('[data-test="sol-password"]').setValue('pw');
    await slideToSend(wrapper);
    await flushPromises();
    expect(wrapper.find('[data-test="sol-send-error"]').text()).toBe('solana.recipientBelowRent');
    expect(slide(wrapper).attributes('aria-label')).toBe('slideConfirm.tryAgain');
    // The password is cleared after every send, so it is asked for again.
    expect(slide(wrapper).attributes('aria-disabled')).toBe('true');

    await wrapper.find('[data-test="sol-password"]').setValue('pw');
    await slideToSend(wrapper);
    await flushPromises();
    expect(sends()).toHaveLength(2);
    expect(wrapper.find('[data-test="sol-sent"]').exists()).toBe(true);
  });

  it('a PassKey wallet slides after its PassKey tap, which alone sends nothing', async () => {
    walletStore.loggedWallet = {
      id: 1, chain: Blockchain.SOLANA, network: Network.DEVNET, publicKey: FROM, encryptionMethod: 'prf', webAuthnCredentialId: 'credential',
    } as never;
    const passkey = deferred<ArrayBuffer>();
    prf.mockReturnValue(passkey.promise);
    reply(SENT);
    const wrapper = render();
    await review(wrapper);
    expect(slide(wrapper).attributes('aria-disabled')).toBe('true');
    await wrapper.findAll('button').find((b) => b.text().includes('security.authenticateWithPassKey'))!.trigger('click');
    await flushPromises();
    expect(prf).toHaveBeenCalledTimes(1);
    // The PassKey ceremony is not the send: the control is held, not "Sending…".
    expect(slide(wrapper).attributes('aria-disabled')).toBe('true');
    expect(slide(wrapper).attributes('aria-busy')).toBeUndefined();
    passkey.resolve(new Uint8Array([7, 8, 9]).buffer);
    await flushPromises();
    expect(sends()).toHaveLength(0);
    expect(slide(wrapper).attributes('aria-label')).toBe('slideConfirm.send');
    expect(slide(wrapper).attributes('aria-disabled')).toBeUndefined();

    await slideToSend(wrapper);
    await flushPromises();
    expect(sends()).toHaveLength(1);
    expect(sends()[0][0].data).toEqual({ recipientAddress: TO, lamports: '500000000', feeLevel: 'standard', privateKeyBytes: [7, 8, 9] });
  });

  it('a hardware wallet keeps its Send button: the device confirms', async () => {
    walletStore.loggedWallet = { id: 1, chain: Blockchain.SOLANA, network: Network.DEVNET, publicKey: FROM, type: 'Ledger' } as never;
    reply({ data: { success: false, error: 'LOOKUP_FAILED' } });
    const wrapper = render();
    await review(wrapper);
    expect(wrapper.find('[data-test="sol-hardware"]').exists()).toBe(true);
    expect(wrapper.find('[role="slider"]').exists()).toBe(false);
    const button = wrapper.get('button[data-test="sol-send"]');
    expect(button.attributes('disabled')).toBeUndefined();
    await button.trigger('click');
    await flushPromises();
    // The same handler: the worker is asked to prepare the message the device would sign.
    expect(send).toHaveBeenCalledWith({
      method: MessageTypes.PREPARE_SOLANA_SEND,
      data: { recipientAddress: TO, lamports: '500000000', feeLevel: 'standard' },
    });
  });
});

describe('SolanaSendDialog: a token', () => {
  const MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const TOKEN_QUOTE = { mint: MINT, decimals: 6, amount: '1250000', received: '1240000', createsAccount: true, rentLamports: '2039280', feeLamports: '7000' };

  beforeEach(() => {
    walletStore.loggedWallet = { id: 1, chain: Blockchain.SOLANA, network: Network.DEVNET, publicKey: FROM, encryptionMethod: 'password' } as never;
    (walletStore as unknown as { solana: unknown }).solana = {
      lamports: '2000000000', tokens: [{ mint: MINT, amount: '5000000', decimals: 6, tokenAccount: TO }],
    };
    send.mockReset();
    send.mockImplementation(async ({ method }: { method: string }) => {
      if (method === MessageTypes.SOLANA_SEND_QUOTE) return { data: { success: true, result: QUOTE } };
      if (method === MessageTypes.SOLANA_TOKEN_SEND_QUOTE) return { data: { success: true, result: TOKEN_QUOTE } };
      return { data: { success: true, result: { signature: SIGNATURE } } };
    });
  });

  async function chooseToken(wrapper: ReturnType<typeof render>) {
    wrapper.findComponent({ name: 'VSelect' }).vm.$emit('update:modelValue', MINT);
    await flushPromises();
  }

  it('checks the token balance in the token’s own decimals', async () => {
    const wrapper = render();
    await flushPromises();
    await chooseToken(wrapper);
    await wrapper.find('[data-test="sol-recipient"]').setValue(TO);
    await wrapper.find('[data-test="sol-amount"]').setValue('5.000001');
    expect(wrapper.find('[data-test="sol-amount-error"]').text()).toBe('send.insufficientBalance');
    await wrapper.find('[data-test="sol-amount"]').setValue('1.25');
    expect(wrapper.find('[data-test="sol-amount-error"]').exists()).toBe(false);
  });

  it('reviews the worker’s plan, then sends the mint, recipient and raw amount only', async () => {
    const wrapper = render();
    await flushPromises();
    await chooseToken(wrapper);
    await wrapper.find('[data-test="sol-recipient"]').setValue(TO);
    await wrapper.find('[data-test="sol-amount"]').setValue('1.25');
    await wrapper.find('[data-test="sol-continue"]').trigger('click');
    await flushPromises();
    const request = { mint: MINT, recipientAddress: TO, amount: '1250000', feeLevel: 'standard' };
    expect(send).toHaveBeenCalledWith({ method: MessageTypes.SOLANA_TOKEN_SEND_QUOTE, data: request });
    expect(wrapper.find('[data-test="sol-review-mint"]').text()).toBe(MINT);
    const summary = wrapper.find('[data-test="sol-token-summary"]').text();
    expect(summary).toContain('solana.token.recipientGets');
    expect(summary).toContain('1.24');
    expect(summary).toContain('0.00203928');
    expect(summary).toContain('0.00204628'); // fee + deposit
    expect(wrapper.find('[data-test="sol-new-account-hint"]').exists()).toBe(true);

    await wrapper.find('[data-test="sol-password"]').setValue('pw');
    await slideToSend(wrapper);
    await flushPromises();
    // The reviewed cost and amount received go along as limits the worker holds the send to.
    expect(send).toHaveBeenLastCalledWith({
      method: MessageTypes.SEND_SOLANA_TOKEN,
      data: { ...request, maxSolCost: '2046280', minReceived: '1240000', password: 'pw' },
    });
    expect(wrapper.find('[data-test="sol-sent"]').exists()).toBe(true);
  });

  it('stays on the details with the worker’s refusal as text', async () => {
    send.mockImplementation(async ({ method }: { method: string }) => (method === MessageTypes.SOLANA_SEND_QUOTE
      ? { data: { success: true, result: QUOTE } }
      : { data: { success: false, error: 'RECIPIENT_NOT_WALLET' } }));
    const wrapper = render();
    await flushPromises();
    await chooseToken(wrapper);
    await wrapper.find('[data-test="sol-recipient"]').setValue(TO);
    await wrapper.find('[data-test="sol-amount"]').setValue('1');
    await wrapper.find('[data-test="sol-continue"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="sol-quote-error"]').text()).toBe('solana.token.recipientNotWallet');
    expect(wrapper.find('[data-test="sol-password"]').exists()).toBe(false);
  });
});

describe('SolanaSendDialog: a compressed NFT', () => {
  const ASSET = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  const QUOTE_ASSET = { mint: ASSET, decimals: 0, amount: '1', received: '1', createsAccount: false, rentLamports: '0', feeLamports: '5000', programmable: false, refundLamports: '0' };

  beforeEach(() => {
    walletStore.loggedWallet = { id: 1, chain: Blockchain.SOLANA, network: Network.DEVNET, publicKey: FROM, encryptionMethod: 'password' } as never;
    const store = walletStore as unknown as { solana: unknown; solanaNfts: unknown; solanaAssets: unknown };
    store.solana = { lamports: '2000000000', tokens: [] };
    store.solanaNfts = {};
    store.solanaAssets = [{ mint: ASSET, kind: 'compressed', name: 'Leaf #3', standard: null, attributes: [] }];
    send.mockReset();
    send.mockImplementation(async ({ method }: { method: string }) => {
      if (method === MessageTypes.SOLANA_SEND_QUOTE) return { data: { success: true, result: QUOTE } };
      if (method === MessageTypes.SOLANA_TOKEN_SEND_QUOTE) return { data: { success: true, result: QUOTE_ASSET } };
      return { data: { success: true, result: { signature: SIGNATURE } } };
    });
  });

  it('sends the asset, one unit, though it is no token account', async () => {
    const wrapper = mount(SolanaSendDialog as unknown as Parameters<typeof mount>[0], {
      props: { modelValue: true, nftMint: ASSET },
      global: { plugins: [createTestVuetify()], mocks: { $t: (key: string) => key } },
    });
    await flushPromises();
    expect(wrapper.find('[data-test="sol-nft"]').text()).toContain('Leaf #3');
    await wrapper.find('[data-test="sol-recipient"]').setValue(TO);
    await wrapper.find('[data-test="sol-continue"]').trigger('click');
    await flushPromises();
    const request = { mint: ASSET, recipientAddress: TO, amount: '1', feeLevel: 'standard' };
    expect(send).toHaveBeenCalledWith({ method: MessageTypes.SOLANA_TOKEN_SEND_QUOTE, data: request });
    await wrapper.find('[data-test="sol-password"]').setValue('pw');
    await slideToSend(wrapper);
    await flushPromises();
    expect(send).toHaveBeenLastCalledWith({
      method: MessageTypes.SEND_SOLANA_TOKEN,
      data: { ...request, maxSolCost: '5000', minReceived: '1', password: 'pw' },
    });
  });
});

describe('SolanaSendDialog: an NFT', () => {
  const NFT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
  const TOKEN = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const NFT_QUOTE = {
    mint: NFT, decimals: 0, amount: '1', received: '1', createsAccount: false, rentLamports: '0', feeLamports: '5000',
    programmable: true, refundLamports: '1447680',
  };

  beforeEach(() => {
    walletStore.loggedWallet = { id: 1, chain: Blockchain.SOLANA, network: Network.DEVNET, publicKey: FROM, encryptionMethod: 'password' } as never;
    const store = walletStore as unknown as { solana: unknown; solanaNfts: unknown };
    store.solana = {
      lamports: '2000000000',
      tokens: [{ mint: NFT, amount: '1', decimals: 0, tokenAccount: TO }, { mint: TOKEN, amount: '5000000', decimals: 6, tokenAccount: TO }],
    };
    store.solanaNfts = { [NFT]: { mint: NFT, name: 'Mad Lad #7', standard: 'nonFungible', attributes: [] } };
    send.mockReset();
    send.mockImplementation(async ({ method }: { method: string }) => {
      if (method === MessageTypes.SOLANA_SEND_QUOTE) return { data: { success: true, result: QUOTE } };
      if (method === MessageTypes.SOLANA_TOKEN_SEND_QUOTE) return { data: { success: true, result: NFT_QUOTE } };
      return { data: { success: true, result: { signature: SIGNATURE } } };
    });
  });

  it('sends that NFT, one unit, with no asset or amount to choose', async () => {
    const wrapper = mount(SolanaSendDialog as unknown as Parameters<typeof mount>[0], {
      props: { modelValue: true, nftMint: NFT },
      global: { plugins: [createTestVuetify()], mocks: { $t: (key: string) => key } },
    });
    await flushPromises();
    expect(wrapper.find('[data-test="sol-nft"]').text()).toContain('Mad Lad #7');
    expect(wrapper.find('[data-test="sol-asset"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="sol-amount"]').exists()).toBe(false);

    await wrapper.find('[data-test="sol-recipient"]').setValue(TO);
    await wrapper.find('[data-test="sol-continue"]').trigger('click');
    await flushPromises();
    const request = { mint: NFT, recipientAddress: TO, amount: '1', feeLevel: 'standard' };
    expect(send).toHaveBeenCalledWith({ method: MessageTypes.SOLANA_TOKEN_SEND_QUOTE, data: request });
    // A programmable NFT's closed token record returns its rent.
    expect(wrapper.find('[data-test="sol-refund"]').text()).toContain('0.00144768');
    await wrapper.find('[data-test="sol-password"]').setValue('pw');
    await slideToSend(wrapper);
    await flushPromises();
    expect(send).toHaveBeenLastCalledWith({
      method: MessageTypes.SEND_SOLANA_TOKEN,
      data: { ...request, maxSolCost: '5000', minReceived: '1', password: 'pw' },
    });
  });

  it('says the NFT is gone, and sends nothing, when it is no longer held', async () => {
    (walletStore as unknown as { solana: unknown }).solana = { lamports: '2000000000', tokens: [{ mint: TOKEN, amount: '5000000', decimals: 6 }] };
    const wrapper = mount(SolanaSendDialog as unknown as Parameters<typeof mount>[0], {
      props: { modelValue: true, nftMint: NFT },
      global: { plugins: [createTestVuetify()], mocks: { $t: (key: string) => key } },
    });
    await flushPromises();
    expect(wrapper.find('[data-test="sol-nft-gone"]').text()).toBe('solana.nft.gone');
    expect(wrapper.find('[data-test="sol-asset"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="sol-amount"]').exists()).toBe(false);
    await wrapper.find('[data-test="sol-recipient"]').setValue(TO);
    expect(wrapper.find('[data-test="sol-continue"]').attributes('disabled')).toBeDefined();
  });

  it('keeps NFTs out of the token picker', async () => {
    const wrapper = render();
    await flushPromises();
    const items = wrapper.findComponent({ name: 'VSelect' }).props('items') as Array<{ value: string }>;
    expect(items.map((i) => i.value)).toEqual(['SOL', TOKEN]);
  });
});
