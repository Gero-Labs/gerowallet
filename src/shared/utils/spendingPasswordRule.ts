/**
 * The spending password rule of wallet setup (StepRestoreConfirm, StepCreateConfirm): at least
 * 10 characters with a digit, a capital, a lowercase letter and a symbol, and no whitespace.
 * Pure, for code that must not keep the password in reactive state.
 */
const SYMBOL = /[`!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?~]/;

export function isSetupSpendingPassword(value: string): boolean {
  return (
    value.length >= 10 &&
    /\d/.test(value) &&
    /[A-Z]/.test(value) &&
    /[a-z]/.test(value) &&
    SYMBOL.test(value) &&
    !/\s/.test(value)
  );
}
