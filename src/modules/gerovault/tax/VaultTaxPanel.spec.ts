// History › Tax, mounted: mainnet only; every page read before anything is summed; the summary,
// coverage and rows from Nexus's values; the waits ("Try now"), a refusal and an empty year; the
// window sent as the owner chose it; other vaults read together by POST; the CSV dialog writing
// the file from the pages read. Text set in the script renders in English, template text as keys.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { VSelect } from 'vuetify/components';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import type { TaxTransport, TaxTransportRequest, TaxTransportResponse } from './taxClient';
import { clearVaultTaxCache } from './useVaultTax';
import VaultTaxPanel from './VaultTaxPanel.vue';
import { adaLeg, event, hash, hoskyLeg, OTHER_STAKE, page, usdmLeg } from './__fixtures__/taxFixtures';

enableAutoUnmount(afterEach);
beforeEach(() => {
  clearVaultTaxCache();
  globalThis.localStorage?.clear();
});

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
// The vault's stake script hash: 28 bytes, made up.
const STAKE_HASH = '7f'.repeat(28);
const NOW = Date.parse('2026-12-03T12:00:00Z');

const fullYear = [
  page([
    event(1, 'RECEIVE', [adaLeg('in', 25_000_000_000, '13375.00')]),
    event(2, 'REWARD', [adaLeg('in', 10_000_000, '5.30')]),
    event(3, 'REWARD', [adaLeg('in', 12_000_000, '6.10')]),
  ], 'c1'),
  page([
    event(40, 'SEND', [adaLeg('out', 3_200_181_453, '1712.10')]),
    event(70, 'RECEIVE', [hoskyLeg()]),
    event(160, 'SEND', [adaLeg('out', 1_250_172_211, '668.84'), usdmLeg()], { flags: ['MULTI_TOKEN_TX'] }),
    event(200, 'UNCLASSIFIED', [adaLeg('out', 80_000_000, '25.60')], { flags: ['UNCLASSIFIED'] }),
  ]),
];

function transportOf(answers: TaxTransportResponse[]) {
  const requests: TaxTransportRequest[] = [];
  const transport: TaxTransport = vi.fn(async (request: TaxTransportRequest) => {
    requests.push(request);
    const next = answers.shift();
    if (!next) throw new Error('no answer');
    return next;
  });
  return { transport, requests };
}
const ok = (data: unknown): TaxTransportResponse => ({ status: 200, headers: {}, data });

function mountPanel(options: { network?: string; answers?: TaxTransportResponse[]; others?: { vaultId: string; name: string; stakeAddress: string }[] } = {}) {
  const { transport, requests } = transportOf(options.answers ?? fullYear.map(ok));
  const save = vi.fn();
  const wrapper = mount(VaultTaxPanel, {
    props: {
      record: { vaultId: 'ab'.repeat(32), network: (options.network ?? 'mainnet') as 'mainnet', name: 'Ops treasury', stakeScriptHash: STAKE_HASH },
      others: options.others ?? [],
      proposals: new Map([[hash(40), { proposalId: 'p1', memo: 'Studio Nine retainer', signed: [] }]]),
      transport,
      now: () => NOW,
      save,
    },
    global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } },
    attachTo: document.body,
  });
  return { wrapper, requests, transport, save };
}

