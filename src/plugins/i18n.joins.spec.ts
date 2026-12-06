// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import i18n, { loadLanguage } from './i18n';

/**
 * A sentence is one message. A template that joins translated fragments, or appends its own
 * punctuation to one, fixes English word order and half-width punctuation for every language:
 * Japanese puts the verb last, writes 「：」 and 「？」, and takes no space between sentences.
 */
const en = (key: string, values?: Record<string, unknown>): string => i18n.t(key, 'us', values);
const ja = (key: string, values?: Record<string, unknown>): string => i18n.t(key, 'jp', values);

beforeAll(async () => { await loadLanguage('jp'); });
beforeEach(() => { i18n.locale = 'us'; });

describe('sentences that templates used to join', () => {
  it('reads in English exactly as the joined fragments did', () => {
    expect(en('governance.timeBonusAfterEpochs', { multiplier: 2, epochs: 10 })).toBe('Time bonus: 2x after 10 epochs');
    expect(en('card.newToProvider', { provider: 'Zione' })).toBe('New to Zione?');
    expect(en('card.geroHoldersIncentives', { holders: '$GERO holders' })).toBe('Starting May 1st, 2027 $GERO holders will enjoy token incentives in the form of fee waivers');
    expect(en('navigation.betaVersionNotice', { beta: 'Beta Version', link: 'Gero Dashboard' })).toBe('This is a Beta Version. For the Official Release visit Gero Dashboard in Chrome Store.');
    expect(en('welcome.agreeToTermsLink', { terms: 'Terms of Service' })).toBe('I have read and agree to the Terms of Service.');
    expect(en('security.lockSummaryWithPassKey', { method: 'PIN', autoLock: '5 minutes', passKey: 'Unlock' })).toBe('Wallet Unlock Method: PIN • Auto-Lock: 5 minutes • PassKey: Unlock');
    expect(en('midnight.sponsor.feePaidByName', { name: 'Savings' })).toBe('Fee paid by: Savings');
    expect(en('bitcoin.psbtReview.walletReceives', { amount: '0.001', ticker: 'BTC' })).toBe('Your wallet receives: 0.001 BTC');
    expect(en('gerovault.detail.sync.summary', { state: 'Fresh', read: 'read 40s ago' })).toBe('Your sync: Fresh, read 40s ago');
    expect(en('gerovault.payout.rowProblem', { row: 'Row 2 can\'t be paid:', problem: 'it needs an address and an ADA amount.' })).toBe('Row 2 can\'t be paid: it needs an address and an ADA amount.');
    expect(en('lightning.expiryMinutes', { minutes: 60 })).toBe('60 min');
    expect(en('poolOperator.retiringInEpoch', { epoch: 512 })).toBe('Retiring Epoch 512');
    expect(en('common.labelValue', { label: 'Available', value: '12 ADA' })).toBe('Available: 12 ADA');
    expect(en('common.labelColon', { label: 'Network' })).toBe('Network:');
  });

  it('lets Japanese order the sentence and use its own punctuation', () => {
    expect(ja('governance.timeBonusAfterEpochs', { multiplier: 2, epochs: 10 })).toBe('期間ボーナス：10エポック経過後に2倍');
    expect(ja('card.newToProvider', { provider: 'Zione' })).toBe('Zioneは初めてですか？');
    expect(ja('navigation.betaVersionNotice', { beta: 'ベータ版', link: 'Geroダッシュボード' })).toBe('これはベータ版です。正式版はGeroダッシュボード（Chromeウェブストア）から入手できます。');
    expect(ja('welcome.agreeToTermsLink', { terms: '利用規約' })).toBe('利用規約を読み、同意します。');
    expect(ja('gerovault.payout.rowProblem', { row: '2行目は支払えません：', problem: 'アドレスとADAの数量が必要です。' })).toBe('2行目は支払えません：アドレスとADAの数量が必要です。');
    expect(ja('lightning.expiryMinutes', { minutes: 60 })).toBe('60分');
    expect(ja('common.labelValue', { label: '利用可能', value: '12 ADA' })).toBe('利用可能：12 ADA');
    expect(ja('common.labelColon', { label: 'ネットワーク' })).toBe('ネットワーク：');
  });

  // The report dialog used to lower-case a translated noun in code: "transaction id", トランザクションid.
  it('names what is reported inside the sentence, in the catalog\'s own case', () => {
    expect(en('navigation.improveCardanoShieldTransaction')).toContain('a transaction ID is');
    expect(en('navigation.improveCardanoShieldWebsite')).toContain('a website is');
    expect(ja('navigation.improveCardanoShieldTransaction')).toContain('トランザクションIDが');
  });

  it('counts with a form for one and for several', () => {
    expect(i18n.tc('poolOperator.periodsRemainingCount', 1, { count: 1 })).toBe('1 period remaining');
    expect(i18n.tc('poolOperator.periodsRemainingCount', 12, { count: 12 })).toBe('12 periods remaining');
    expect(i18n.tc('poolOperator.periodsRemainingCount', 0, { count: 0 })).toBe('0 periods remaining');
    const values = { source: 'Cardano', date: 'Oct 8, 2026' };
    expect(i18n.tc('help.updatesPage.staleOneOthersFresh', 1, values)).toBe('Cardano is showing its last available snapshot, checked Oct 8, 2026. The other source is up to date.');
    expect(i18n.tc('help.updatesPage.staleOneOthersFresh', 5, values)).toBe('Cardano is showing its last available snapshot, checked Oct 8, 2026. The other 5 sources are up to date.');
    expect(i18n.tc('help.updatesPage.unavailableOneOthersFresh', 2, { source: 'Cardano' })).toBe('Cardano is unavailable right now. The other 2 sources are up to date.');
  });
});

describe('templates', () => {
  const root = join(__dirname, '..');
  const templates = (readdirSync(root, { recursive: true }) as string[]).filter((path) => path.endsWith('.vue'));

  // `{{ $t('wallet.fee') }}: 2 ADA` writes a half-width colon in every language. The colon belongs
  // to the catalog: `common.labelColon`, `common.labelValue`, or a message of the sentence's own.
  it('never append a colon to a translation', () => {
    const joined = /\bt\((['"`])[\w.]+\1(?:, ?[^)]*)?\) ?\}\} ?:/;
    const offenders = templates.flatMap((path) => readFileSync(join(root, path), 'utf8').split('\n')
      .map((line, index) => (joined.test(line) ? `${path}:${index + 1}` : ''))
      .filter(Boolean));
    expect(offenders).toEqual([]);
  });
});
