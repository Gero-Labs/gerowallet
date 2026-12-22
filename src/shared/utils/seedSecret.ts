// The recovery phrase as it is sealed in a wallet record (`encryptedMnemonic`,
// `prfEncryptedMnemonic`), with the optional BIP-39 passphrase of a Bitcoin wallet.
//
// Without a passphrase the sealed text is the phrase itself, byte for byte as before,
// so every existing record and reader is unchanged. With one, the text is
// `gero-seed/v1:` followed by JSON `{ "mnemonic", "passphrase" }`. That text is never
// a valid BIP-39 phrase, so a reader that does not know this format fails at the
// phrase check instead of deriving another wallet. Keeping the passphrase inside the
// phrase's own secret means every path that seals, re-seals, copies or exports the
// phrase (password change, PassKey re-encryption, backup files, group secrets of added
// accounts) carries the passphrase with it, under the same writer.

/** The phrase and passphrase a seed comes from (BIP-39: PBKDF2 over the phrase, salted with "mnemonic" + passphrase). */
export interface SeedSecret {
  mnemonic: string;
  /** Empty when the wallet has none. Taken exactly as typed: spaces and case count. */
  passphrase: string;
}

const SEED_SECRET_PREFIX = 'gero-seed/v1:';

/** Longest passphrase accepted, in UTF-16 units. BIP-39 sets no limit; this bounds what is stored and hashed. */
export const MAX_BIP39_PASSPHRASE_LENGTH = 256;

export class InvalidSeedSecretError extends Error {
  constructor(message = 'The stored recovery phrase is unreadable') {
    super(message);
    this.name = 'InvalidSeedSecretError';
  }
}

/** Whether `passphrase` can be stored: a string within the length bound. Empty means none. */
export function isValidBip39Passphrase(passphrase: unknown): passphrase is string {
  return typeof passphrase === 'string' && passphrase.length <= MAX_BIP39_PASSPHRASE_LENGTH;
}

/** The text to seal for `mnemonic` and `passphrase`: the phrase itself when there is no passphrase. */
export function sealableSeedText(mnemonic: string, passphrase = ''): string {
  if (!isValidBip39Passphrase(passphrase)) throw new InvalidSeedSecretError('The passphrase is too long');
  if (!passphrase) return mnemonic;
  return SEED_SECRET_PREFIX + JSON.stringify({ mnemonic, passphrase });
}

/** Whether a sealed text, once opened, carries a passphrase. */
export function seedTextHasPassphrase(text: string): boolean {
  return text.startsWith(SEED_SECRET_PREFIX);
}

/**
 * The phrase and passphrase of an opened secret. A plain phrase has no passphrase.
 * Throws on a text that has the prefix but not exactly the two string fields.
 */
export function openSeedText(text: string): SeedSecret {
  if (!seedTextHasPassphrase(text)) return { mnemonic: text, passphrase: '' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(SEED_SECRET_PREFIX.length));
  } catch {
    throw new InvalidSeedSecretError();
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new InvalidSeedSecretError();
  const { mnemonic, passphrase, ...rest } = parsed as { mnemonic?: unknown; passphrase?: unknown };
  if (Object.keys(rest).length || typeof mnemonic !== 'string' || !isValidBip39Passphrase(passphrase) || !passphrase) {
    throw new InvalidSeedSecretError();
  }
  return { mnemonic, passphrase };
}