describe('VaultTaxPanel', () => {
  it('asks nothing for a vault off mainnet, and leads back to the ledger', async () => {
    const { wrapper, transport } = mountPanel({ network: 'preprod' });
    await flushPromises();
    expect(wrapper.find('[data-test="vault-tax-mainnet-only"]').exists()).toBe(true);
    expect(transport).not.toHaveBeenCalled();
    await wrapper.get('[data-test="vault-tax-open-ledger"]').trigger('click');
    expect(wrapper.emitted('view')).toEqual([['ledger']]);
  });

  it('reads every page with the cursor, then shows what Nexus valued', async () => {
    const { wrapper, requests } = mountPanel();
    await flushPromises();
    expect(requests).toHaveLength(2);
    expect(requests[0].method).toBe('GET');
    expect(requests[0].path).toMatch(/^\/api\/tax\/cardano\/stake17[0-9a-z]{52}\/events$/);
    expect(requests[1].params?.['cursor']).toBe('c1');
    // The last finished tax year, in the guessed or default country: never the running one.
    expect(requests[0].params?.['format']).toBe('json');

    expect(wrapper.get('[data-test="vault-tax-tile-events"]').text()).toContain('7');
    expect(wrapper.get('[data-test="vault-tax-tile-received"]').text()).toContain('13,375.00');
    expect(wrapper.get('[data-test="vault-tax-tile-received"]').text()).toContain('Priced: 1 of 2');
    expect(wrapper.get('[data-test="vault-tax-tile-sent"]').text()).toContain('2,752.43');
    expect(wrapper.get('[data-test="vault-tax-tile-rewards"]').text()).toContain('+22.00 ADA');
    expect(wrapper.get('[data-test="vault-tax-cov-noPrice"]').text()).toContain('HOSKY');
    expect(wrapper.get('[data-test="vault-tax-cov-stale"]').text()).toContain('USDM');
    expect(wrapper.find('[data-test="vault-tax-cov-fees"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="vault-tax-not-done"]').text()).toContain('gerovault.tax.notDone.body');
    expect(wrapper.find('[data-test="vault-tax-type-withdrawal"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="vault-tax-download"]').attributes('disabled')).toBeUndefined();
  });

  it('lists rows newest first, rewards of a month as one, memos as titles, and what needs a look', async () => {
    const { wrapper } = mountPanel();
    await flushPromises();
    const rows = wrapper.findAll('[data-test="vault-tax-row"]');
    expect(rows).toHaveLength(6);
    expect(rows[0].text()).toContain('gerovault.tax.group.unclassified');
    expect(wrapper.findAll('[data-test="vault-tax-row-reward"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="vault-tax-row-reward"]').text()).toContain('Staking rewards, epochs 552–553');
    expect(wrapper.text()).toContain('Studio Nine retainer');
    expect(rows.find(r => r.text().includes('HOSKY'))?.get('[data-test="vault-tax-row-value"]').text()).toBe('no value');

    await wrapper.get('[data-test="vault-tax-filter-attention"]').trigger('click');
    expect(wrapper.findAll('[data-test="vault-tax-row"]')).toHaveLength(3);
    await wrapper.get('[data-test="vault-tax-filter-deposits"]').trigger('click');
    expect(wrapper.find('[data-test="vault-tax-none"]').exists()).toBe(true);
  });

  it('opens a row into its legs, its ids and what Nexus marked', async () => {
    const { wrapper } = mountPanel();
    await flushPromises();
    const multi = wrapper.findAll('[data-test="vault-tax-row"]').find(r => r.text().includes('USDM'));
    await multi?.get('button').trigger('click');
    const detail = wrapper.get('[data-test="vault-tax-detail"]');
    expect(detail.findAll('[data-test="vault-tax-leg"]')).toHaveLength(2);
    expect(detail.text()).toContain('ADA price');
    expect(detail.text()).toContain('old price');
    expect(detail.text()).toContain('Several assets moved in one direction');
    expect(detail.text()).toContain(`${hash(160)}:stake17`);
  });

  it('waits when prices are not ready, and asks again at once on Try now', async () => {
    const { wrapper, requests } = mountPanel({ answers: [{ status: 202, headers: { 'retry-after': '30' }, data: { status: 'PENDING' } }, ok(page([]))] });
    await flushPromises();
    expect(wrapper.find('[data-test="vault-tax-waiting-pending"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="vault-tax-countdown"]').text()).toContain('0:30');
    await wrapper.get('[data-test="vault-tax-try-now"]').trigger('click');
    await flushPromises();
    expect(requests).toHaveLength(2);
    expect(wrapper.find('[data-test="vault-tax-empty"]').exists()).toBe(true);
  });

  it('says so when the service is unavailable, with no retry, and keeps a failed read to try again', async () => {
    const unavailable = mountPanel({ answers: [{ status: 402, headers: {}, data: { addon: 'taxData' } }] });
    await flushPromises();
    expect(unavailable.wrapper.find('[data-test="vault-tax-stopped-unavailable"]').exists()).toBe(true);
    expect(unavailable.wrapper.find('[data-test="vault-tax-try-again"]').exists()).toBe(false);
    unavailable.wrapper.unmount();

    clearVaultTaxCache();
    const failed = mountPanel({ answers: [ok(fullYear[0]), { status: 500, headers: {}, data: {} }, ok(fullYear[1])] });
    await flushPromises();
    expect(failed.wrapper.find('[data-test="vault-tax-stopped-failed"]').exists()).toBe(true);
    expect(failed.wrapper.get('[data-test="vault-tax-download"]').attributes('disabled')).toBeDefined();
    await failed.wrapper.get('[data-test="vault-tax-try-again"]').trigger('click');
    await flushPromises();
    expect(failed.requests.map(r => r.params?.['cursor'])).toEqual([undefined, 'c1', 'c1']);
    expect(failed.wrapper.find('[data-test="vault-tax-tiles"]').exists()).toBe(true);
  });

  it('asks for the window the owner chooses', async () => {
    const { wrapper, requests } = mountPanel({ answers: [...fullYear.map(ok), ok(page([]))] });
    await flushPromises();
    const selects = wrapper.findAllComponents(VSelect);
    selects[0].vm.$emit('update:modelValue', 'GB');
    await flushPromises();
    selects[1].vm.$emit('update:modelValue', 2024);
    await flushPromises();
    const last = requests.at(-1);
    expect(last?.params).toMatchObject({ country: 'GB', taxYear: '2024' });
    expect(last?.params?.['currency']).toBeUndefined();
  });

  it('reads other vaults together by POST, naming each row’s vault', async () => {
    const answers = [...fullYear.map(ok), ok(page([event(9, 'RECEIVE', [adaLeg('in', 1_000_000, '0.5')], { wallet: OTHER_STAKE })]))];
    const { wrapper, requests } = mountPanel({ answers, others: [{ vaultId: 'cd'.repeat(32), name: 'Petty cash', stakeAddress: OTHER_STAKE }] });
    await flushPromises();
    const together = wrapper.findAllComponents(VSelect)[3];
    expect(together.attributes('data-test')).toBe('vault-tax-together');
    together.vm.$emit('update:modelValue', ['cd'.repeat(32)]);
    await flushPromises();
    const post = requests.at(-1);
    expect(post?.method).toBe('POST');
    expect((post?.body as { stakeAddresses: string[] }).stakeAddresses).toEqual([expect.stringMatching(/^stake17/), OTHER_STAKE]);
    expect(wrapper.get('[data-test="vault-tax-row"]').text()).toContain('Petty cash');
  });

  it('writes the CSV from the pages read, in the chosen format', async () => {
    const { wrapper, save } = mountPanel();
    await flushPromises();
    await wrapper.get('[data-test="vault-tax-download"]').trigger('click');
    await flushPromises();
    const dialog = document.body.querySelector('[data-test="tax-export"]');
    expect(dialog?.textContent).toContain('gerovault.tax.export.rowsValue {"legs":8,"events":7}');
    (document.body.querySelector('[data-test="tax-export-download"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(save).toHaveBeenCalledTimes(1);
    const [bytes, name] = save.mock.calls[0] as [Uint8Array, string];
    const text = new TextDecoder().decode(bytes);
    expect(text.split('\r\n')[0]).toBe('id,wallet,txHash,blockTime,type,role,direction,unit,ticker,decimals,quantityRaw,quantity,valueAda,valueFiat,currency,priceQuality,priceTime,tradeKind,venues,earnedEpoch,spendableEpoch,rewardType,poolId,fromWallet,toWallet');
    expect(text).not.toContain('Studio Nine');
    expect(name).toMatch(/^gerovault-abababab-tax-.*\.csv$/);

    await wrapper.get('[data-test="vault-tax-download"]').trigger('click');
    await flushPromises();
    (document.body.querySelector('[data-test="tax-export-format-koinly"]') as HTMLButtonElement).click();
    await flushPromises();
    (document.body.querySelector('[data-test="tax-export-download"]') as HTMLButtonElement).click();
    await flushPromises();
    const [koinly, koinlyName] = save.mock.calls[1] as [Uint8Array, string];
    expect(new TextDecoder().decode(koinly).split('\r\n')[0]).toBe('Date,Sent Amount,Sent Currency,Received Amount,Received Currency,Fee Amount,Fee Currency,Net Worth Amount,Net Worth Currency,Label,Description,TxHash');
    expect(koinlyName).toMatch(/-koinly\.csv$/);
  });
});
