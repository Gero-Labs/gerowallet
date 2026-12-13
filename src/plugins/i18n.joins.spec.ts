// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import i18n, { loadLanguage } from './i18n';

/**
 * A sentence is one message. A template that joins translated fragments, or appends its own
 * punctuation to one, fixes English word order and half-width punctuation for every language:
 * Japanese puts the verb last, writes 「：」 and 「？」, and takes no space between sentences.
 */
const en = (key: string, values?: Record<string, unknown>): string => i18n.t(key, 'us', values);
const ja = (key: string, values?: Record<string, unknown>): string => i18n.t(key, 'jp', values);

beforeAll(async () => { await Promise.all([loadLanguage('jp'), loadLanguage('de')]); });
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
    expect(en('gerovault.detail.sync.summary', { state: 'Up to date', read: 'updated 40s ago' })).toBe('Sync: Up to date, updated 40s ago');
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

// `{{ count }} {{ $t('assets.items') }}` puts every language's number before its unit, a space apart.
// Japanese writes 12件 with no space, and puts a label before its count.
describe('a number and its unit or label', () => {
  it('reads in English exactly as the joined fragments did', () => {
    expect(en('miniGero.volValue', { value: '1.2M' })).toBe('1.2M vol');
    expect(en('babylon.blocksCount', { count: '10,000' })).toBe('10,000 blocks');
    expect(en('gerovault.assets.change24hValue', { change: '▲ 1.2%' })).toBe('▲ 1.2% 24h');
    expect(en('blog.minReadCount', { minutes: 4 })).toBe('4 min read');
    expect(en('gerovault.assets.baseUnits', { quantity: '1000' })).toBe('1000 base units');
    expect(en('wallet.amountLockedForTokens', { amount: '1.50', ticker: 'ADA' })).toBe('1.50 ADA locked for native tokens in wallet');
    expect(en('poolOperator.countLabel', { count: 12, label: 'In' })).toBe('12 In');
    expect(en('poolOperator.allPeersCount', { count: 12 })).toBe('All 12');
    expect(en('transactions.lovelaceAmount', { amount: '1500000' })).toBe('(1500000 lovelace)');
    expect(en('card.priceInGero', { price: '€15' })).toBe('€15 in $GERO');
  });

  it('lets Japanese attach the unit, or put the label first', () => {
    expect(ja('miniGero.volValue', { value: '1.2M' })).toBe('出来高：1.2M');
    expect(ja('babylon.blocksCount', { count: '10,000' })).toBe('10,000ブロック');
    expect(ja('gerovault.assets.change24hValue', { change: '▲ 1.2%' })).toBe('▲ 1.2%（24時間）');
    expect(ja('blog.minReadCount', { minutes: 4 })).toBe('4分で読めます');
    expect(ja('wallet.amountLockedForTokens', { amount: '1.50', ticker: 'ADA' })).toBe('1.50 ADAはウォレット内のネイティブトークン用にロック中');
    expect(ja('poolOperator.countLabel', { count: 12, label: '受信' })).toBe('受信：12');
    expect(ja('poolOperator.allPeersCount', { count: 12 })).toBe('すべて：12');
    expect(ja('transactions.lovelaceAmount', { amount: '1500000' })).toBe('（1500000 lovelace）');
    expect(ja('card.priceInGero', { price: '€15' })).toBe('€15相当の$GERO');
  });

  // The count shown may be formatted ("1,234"); the number given beside it picks the form.
  it('has a form for one and for several, where English used to say "1 items"', () => {
    expect(i18n.tc('assets.itemsCount', 1, { count: '1' })).toBe('1 item');
    expect(i18n.tc('assets.itemsCount', 1234, { count: '1,234' })).toBe('1,234 items');
    expect(i18n.tc('transactions.plusTokens', 1, { count: 1 })).toBe('+1 token');
    expect(i18n.tc('transactions.plusTokens', 3, { count: 3 })).toBe('+3 tokens');
  });
});

