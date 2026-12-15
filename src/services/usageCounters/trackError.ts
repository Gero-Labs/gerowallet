import { trackUsage } from './trackUsage';
import { errorCodeOf, type ErrorCode } from './usageCatalogue';

/**
 * Counts one known failure from a page (spec section 6): the closed-list code only, never the
 * error, its message or stack. Anything that is not a catalogue code is counted as `other`. Call it
 * once at the failure point, after the existing handling. Never throws and never waits.
 */
export function trackError(code: ErrorCode | string): void {
  trackUsage({ type: 'error', subject: errorCodeOf(code) });
}
