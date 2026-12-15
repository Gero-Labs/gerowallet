// The extension's name and summary, per language. The Chrome Web Store reads both
// from the package's manifest (as `__MSG_extName__` / `__MSG_extDescription__`), and
// its listing editor offers a language only when the package has a _locales folder
// for it. The listing description itself is edited in the Developer Dashboard.
import fs from 'fs-extra';
import path from 'node:path';

export const DEFAULT_LOCALE = 'en';

// Chrome's limits: name 75 characters, description 132 (store-listing.spec.mjs).
// The name names no chain, so it stays true as chains are added; the summary
// lists the chains the wallet supports today.
const NAME = 'Gero Wallet: Multichain Crypto Wallet';
const JA_NAME = 'GERO Wallet（ジェロウォレット）：マルチチェーン暗号資産ウォレット';

export const STORE_LISTING = {
  en: {
    extName: NAME,
    extNameBeta: `${NAME} (Beta)`,
    extDescription: 'Non-custodial wallet for Cardano, Bitcoin and Midnight. Stake, swap, vote and connect to dApps, with Ledger, Trezor or Keystone.',
  },
  de: {
    extName: NAME,
    extNameBeta: `${NAME} (Beta)`,
    extDescription: 'Non-Custodial-Wallet für Cardano, Bitcoin und Midnight: Staking, Tausch, Abstimmungen und dApps, mit Ledger, Trezor oder Keystone.',
  },
  es: {
    extName: NAME,
    extNameBeta: `${NAME} (Beta)`,
    extDescription: 'Billetera sin custodia para Cardano, Bitcoin y Midnight: staking, intercambios, votación y dApps, con Ledger, Trezor o Keystone.',
  },
  // Japanese reads the brand as ジェロ: the full name is GERO Wallet（ジェロウォレット）
  // (.claude/skills/gerowallet-dev/references/i18n.md).
  ja: {
    extName: JA_NAME,
    extNameBeta: `${JA_NAME}（ベータ版）`,
    extDescription: 'Cardano、Bitcoin、Midnight対応のノンカストディアルウォレット。ステーキング、スワップ、投票、dApps接続に対応し、Ledger、Trezor、Keystoneも使えます。',
  },
};

/** The messages.json Chrome expects for one language. */
export function localeMessages(locale) {
  const strings = STORE_LISTING[locale];
  if (!strings) throw new Error(`No store listing strings for ${locale}`);
  return Object.fromEntries(Object.entries(strings).map(([key, message]) => [key, { message }]));
}

/** Writes extension/_locales/<locale>/messages.json for every language. */
export async function writeLocales(extensionDir) {
  for (const locale of Object.keys(STORE_LISTING)) {
    await fs.outputJSON(path.join(extensionDir, '_locales', locale, 'messages.json'), localeMessages(locale), { spaces: 2 });
  }
}
