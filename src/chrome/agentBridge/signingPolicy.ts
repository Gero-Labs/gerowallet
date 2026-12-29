/**
 * The owner's "Require a trusted device" rule (Remote signing, in Security settings), as the
 * connector reads it. Under that rule a send is approved on the owner's phone, so nothing in the
 * connector may sign on this computer: today that is the x402 checkout, which cannot ask a phone.
 *
 * The worker says how to read the rule once, at start (`background.ts`), from the wallet manager
 * (`trustedDeviceRuleForSend`). A page is never asked. There are three answers, and only a plain
 * 'not_required' lets anything sign here. 'unknown' holds as 'required' does: before the worker
 * has set the reader, when the reader throws or answers anything else, and whenever the wallet
 * manager has not read the open wallet's settings (the settings loader answers the disabled
 * defaults after a failed read, which must not pass for "the owner set no rule").
 * It does not depend on the remote signing flag: that flag is read from storage a content script
 * can write, and the owner's rule must not be switched off from there.
 */
export type TrustedDeviceRule = 'required' | 'not_required' | 'unknown';

let read: () => unknown = () => 'unknown';

export function setTrustedDevicePolicy(reader: () => TrustedDeviceRule): void {
  read = reader;
}

/** The open wallet's rule for a send, or 'unknown' when it cannot be told. */
export function trustedDeviceRule(): TrustedDeviceRule {
  try {
    const rule = read();
    return rule === 'required' || rule === 'not_required' ? rule : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Whether signing on this computer must be held: the rule is on, or it is not known. */
export function trustedDeviceRequired(): boolean {
  return trustedDeviceRule() !== 'not_required';
}
