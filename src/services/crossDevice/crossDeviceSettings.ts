// Cross-device signing bridge — per-wallet settings persistence (background).
//
// The remote-signing settings (enable, policy, trusted devices) are per-wallet
// SECURITY config, so they live in the wallet-db `config` table alongside
// unlockMethod / autoLockMinutes — NOT in app-global chrome.storage. Read on
// login into an in-memory mirror (walletManager) so the signing service's trust
// predicates stay synchronous.

import { getDb } from '@/db/wallet-db';
import {
  defaultRemoteSigningSettings,
  type RemoteSigningSettings,
  type TrustedDevice,
} from './crossDeviceTrust';

const CONFIG_KEY = 'remoteSigning';

/** Exported for unit testing the load-time field preservation. */
export function sanitizeTrusted(raw: unknown): Record<string, TrustedDevice> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, TrustedDevice> = {};
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue;
    const d = v as Record<string, unknown>;
    if (typeof d['deviceId'] === 'string' && typeof d['pubKey'] === 'string') {
      const entry: TrustedDevice = {
        deviceId: d['deviceId'],
        pubKey: d['pubKey'],
        label: typeof d['label'] === 'string' ? d['label'] : '',
        platform: typeof d['platform'] === 'string' ? d['platform'] : '',
        trustedAt: typeof d['trustedAt'] === 'number' ? d['trustedAt'] : 0,
      };
      // Preserve the optional flags across reloads: `verified` drives the
      // wallet-verified vs SAS-only badge; `hasSigningKey` drives the offline
      // Send-gate + to-targeting. Dropping them on load silently downgraded a
      // QR-verified pin to "SAS only" and could hide a paired-but-offline signer.
      if (typeof d['verified'] === 'boolean') entry.verified = d['verified'];
      if (typeof d['hasSigningKey'] === 'boolean') entry.hasSigningKey = d['hasSigningKey'];
      // XDP per-device serving opt-in. Same preservation reason as the two
      // above: dropping it on load would silently stop serving a phone the user
      // had enabled, with no visible cause.
      if (typeof d['serveProofs'] === 'boolean') entry.serveProofs = d['serveProofs'];
      // What the device last said it can show (the marked request): a locked phone is
      // not in the live snapshot, so dropping this on load would send it the plain form.
      if (typeof d['showsAgentRequests'] === 'boolean') entry.showsAgentRequests = d['showsAgentRequests'];
      out[id] = entry;
    }
  }
  return out;
}

/**
 * Read a wallet's remote-signing settings, tolerant of missing/partial rows, or null when the
 * read itself failed. A wallet with no row yet reads as the defaults: that read succeeded.
 *
 * Whoever decides whether something may sign on this computer must tell "the owner set no rule"
 * from "the rule is not known", and asks here. `loadRemoteSigningSettings` answers the disabled
 * defaults for both.
 */
export async function readRemoteSigningSettings(walletId: number): Promise<RemoteSigningSettings | null> {
  try {
    const db = await getDb(walletId);
    const row = await db.table('config').where({ key: CONFIG_KEY }).first();
    const v = row?.value as Record<string, unknown> | undefined;
    if (!v || typeof v !== 'object') return defaultRemoteSigningSettings();
    return {
      enabled: v['enabled'] === true,
      policy: v['policy'] === 'require_remote' ? 'require_remote' : 'ask',
      trustedDevices: sanitizeTrusted(v['trustedDevices']),
      // Absent (pre-XDP row) => off. Serving must never turn itself on.
      serveProofs: v['serveProofs'] === true,
    };
  } catch (e) {
    console.warn('readRemoteSigningSettings failed:', e);
    return null;
  }
}

/** Load a wallet's remote-signing settings; the disabled defaults when they cannot be read. */
export async function loadRemoteSigningSettings(walletId: number): Promise<RemoteSigningSettings> {
  return (await readRemoteSigningSettings(walletId)) ?? defaultRemoteSigningSettings();
}

/** Persist a wallet's remote-signing settings. */
export async function saveRemoteSigningSettings(
  walletId: number,
  settings: RemoteSigningSettings,
): Promise<void> {
  const db = await getDb(walletId);
  await db.table('config').put({ key: CONFIG_KEY, value: settings });
}
