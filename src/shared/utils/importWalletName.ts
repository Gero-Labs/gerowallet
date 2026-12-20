// Match the editable name range in ProfileTab. Names are local display
// metadata. Never use a label to select an account or derive a PRF input.
export const MAX_IMPORT_NAME = 40;

export function importWalletName(raw: unknown): string | null {
  if (typeof raw !== 'string' || /[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u.test(raw)) return null;
  const name = raw.trim().normalize('NFC');
  if (name.length < 3 || name.length > MAX_IMPORT_NAME || !/[^\p{White_Space}\p{Cf}]/u.test(name)) return null;
  return name;
}

export function importAccountName(wallet: string, index: number): string {
  if (!index) return wallet;
  const suffix = ' · ' + index;
  const prefix = wallet.slice(0, MAX_IMPORT_NAME - suffix.length).replace(/[\uD800-\uDBFF]$/, '');
  return prefix.trimEnd() + suffix;
}
