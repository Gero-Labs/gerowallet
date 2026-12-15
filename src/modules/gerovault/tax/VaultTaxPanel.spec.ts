// History › Tax, mounted: mainnet only; every page read before anything is summed; the summary,
// coverage and rows from Nexus's values; the waits ("Try now"), a refusal and an empty year; the
// window sent as the owner chose it; other vaults read together by POST; the CSV dialog writing
// the file from the pages read. Text set in the script renders in English, template text as keys.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { VSelect } from 'vuetify/components';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import type { TaxTransport, TaxTransportRequest, TaxTransportResponse } from '@/modules/tax/taxClient';
import { clearTaxCache } from '@/modules/tax/useTax';
import { GEROVAULT_PROPOSAL_CLIENT, type NoteView } from '@/modules/gerovault/proposals/proposalClient';
import VaultTaxPanel from './VaultTaxPanel.vue';
import { vaultStakeAddress } from './taxVaults';
import { adaLeg, event, hash, hoskyLeg, OTHER_STAKE, ownedBy, page, usdmLeg } from '@/modules/tax/__fixtures__/taxFixtures';
import nexusPage from '@/modules/tax/__fixtures__/nexusTaxPage.json';

enableAutoUnmount(afterEach);
beforeEach(() => {
  clearTaxCache();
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
// The vault this panel reads: the fixtures' own events are answered as its.
const OWN = vaultStakeAddress({ network: 'mainnet', stakeScriptHash: STAKE_HASH } as Parameters<typeof vaultStakeAddress>[0])!;
const ok = (data: unknown): TaxTransportResponse => ({ status: 200, headers: {}, data: ownedBy(data, OWN) });

function mountPanel(options: { network?: string; answers?: TaxTransportResponse[]; others?: { vaultId: string; name: string; stakeAddress: string }[]; transport?: TaxTransport; debounceMs?: number; now?: () => number } = {}) {
  const made = transportOf(options.answers ?? fullYear.map(ok));
  const transport = options.transport ?? made.transport;
  const requests = made.requests;
  const save = vi.fn();
  const addNote = vi.fn();
  const wrapper = mount(VaultTaxPanel, {
    props: {
      record: { vaultId: 'ab'.repeat(32), network: (options.network ?? 'mainnet') as 'mainnet', name: 'Ops treasury', stakeScriptHash: STAKE_HASH },
      others: options.others ?? [],
      proposals: new Map([[hash(40), { proposalId: 'p1', memo: 'Studio Nine retainer', signed: [] }]]),
      transport,
      now: options.now ?? (() => NOW),
      save,
      debounceMs: options.debounceMs ?? 0,
    },
    global: {
      plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) },
      provide: { [GEROVAULT_PROPOSAL_CLIENT as symbol]: { addNote } },
    },
    attachTo: document.body,
  });
  return { wrapper, requests, transport, save, addNote };
}

const depositNote: NoteView = {
  txId: hash(1), noteId: 'n1', credential: 'owner1', deviceId: 'device1', at: NOW, mine: false, proof: 'signed',
  text: 'March funding #grant', reference: 'INV-42',
};