// `{{ $t('poolOperator.epoch') }} {{ n }}` leaves a space between a Japanese label and its value, where
// Japanese writes エポック512 or a full-width colon, and puts the verb of "Buy ADA" after the coin.
describe('a label and its value', () => {
  it('reads in English exactly as the joined fragments did', () => {
    expect(en('gerovault.gov.status.epoch', { n: 512 })).toBe('Epoch 512');
    expect(en('gerovault.spend.sheet.slot', { slot: 123 })).toBe('Slot 123');
    expect(en('emptyState.buyCurrency', { currency: 'ADA' })).toBe('Buy ADA');
    expect(en('perpetuals.quoteExpiresIn', { time: '0:45' })).toBe('Quote expires in 0:45');
    expect(en('signTx.networkFeeAmount', { fee: '0.17 ADA' })).toBe('Network Fee 0.17 ADA');
    expect(en('navigation.selectedFileName', { name: 'shot.png' })).toBe('Selected File: shot.png');
    expect(en('babylon.stakingParamsVersion', { version: 2 })).toBe('Parameters v2');
    expect(en('babylon.stakeAmountRange', { min: '0.005', max: '500' })).toBe('Min Stake 0.005 · Max Stake 500 BTC');
    expect(en('babylon.stakeDialog.stakeSuccessTx', { txId: 'abcdef0123456789…' })).toBe('Staking transaction broadcast! abcdef0123456789…');
    expect(en('common.connectToSite', { site: 'app.example' })).toBe('Connect to app.example');
    expect(en('solana.dapp.unknownProgramId', { id: 'Abcd…wxyz' })).toBe('Unknown program Abcd…wxyz');
    expect(en('midnight.common.publicPrivateAmounts', { public: '1.00', private: '2.00' })).toBe('Public 1.00 / Private 2.00');
    expect(en('search.policyIdValue', { id: 'abc...def' })).toBe('Policy ID abc...def');
    expect(en('gerovault.history.signedByNames', { names: 'Adam, Yuval' })).toBe('signed by Adam, Yuval');
    expect(en('gerovault.vault.idValue', { id: 'v1' })).toBe('Vault ID v1');
    expect(en('gerovault.detail.participants.keyHashValue', { hash: 'ab12' })).toBe('Key hash ab12');
    expect(en('gerovault.detail.balance.datumHashValue', { hash: 'ab12' })).toBe('Datum hash ab12');
  });

  it('lets Japanese join them its own way, with no space after a Japanese label', () => {
    expect(ja('gerovault.gov.status.epoch', { n: 512 })).toBe('エポック512');
    expect(ja('gerovault.spend.sheet.slot', { slot: 123 })).toBe('スロット123');
    expect(ja('emptyState.buyCurrency', { currency: 'ADA' })).toBe('ADAを購入');
    expect(ja('perpetuals.quoteExpiresIn', { time: '0:45' })).toBe('見積もりの残り時間：0:45');
    expect(ja('signTx.networkFeeAmount', { fee: '0.17 ADA' })).toBe('ネットワーク手数料：0.17 ADA');
    expect(ja('navigation.selectedFileName', { name: 'shot.png' })).toBe('選択したファイル：shot.png');
    expect(ja('babylon.stakeAmountRange', { min: '0.005', max: '500' })).toBe('最小ステーク：0.005 · 最大ステーク：500 BTC');
    expect(ja('common.connectToSite', { site: 'app.example' })).toBe('接続先：app.example');
    expect(ja('solana.dapp.unknownProgramId', { id: 'Abcd…wxyz' })).toBe('不明なプログラム（Abcd…wxyz）');
    expect(ja('midnight.common.publicPrivateAmounts', { public: '1.00', private: '2.00' })).toBe('パブリック：1.00 / プライベート：2.00');
    expect(ja('search.policyIdValue', { id: 'abc...def' })).toBe('ポリシーID：abc...def');
    expect(ja('gerovault.history.signedByNames', { names: 'Adam, Yuval' })).toBe('署名者：Adam, Yuval');
    expect(ja('gerovault.vault.idValue', { id: 'v1' })).toBe('Vault ID：v1');
    expect(ja('gerovault.detail.participants.keyHashValue', { hash: 'ab12' })).toBe('鍵ハッシュ：ab12');
  });

  // The joined button read "Kaufen ADA".
  it('lets German put the verb after the coin', () => {
    expect(i18n.t('emptyState.buyCurrency', 'de', { currency: 'ADA' })).toBe('ADA kaufen');
  });
});

// `{{ $t('transactions.utxos') }} ({{ n }})` writes half-width brackets and a space in every language.
describe('a label with a value in brackets', () => {
  it('reads in English as the template did, and takes full-width brackets in Japanese', () => {
    expect(en('common.labelParens', { label: 'UTxOs', value: 12 })).toBe('UTxOs (12)');
    expect(en('common.labelParens', { label: 'Price', value: 'ADA' })).toBe('Price (ADA)');
    expect(ja('common.labelParens', { label: 'UTxO', value: 12 })).toBe('UTxO（12）');
    expect(ja('common.labelParens', { label: '価格', value: 'ADA' })).toBe('価格（ADA）');
  });
});

describe('notices and labels use the punctuation of their language', () => {
  it('announces a Midnight upgrade and another notice in their original order', () => {
    for (const translate of [en, ja]) {
      const title = translate('midnight.upgrade.title');
      const message = translate('midnight.errors.networkUpgrading', { network: 'Mainnet' });
      const first = translate('midnight.upgrade.announcement', { title, message });
      const next = translate('midnight.refresh.afterUpgrade');
      const spoken = translate('midnight.notice.sequence', { first, next });
      expect(spoken).toBe(title + (translate === ja ? '。' : '. ') + message + (translate === ja ? '' : ' ') + next);
    }
  });

  it('renders the pool selector and tested wallet version', () => {
    const pool = { dex: 'DEX', amount: '123', symbol: 'ADA' };
    expect(en('market.poolTvl', pool)).toBe('DEX · TVL 123 ADA');
    expect(ja('market.poolTvl', pool)).toBe('DEX · TVL：123 ADA');
    expect(en('help.reader.walletVersion', { brand: 'Gero', version: '2.8.2' })).toBe('Gero 2.8.2');
    expect(ja('help.reader.walletVersion', { brand: 'ジェロ', version: '2.8.2' })).toBe('ジェロ2.8.2');
  });
});

