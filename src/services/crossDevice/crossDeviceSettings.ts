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
      out[id] = entry;
    }
  }
  return out;
}

/**
 * Read a wallet's remote-signing settings as they are stored. A missing row is the first-use
 * default; a partial one is filled in. THROWS when the row cannot be read: the defaults require
 * nothing, so a caller that decides whether this computer may sign must tell "nothing is set"
 * from "could not find out".
 */
export async function readRemoteSigningSettings(walletId: number): Promise<RemoteSigningSettings> {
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
}

/**
 * Load a wallet's remote-signing settings, tolerant of missing/partial rows. A read that FAILS
 * also answers the defaults here, which is right for showing settings and wrong for deciding
 * that no trusted device is required: such a decision reads `readRemoteSigningSettings`.
 */
export async function loadRemoteSigningSettings(walletId: number): Promise<RemoteSigningSettings> {
  try {
    return await readRemoteSigningSettings(walletId);
  } catch (e) {
    console.warn('loadRemoteSigningSettings failed, using defaults:', e);
    return defaultRemoteSigningSettings();
  }
}

/** Persist a wallet's remote-signing settings. */
export async function saveRemoteSigningSettings(
  walletId: number,
  settings: RemoteSigningSettings,
): Promise<void> {
  const db = await getDb(walletId);
  await db.table('config').put({ key: CONFIG_KEY, value: settings });
}
