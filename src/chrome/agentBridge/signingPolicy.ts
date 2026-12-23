/**
 * The owner's "Require a trusted device" rule (Remote signing, in Security settings), as the
 * connector reads it. Under that rule a send is approved on the owner's phone, so nothing in the
 * connector may sign on this computer: today that is the x402 checkout, which cannot ask a phone.
 *
 * The worker says how to read the rule once, at start (`background.ts`), from the wallet manager's
 * own settings of the open wallet. A page is never asked. Anything but a plain "no" counts as
 * required: before the worker has set the reader, when the reader throws, and for any other answer.
 * It does not depend on the remote signing flag: that flag is read from storage a content script
 * can write, and the owner's rule must not be switched off from there.
 */
let read: () => unknown = () => true;

export function setTrustedDevicePolicy(reader: () => boolean): void {
  read = reader;
}

/** Whether the open wallet's owner requires a trusted device to approve a send. */
export function trustedDeviceRequired(): boolean {
  try {
    return read() !== false;
  } catch {
    return true;
  }
}