describe('templates', () => {
  const root = join(__dirname, '..');
  const sources = readdirSync(root, { recursive: true })
    .map((path) => path.split(sep).join('/'))
    .filter((path) => !path.startsWith('plugins/i18n/') && !path.includes('.spec.'));
  const templates = sources.filter((path) => path.endsWith('.vue'));
  const scripts = sources.filter((path) => path.endsWith('.vue') || (path.endsWith('.ts') && !path.endsWith('.d.ts')));

  // `{{ $t('wallet.fee') }}: 2 ADA` writes a half-width colon in every language. The colon belongs
  // to the catalog: `common.labelColon`, `common.labelValue`, or a message of the sentence's own.
  it('never append a colon to a translation', () => {
    const joined = /\bt\((['"`])[\w.]+\1(?:, ?[^)]*)?\) ?\}\} ?:/;
    const offenders = templates.flatMap((path) => readFileSync(join(root, path), 'utf8').split('\n')
      .map((line, index) => (joined.test(line) ? `${path}:${index + 1}` : ''))
      .filter(Boolean));
    expect(offenders).toEqual([]);
  });

  // `{{ n }} {{ $t('babylon.blocks') }}` is the unit join above. The two files left are not units:
  // a year before the company's name, and two sentences side by side.
  it('never put a bare translation after a value', () => {
    const joined = /\}\} ?\{\{ ?\$?t\((['"`])[\w.]+\1\)(?:\.to(?:Lower|Upper)Case\(\))? ?\}\}/;
    const known = ['modules/welcome/components/WalletCreation/WalletCreation.vue', 'modules/wallet/components/dashboard/card-order-steps/DeliveryFeePanel.vue'];
    const offenders = templates.filter((path) => !known.includes(path))
      .flatMap((path) => readFileSync(join(root, path), 'utf8').split('\n')
        .map((line, index) => (joined.test(line) ? `${path}:${index + 1}` : ''))
        .filter(Boolean));
    expect(offenders).toEqual([]);
  });

  // `{{ $t('poolOperator.epoch') }} {{ n }}` is the label join above, and two translations side by
  // side are two halves of one sentence. The file left holds two sentences.
  it('never put a value, or another translation, right after a bare translation', () => {
    const joined = /\{\{ ?\$?t\((['"`])[\w.]+\1\) ?\}\} ?\{\{/;
    const known = ['modules/wallet/components/dashboard/card-order-steps/DeliveryFeePanel.vue'];
    const offenders = templates.filter((path) => !known.includes(path))
      .flatMap((path) => readFileSync(join(root, path), 'utf8').split('\n')
        .map((line, index) => (joined.test(line) ? `${path}:${index + 1}` : ''))
        .filter(Boolean));
    expect(offenders).toEqual([]);
  });

  // `{{ $t('transactions.utxos') }} ({{ n }})` is `common.labelParens`. The file left writes its
  // column headings with no space before the bracket.
  it('never open a bracket right after a translation', () => {
    const inTemplate = /\bt\((['"`])[\w.]+\1(?:, ?[^)]*)?\) ?\}\} ?\(/;
    const inLiteral = /\$\{(?:i18n\.)?\$?t\((['"])[\w.]+\1\)\} ?\(/;
    const known = ['modules/dashboard/components/perps/PerpsOrderBook.vue'];
    const offenders = scripts.filter((path) => !known.includes(path))
      .flatMap((path) => readFileSync(join(root, path), 'utf8').split('\n')
        .map((line, index) => (inLiteral.test(line) || (path.endsWith('.vue') && inTemplate.test(line)) ? `${path}:${index + 1}` : ''))
        .filter(Boolean));
    expect(offenders).toEqual([]);
  });

  // The same join in a template literal: `${t('poolOperator.slot')} ${n}`. The files left join a
  // sentence to a reason from the card provider, or to an error code written in English.
  it('never join a translation to a value in a template literal', () => {
    const joined = /\$\{(?:i18n\.)?\$?t\((['"])[\w.]+\1\)\} ?\$\{/;
    const known = [
      'shared/utils/ledger.ts',
      'modules/wallet/components/dashboard/OrderCardFlowModal.vue',
      'modules/wallet/components/dashboard/card-order-steps/CardholderDetailsStep.vue',
    ];
    const offenders = scripts.filter((path) => !known.includes(path))
      .flatMap((path) => readFileSync(join(root, path), 'utf8').split('\n')
        .map((line, index) => (joined.test(line) ? `${path}:${index + 1}` : ''))
        .filter(Boolean));
    expect(offenders).toEqual([]);
  });
});