describe('VaultTaxPanel', () => {
  it('asks nothing for a vault off mainnet, and leads back to the ledger', async () => {
    const { wrapper, transport } = mountPanel({ network: 'preprod' });
    await flushPromises();
    expect(wrapper.find('[data-test="tax-mainnet-only"]').exists()).toBe(true);
    expect(transport).not.toHaveBeenCalled();
    await wrapper.get('[data-test="tax-open-ledger"]').trigger('click');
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

    expect(wrapper.get('[data-test="tax-tile-events"]').text()).toContain('7');
    expect(wrapper.get('[data-test="tax-tile-received"]').text()).toContain('13,375.00');
    expect(wrapper.get('[data-test="tax-tile-received"]').text()).toContain('Priced: 1 of 2');
    // 1712.10 + 668.84 + 371.485 = 2752.425, half to even as the file rounds.
    expect(wrapper.get('[data-test="tax-tile-sent"]').text()).toContain('2,752.42');
    expect(wrapper.get('[data-test="tax-tile-rewards"]').text()).toContain('+22.00 ADA');
    expect(wrapper.get('[data-test="tax-cov-noPrice"]').text()).toContain('HOSKY');
    expect(wrapper.get('[data-test="tax-cov-stale"]').text()).toContain('USDM');
    expect(wrapper.find('[data-test="tax-cov-fees"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="tax-not-done"]').text()).toContain('tax.notDone.body');
    expect(wrapper.find('[data-test="tax-type-withdrawal"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="tax-download"]').attributes('disabled')).toBeUndefined();
  });

  it('lists rows newest first, rewards of a month as one, memos as titles, and what needs a look', async () => {
    const { wrapper } = mountPanel();
    await flushPromises();
    const rows = wrapper.findAll('[data-test="tax-row"]');
    expect(rows).toHaveLength(6);
    expect(rows[0].text()).toContain('tax.group.unclassified');
    expect(wrapper.findAll('[data-test="tax-row-reward"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="tax-row-reward"]').text()).toContain('Staking rewards, epochs 552–553');
    expect(wrapper.text()).toContain('Studio Nine retainer');
    expect(rows.find(r => r.text().includes('HOSKY'))?.get('[data-test="tax-row-value"]').text()).toBe('no value');

    await wrapper.get('[data-test="tax-filter-attention"]').trigger('click');
    expect(wrapper.findAll('[data-test="tax-row"]')).toHaveLength(3);
    await wrapper.get('[data-test="tax-filter-deposits"]').trigger('click');
    expect(wrapper.find('[data-test="tax-none"]').exists()).toBe(true);
  });

  it('opens a row into its legs, its ids and what Nexus marked', async () => {
    const { wrapper } = mountPanel();
    await flushPromises();
    const multi = wrapper.findAll('[data-test="tax-row"]').find(r => r.text().includes('USDM'));
    await multi?.get('button').trigger('click');
    const detail = wrapper.get('[data-test="tax-detail"]');
    expect(detail.findAll('[data-test="tax-leg"]')).toHaveLength(2);
    expect(detail.text()).toContain('ADA price');
    expect(detail.text()).toContain('old price');
    expect(detail.text()).toContain('Several assets moved in one direction');
    expect(detail.text()).toContain(`${hash(160)}:stake17`);
  });

  it('shows and adds metadata on deposits without sending it to Nexus or changing the tax read', async () => {
    const { wrapper, requests, addNote } = mountPanel();
    await flushPromises();
    const amount = wrapper.get('[data-test="tax-tile-received"]').text();
    await wrapper.setProps({ notes: new Map([[hash(1), [depositNote]]]), ownerName: () => 'Dana', walletId: 7 });
    const deposit = wrapper.findAll('[data-test="tax-row-received"]').find(r => r.text().includes('#grant'))!;
    expect(deposit.text()).toContain('INV-42');
    await deposit.trigger('click');
    const detail = wrapper.get('[data-test="tax-metadata"]');
    expect(detail.text()).toContain('March funding');
    expect(detail.text()).toContain('Dana');
    expect(detail.find('[data-test="vault-history-add-note"]').exists()).toBe(false);
    await wrapper.setProps({ canAddNote: true });
    await detail.get('[data-test="vault-history-add-note"]').trigger('click');
    await detail.get('[data-test="vault-history-note-tags"] input').setValue('Q1');
    await detail.get('[data-test="vault-history-note-form"]').trigger('submit');
    await flushPromises();
    expect(addNote).toHaveBeenCalledWith(7, 'ab'.repeat(32), { txId: hash(1), text: '#Q1' });
    expect(wrapper.emitted('note-added')).toHaveLength(1);
    expect(wrapper.get('[data-test="tax-tile-received"]').text()).toBe(amount);
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests)).not.toMatch(/funding|grant|INV-42|Studio Nine|Dana/);
    await wrapper.get('[data-test="tax-row-reward"]').trigger('click');
    expect(wrapper.find('[data-test="tax-metadata"]').exists()).toBe(false);
  });

  it('waits when prices are not ready, and asks again at once on Try now', async () => {
    const { wrapper, requests } = mountPanel({ answers: [{ status: 202, headers: { 'retry-after': '30' }, data: { status: 'PENDING' } }, ok(page([]))] });
    await flushPromises();
    expect(wrapper.find('[data-test="tax-waiting-pending"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="tax-countdown"]').text()).toContain('0:30');
    await wrapper.get('[data-test="tax-try-now"]').trigger('click');
    await flushPromises();
    expect(requests).toHaveLength(2);
    expect(wrapper.find('[data-test="tax-empty"]').exists()).toBe(true);
  });

  it('explains every wait with text that exists, the chain one in the vault’s own words', async () => {
    const [{ default: us }, { default: de }, { default: es }] = await Promise.all([import('@/plugins/i18n/us'), import('@/plugins/i18n/de'), import('@/plugins/i18n/es')]);
    const waits: [string, TaxTransportResponse][] = [
      ['pending', { status: 202, headers: { 'retry-after': '30' }, data: { status: 'PENDING' } }],
      ['busy', { status: 429, headers: { 'retry-after': '30' }, data: { errorCode: 'TAX_READ_BUSY' } }],
      ['timeout', { status: 429, headers: { 'retry-after': '60' }, data: { errorCode: 'TAX_READ_TIMEOUT' } }],
      ['chainNotReady', { status: 503, headers: { 'retry-after': '60' }, data: { errorCode: 'TAX_CHAIN_NOT_READY' } }],
    ];
    for (const [reason, answer] of waits) {
      clearTaxCache();
      const { wrapper } = mountPanel({ answers: [answer, ok(page([]))] });
      await flushPromises();
      const card = wrapper.get(`[data-test="tax-waiting-${reason}"]`);
      const key = card.get('[data-test="tax-waiting-body"]').text();
      if (reason === 'chainNotReady') expect(key).toBe('tax.vault.state.chainNotReady.body');
      for (const locale of [us, de, es] as Record<string, string>[]) expect(locale[key], `${reason}: ${key}`).toBeTruthy();
      wrapper.unmount();
    }
  });

  it('says so when the service is unavailable, with no retry, and keeps a failed read to try again', async () => {
    const unavailable = mountPanel({ answers: [{ status: 402, headers: {}, data: { addon: 'taxData' } }] });
    await flushPromises();
    expect(unavailable.wrapper.find('[data-test="tax-stopped-unavailable"]').exists()).toBe(true);
    expect(unavailable.wrapper.find('[data-test="tax-try-again"]').exists()).toBe(false);
    unavailable.wrapper.unmount();

    clearTaxCache();
    const failed = mountPanel({ answers: [ok(fullYear[0]), { status: 500, headers: {}, data: {} }, ok(fullYear[1])] });
    await flushPromises();
    expect(failed.wrapper.find('[data-test="tax-stopped-failed"]').exists()).toBe(true);
    expect(failed.wrapper.get('[data-test="tax-download"]').attributes('disabled')).toBeDefined();
    await failed.wrapper.get('[data-test="tax-try-again"]').trigger('click');
    await flushPromises();
    expect(failed.requests.map(r => r.params?.['cursor'])).toEqual([undefined, 'c1', 'c1']);
    expect(failed.wrapper.find('[data-test="tax-tiles"]').exists()).toBe(true);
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
    expect(together.attributes('data-test')).toBe('tax-together');
    together.vm.$emit('update:modelValue', ['cd'.repeat(32)]);
    await flushPromises();
    const post = requests.at(-1);
    expect(post?.method).toBe('POST');
    expect((post?.body as { stakeAddresses: string[] }).stakeAddresses).toEqual([expect.stringMatching(/^stake17/), OTHER_STAKE]);
    expect(wrapper.get('[data-test="tax-row"]').text()).toContain('Petty cash');
  });

  it('writes the CSV from the pages read, in the chosen format', async () => {
    const { wrapper, save } = mountPanel();
    await flushPromises();
    await wrapper.get('[data-test="tax-download"]').trigger('click');
    await flushPromises();
    const dialog = document.body.querySelector('[data-test="tax-export"]');
    expect(dialog?.textContent).toContain('tax.export.rowsValue {"rows":8,"events":7}');
    (document.body.querySelector('[data-test="tax-export-download"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(save).toHaveBeenCalledTimes(1);
    const [bytes, name] = save.mock.calls[0] as [Uint8Array, string];
    const text = new TextDecoder().decode(bytes);
    expect(text.split('\r\n')[0]).toBe('id,wallet,txHash,blockTime,type,role,direction,unit,ticker,decimals,quantityRaw,quantity,valueAda,valueFiat,currency,priceQuality,priceTime,tradeKind,venues,earnedEpoch,spendableEpoch,rewardType,poolId,fromWallet,toWallet');
    expect(text).not.toContain('Studio Nine');
    expect(name).toMatch(/^gerovault-abababab-tax-.*\.csv$/);

    await wrapper.get('[data-test="tax-download"]').trigger('click');
    await flushPromises();
    (document.body.querySelector('[data-test="tax-export-format-koinly"]') as HTMLButtonElement).click();
    await flushPromises();
    (document.body.querySelector('[data-test="tax-export-download"]') as HTMLButtonElement).click();
    await flushPromises();
    const [koinly, koinlyName] = save.mock.calls[1] as [Uint8Array, string];
    expect(new TextDecoder().decode(koinly).split('\r\n')[0]).toBe('Date,Sent Amount,Sent Currency,Received Amount,Received Currency,Fee Amount,Fee Currency,Net Worth Amount,Net Worth Currency,Label,Description,TxHash');
    expect(koinlyName).toMatch(/-koinly\.csv$/);
  });

  it('shows the public deposit message and exports it without disclosing private owner notes', async () => {
    const { wrapper, save } = mountPanel();
    await wrapper.setProps({
      ledger: new Map([[hash(1), { publicMessage: ['Public funding'] }]]),
      notes: new Map([[hash(1), [depositNote]]]),
    });
    await flushPromises();
    await wrapper.findAll('[data-test="tax-row-received"]').find(row => row.text().includes('#grant'))!.trigger('click');
    expect(wrapper.get('[data-test="public-message"]').text()).toContain('Public funding');
    await wrapper.get('[data-test="tax-download"]').trigger('click');
    await flushPromises();
    document.body.querySelector<HTMLButtonElement>('[data-test="tax-export-download"]')!.click();
    await flushPromises();
    const file = new TextDecoder().decode(save.mock.calls[0][0]);
    expect(file.split('\r\n')[0]).toMatch(/,toWallet,public_message$/);
    expect(file).toContain('Public funding');
    expect(file).not.toMatch(/March funding|#grant|Studio Nine|INV-42/);
  });

  it('adds owner metadata only to opted-in tax files, with a fresh choice per download', async () => {
    const { wrapper, save } = mountPanel();
    await wrapper.setProps({
      proposals: new Map([[hash(40), { proposalId: 'p1', memo: 'Rent #office', reference: 'PO-5', signed: [] }]]),
      notes: new Map([[hash(1), [depositNote]]]), ownerName: () => 'Dana',
    });
    await flushPromises();
    for (const format of ['nexus', 'koinly']) {
      await wrapper.get('[data-test="tax-download"]').trigger('click');
      await flushPromises();
      const control = document.body.querySelector<HTMLInputElement>('[data-test="tax-export-metadata"] input')!;
      expect(control.checked).toBe(false);
      control.click();
      document.body.querySelector<HTMLButtonElement>(`[data-test="tax-export-format-${format}"]`)!.click();
      await flushPromises();
      document.body.querySelector<HTMLButtonElement>('[data-test="tax-export-download"]')!.click();
      await flushPromises();
      const file = new TextDecoder().decode(save.mock.calls.at(-1)![0] as Uint8Array);
      expect(file).toContain('March funding #grant');
      expect(file).toContain('Dana');
      expect(file).toContain('INV-42');
      expect(file).toContain('Rent #office');
      expect(file).toContain('PO-5');
      expect(file).not.toMatch(/device1|owner1/);
      if (format === 'nexus') {
        expect(file.split('\r\n')[0]).toMatch(/,memo,reference,notes,tags$/);
        expect(file.split('\r\n')[1]).toContain(',INV-42,');
        expect(file.split('\r\n')[1]).toMatch(/,grant$/);
      } else {
        expect(file.split('\r\n')[0]).toMatch(/,Label,Description,TxHash$/);
        expect(file).toContain('SEND · Rent #office · PO-5');
      }
    }
  });

  it('does not annotate another vault’s side of the same transaction in a combined read', async () => {
    const answers = [...fullYear.map(ok), ok(page([
      event(40, 'SEND', [adaLeg('out', 1_000_000, '0.5')]),
      event(40, 'RECEIVE', [adaLeg('in', 1_000_000, '0.5')], { wallet: OTHER_STAKE, id: `${hash(40)}:${OTHER_STAKE}:main` }),
    ]))];
    const { wrapper, save } = mountPanel({ answers, others: [{ vaultId: 'other', name: 'Petty cash', stakeAddress: OTHER_STAKE }] });
    await flushPromises();
    wrapper.findAllComponents(VSelect)[3].vm.$emit('update:modelValue', ['other']);
    await flushPromises();
    const other = wrapper.get('[data-test="tax-row-received"]');
    expect(other.text()).not.toContain('Studio Nine');
    await other.trigger('click');
    expect(wrapper.find('[data-test="tax-metadata"]').exists()).toBe(false);
    await wrapper.get('[data-test="tax-download"]').trigger('click');
    await flushPromises();
    document.body.querySelector<HTMLInputElement>('[data-test="tax-export-metadata"] input')!.click();
    await flushPromises();
    document.body.querySelector<HTMLButtonElement>('[data-test="tax-export-download"]')!.click();
    await flushPromises();
    const [, sent, received] = new TextDecoder().decode(save.mock.calls[0][0] as Uint8Array).split('\r\n');
    expect(sent).toContain('Studio Nine');
    expect(received).toContain(OTHER_STAKE);
    expect(received).not.toContain('Studio Nine');
  });

  it('aborts the read a new window replaces, request included, and shows only the new one', async () => {
    const signals: AbortSignal[] = [];
    let call = 0;
    const transport: TaxTransport = vi.fn((request: TaxTransportRequest) => {
      call += 1;
      if (request.signal) signals.push(request.signal);
      if (call === 1) {
        return new Promise<TaxTransportResponse>((_resolve, reject) => {
          request.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      }
      return Promise.resolve(ok(page([event(1, 'RECEIVE', [adaLeg('in', 7_000_000, '3.50')])])));
    });
    const { wrapper } = mountPanel({ transport });
    await flushPromises();
    expect(wrapper.find('[data-test="tax-reading"]').exists()).toBe(true);
    wrapper.findAllComponents(VSelect)[1].vm.$emit('update:modelValue', 2023);
    await flushPromises();
    expect(signals[0].aborted).toBe(true);
    expect(transport).toHaveBeenCalledTimes(2);
    expect(wrapper.get('[data-test="tax-tile-events"]').text()).toContain('1');
  });

  it('waits for the owner to stop changing the window before it reads', async () => {
    const answers = [...fullYear.map(ok), ok(page([]))];
    const { wrapper, requests } = mountPanel({ answers, debounceMs: 30 });
    await flushPromises();
    expect(requests).toHaveLength(2);
    const year = wrapper.findAllComponents(VSelect)[1];
    year.vm.$emit('update:modelValue', 2024);
    year.vm.$emit('update:modelValue', 2023);
    year.vm.$emit('update:modelValue', 2022);
    await flushPromises();
    expect(requests).toHaveLength(2);
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    expect(requests[2].params?.['taxYear']).toBe('2022');
  });

  it('keeps a read for a while, reads again on request, and again once a running year has aged', async () => {
    let clock = NOW;
    const running = page([event(1, 'RECEIVE', [adaLeg('in', 7_000_000, '3.50')])], null, { from: '2026-01-01T00:00:00Z', toExclusive: '2026-12-03T11:45:00Z', timezone: 'UTC' });
    const first = mountPanel({ answers: [ok(running), ok(running), ok(running)], now: () => clock });
    await flushPromises();
    expect(first.wrapper.find('[data-test="tax-ends-early"]').exists()).toBe(true);
    first.wrapper.unmount();

    const again = mountPanel({ answers: [ok(running)], now: () => clock });
    await flushPromises();
    expect(again.transport).not.toHaveBeenCalled();
    await again.wrapper.get('[data-test="tax-reload"]').trigger('click');
    await flushPromises();
    expect(again.transport).toHaveBeenCalledTimes(1);
    again.wrapper.unmount();

    clock += 11 * 60_000;
    const later = mountPanel({ answers: [ok(running)], now: () => clock });
    await flushPromises();
    expect(later.transport).toHaveBeenCalledTimes(1);
  });

  it('shows a trade each way, never as a gain or loss, and a reward’s pool as pool1…', async () => {
    const { wrapper } = mountPanel({ answers: [ok(nexusPage)] });
    await flushPromises();
    const trade = wrapper.get('[data-test="tax-row-trade"]');
    const value = trade.get('[data-test="tax-row-value"]');
    expect(value.text()).toContain('out');
    expect(value.text()).not.toMatch(/^[+−]/);
    expect(value.classes()).not.toContain('delta-up');
    expect(value.classes()).not.toContain('delta-down');
    const tradeType = wrapper.get('[data-test="tax-type-trade"]');
    expect(tradeType.text()).toContain('out');
    expect(tradeType.find('.delta-up, .delta-down').exists()).toBe(false);
    await wrapper.get('[data-test="tax-row-reward"]').trigger('click');
    expect(wrapper.get('[data-test="tax-pool"]').text()).toMatch(/^pool1[0-9a-z]{51}$/);
    expect(wrapper.get('[data-test="tax-scope"]').text()).toBe('tax.vault.notDone.scope');
  });

  it('offers no Try again after a history too long to read here', async () => {
    let n = 0;
    const transport: TaxTransport = vi.fn(async () => {
      n += 1;
      return ok(page([], `c${n}`));
    });
    const { wrapper } = mountPanel({ transport });
    await vi.waitFor(() => expect(wrapper.find('[data-test="tax-stopped-tooLong"]').exists()).toBe(true), { timeout: 10_000 });
    expect(wrapper.find('[data-test="tax-try-again"]').exists()).toBe(false);
  });

  it('names every vault of a read in the file dialog, and says Koinly’s file is this vault’s alone', async () => {
    const answers = [...fullYear.map(ok), ok(page([
      event(9, 'RECEIVE', [adaLeg('in', 1_000_000, '0.5')], { wallet: OTHER_STAKE }),
      event(10, 'RECEIVE', [adaLeg('in', 2_000_000, '1.0')], { wallet: vaultStakeAddress({ network: 'mainnet', stakeScriptHash: STAKE_HASH }) }),
    ]))];
    const { wrapper, save } = mountPanel({ answers, others: [{ vaultId: 'cd'.repeat(32), name: 'Petty cash', stakeAddress: OTHER_STAKE }] });
    await flushPromises();
    wrapper.findAllComponents(VSelect)[3].vm.$emit('update:modelValue', ['cd'.repeat(32)]);
    await flushPromises();
    await wrapper.get('[data-test="tax-download"]').trigger('click');
    await flushPromises();
    const dialog = document.body.querySelector('[data-test="tax-export"]')?.closest('.v-overlay') ?? document.body;
    expect(dialog.textContent).toContain('Ops treasury⁩ and 1 more');
    const note = document.body.querySelector('[data-test="tax-export-one-vault"]');
    expect(note?.classList.contains('tax-export__hidden')).toBe(true);
    expect(document.body.querySelector('[data-test="tax-export-rows"]')?.textContent).toContain('{"rows":2,"events":2}');
    (document.body.querySelector('[data-test="tax-export-format-koinly"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(note?.classList.contains('tax-export__hidden')).toBe(false);
    expect(document.body.querySelector('[data-test="tax-export-rows"]')?.textContent).toContain('{"rows":1,"events":1}');
    (document.body.querySelector('[data-test="tax-export-download"]') as HTMLButtonElement).click();
    await flushPromises();
    const [bytes, name] = save.mock.calls[0] as [Uint8Array, string];
    expect(new TextDecoder().decode(bytes)).not.toContain(OTHER_STAKE);
    expect(name).not.toContain('-and-');
  });
});

