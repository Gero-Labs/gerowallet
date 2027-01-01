// Cross-device signing bridge: the text for a remote signing request that ended
// without an approval. One mapping for the dashboard and the side panel.
//
// `needs_proof` and `not_registered` come from this browser's own worker, which
// did not send the request because the relay does not count its session
// (relayRegistration.ts). Naming them keeps "rejected" for a request the other
// device really saw.

/** The i18n key for the `reason` of a rejected `SignDecision`. */
export function signRequestFailureKey(reason: string | undefined): string {
  switch (reason) {
    case 'expired': return 'crossDevice.requestExpired';
    // A broadcast the relay could hand to no device: nobody saw it, so it was not "rejected".
    case 'undelivered': return 'crossDevice.requestExpired';
    case 'needs_proof': return 'crossDevice.requestNeedsProof';
    case 'not_registered': return 'crossDevice.requestNotRegistered';
    default: return 'crossDevice.requestRejected';
  }
}
