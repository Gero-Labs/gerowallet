/**
 * Resolve the user's Midnight proof-server preference into a concrete
 * proving target. Shared by the wallet's own shielded sends
 * (`services/midnight-tx.service.ts`) and the DApp Connector's
 * `getProvingProvider` delegation (`chrome/midnightDappProving.ts`) so the
 * two paths can never disagree about which server a given preference means.
 *
 * Deliberately free of heavy imports (no ledger WASM, no messaging) so both
 * the background service worker and browser-context callers can import it
 * statically.
 */

import { DEFAULT_LOCAL_PROOF_SERVER_URL_LEDGER9, getMidnightEndpoints, isLedger9Network } from '@/chains/midnight/midnightConfig';
import { midnightLedgerKey, midnightLedgerOrNewest, midnightNetworkName } from '@/chains/midnight/midnightLedger';
import { resolveZkpaasUrl, buildZkpaasHeaders, isZkpaasConfigured } from '@/chains/midnight/midnightZkpaas';
import type { ZkpaasSettings } from '@/chains/midnight/midnightZkpaas';
import { hasMidnightProvingConsent } from '@/chains/midnight/midnightProvingConsent';

/**
 * True when `url` points at this machine. "Local" proving means the proof
 * inputs (which can carry key material for the notes being proved) never
 * leave the device, so only a loopback host qualifies: a LAN box or a public
 * tunnel would ship them elsewhere with none of the remote-prover consent.
 */
export function isLoopbackProverUrl(url: string): boolean {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return false; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}

/** The slice of `midnightStore.proofServer` target resolution needs. */
export interface ProofServerPreference extends ZkpaasSettings {
  mode: 'remote' | 'local' | 'zkpaas';
  /** Local proof server for a chain on ledger 8. */
  localUrl: string;
  /**
   * Local proof server for a chain on ledger 9 (mainnet, preprod, Preview). A separate URL
   * rather than a "which ledger is my server" toggle: the two circuit
   * families need two different servers, and keying the choice off the
   * active wallet's network means there is nothing to switch when the user
   * moves between networks. Absent on preferences stored before this field
   * existed; callers fall back to the ledger-9 default.
   */
  localUrlLedger9?: string;
  /**
   * What "local" proves with: a Docker proof server at the URLs above
   * (`docker`, and what an absent value means), Gero Prover, the desktop
   * helper (`helper`, midnightHelperProver.ts), or the prover inside the
   * browser for every proof of a send (`browser`, midnightDeviceProver.ts).
   * All three keep proof inputs on this computer, so none needs a remote
   * prover's consent.
   */
  localEngine?: LocalProvingEngine;
}

export type LocalProvingEngine = 'docker' | 'helper' | 'browser';

/**
 * Networks where the wallet's own SENDS and SWAPS prove with the Local
 * (Docker) proof server only, whatever the stored choice says: Gero Cloud,
 * Arkhia, Gero Prover and the browser prover are not offered for them there.
 * Ledger keys (`midnightLedgerKey`). The Proof Server settings, connected
 * sites' proofs and every other network keep the stored choice.
 */
export const MIDNIGHT_LOCAL_PROVING_ONLY_NETWORKS: readonly string[] = ['preprod'];

export function isLocalProvingOnlyNetwork(network: string | null | undefined): boolean {
  return typeof network === 'string' && MIDNIGHT_LOCAL_PROVING_ONLY_NETWORKS.includes(midnightLedgerKey(network));
}

/**
 * The preference a send or a swap on `network` proves with: the stored one,
 * or on a local-only network (MIDNIGHT_LOCAL_PROVING_ONLY_NETWORKS) the Local
 * Docker proof server, at the stored ledger 9 URL or its default. Passed to
 * walletProverFor / resolveProvingTarget by the send and swap paths only.
 */
export function sendProofServerPreference<T extends { mode: string; localEngine?: LocalProvingEngine; localUrlLedger9?: string }>(
  network: string | null | undefined,
  ps: T,
): T {
  if (!isLocalProvingOnlyNetwork(network)) return ps;
  return { ...ps, mode: 'local', localEngine: 'docker', localUrlLedger9: ps.localUrlLedger9 || DEFAULT_LOCAL_PROOF_SERVER_URL_LEDGER9 };
}

/**
 * The local proof-server URL for the circuit family of `network`'s chain
 * ledger: ledger 8 → `localUrl`, ledger 9 → `localUrlLedger9`. The ledger is
 * what the chain last reported (else the newest), never the network name.
 * Accepts both the wallet `Network` value and a `midnight-<id>` slug.
 */
export function localUrlForNetwork(network: string, ps: Pick<ProofServerPreference, 'localUrl' | 'localUrlLedger9'>): string {
  return isLedger9Network(network) ? (ps.localUrlLedger9 ?? '') : ps.localUrl;
}

/** A proof server the wallet can POST `/prove` + `/check` payloads to. */
export interface ProvingServerTarget {
  kind: 'server';
  /** Which preference produced this target. */
  mode: 'local' | 'zkpaas';
  url: string;
  /** Arkhia gateway auth for zkPaaS; absent for the plain docker server. */
  headers?: Record<string, string>;
  /**
   * Whether the `/health` preflight should treat a 404 as healthy — the
   * Arkhia gateway relays `/prove`/`/check` but has no documented health
   * route (see `checkProofServerHealth`).
   */
  lenientHealth: boolean;
}

/** A stored preference that cannot serve this network right now. */
export interface ProvingUnconfiguredTarget {
  kind: 'unconfigured';
  mode: 'local' | 'zkpaas';
  url: string;
  reason:
    /** zkPaaS selected but no API key and no override URL — nothing to talk to. */
    | 'zkpaas-unconfigured'
    /** Local mode, but no URL is stored for this network's circuit family. */
    | 'local-url-missing'
    /** Local mode, but the stored URL is not on this machine (see isLoopbackProverUrl). */
    | 'local-url-not-loopback';
}

export type ProvingTarget =
  /** Prove remotely through Gero Cloud (mode `remote`). */
  | { kind: 'cloud' }
  | ProvingServerTarget
  | ProvingUnconfiguredTarget;

/**
 * Where the background proves a transaction the wallet built: the user's own
 * proof server (docker or Arkhia zkPaaS), or this device
 * (midnightDeviceProver.ts). Crosses the background message boundary, so the
 * background re-validates it (`parseProvingRequest`).
 */
export type WalletProvingRequest =
  | { url: string; headers?: Record<string, string> }
  | { device: true }
  /** Gero Prover, the desktop helper on this computer (midnightHelperProver.ts). */
  | { helper: true };

export function isDeviceProving(request: WalletProvingRequest): request is { device: true } {
  return 'device' in request && request.device === true;
}

export function isHelperProving(request: WalletProvingRequest): request is { helper: true } {
  return 'helper' in request && request.helper === true;
}

/**
 * Who proves a wallet-built transaction, and so who sees its proof inputs.
 * `device` is the WASM prover in the browser; `helper` is Gero Prover, the
 * desktop app; `local` is the user's Docker proof server. All three are on
 * this computer.
 */
export type WalletProver = 'device' | 'helper' | 'local' | 'zkpaas' | 'cloud';

/** The provers that receive nothing over the network: no consent notice, no remote-prover gate. */
export function isOnThisComputer(prover: WalletProver): boolean {
  return prover === 'device' || prover === 'helper' || prover === 'local';
}

/**
 * Networks whose built-in circuits this device can prove: the ledger 9 key
 * set (generation 10 DUST) is pinned in midnightZkKeys.ts, so a chain on
 * ledger 9 (as last read, else the newest). A chain still on ledger 8 keeps
 * the proof-server paths. The pre-read default (ledger 9) is a preselection
 * only: the background reads the chain again before it builds or proves.
 */
export function canProveOnDevice(network: string): boolean {
  try {
    return isLedger9Network(network) && !!getMidnightEndpoints(network);
  } catch {
    return false;
  }
}

/**
 * The prover a wallet-built send uses. Only Gero Cloud mode changes here: a
 * public (unshielded) send proves its one proof, the DUST fee, on this device,
 * so no secret reaches Gero. A private (shielded) send also needs Zswap
 * proofs, which take 30-70 s on a fast laptop; it stays on Gero Cloud unless
 * `shieldedOnDevice` (the `isMidnightShieldedDeviceProvingEnabled` flag) moves
 * it here too. Local and zkPaaS mean what the user chose, for both kinds;
 * local is Gero Prover, or this device for both kinds, when the user chose
 * that (`localEngine`) and it is offered.
 */
export function walletProverFor(
  network: string,
  ps: Pick<ProofServerPreference, 'mode' | 'localEngine'>,
  kind: 'unshielded' | 'shielded',
  options: {
    shieldedOnDevice?: boolean;
    /**
     * Gero Prover is offered (the `isGeroProverEnabled` flag). Without it a
     * stored `localEngine: 'helper'` reads as the Docker server, which is what
     * "local" meant before the helper existed.
     */
    helper?: boolean;
    /**
     * "In this browser" is offered (the `isMidnightThreadedProvingEnabled`
     * flag). Without it a stored `localEngine: 'browser'` reads as the Docker
     * server too.
     */
    browser?: boolean;
  } = {},
): WalletProver {
  if (ps.mode === 'local') {
    // The helper and the browser prover hold the same pinned ledger 9 keys, so
    // they prove the same chains; a chain still on ledger 8 keeps the Docker server.
    if (options.helper && ps.localEngine === 'helper' && canProveOnDevice(network)) return 'helper';
    // The user chose the browser for every proof, private sends included.
    if (options.browser && ps.localEngine === 'browser' && canProveOnDevice(network)) return 'device';
    return 'local';
  }
  if (ps.mode === 'zkpaas') return 'zkpaas';
  if (canProveOnDevice(network) && (kind === 'unshielded' || options.shieldedOnDevice)) return 'device';
  return 'cloud';
}

/**
 * Map the stored preference to a target. Never throws: callers decide what
 * an `unconfigured` result means for their flow (the send dialogs turn it
 * into the two-action fallback; the connector rejects the request).
 */
export function resolveProvingTarget(network: string, ps: ProofServerPreference): ProvingTarget {
  if (ps.mode === 'local') {
    // The network chooses the server. A missing URL is the only way local
    // mode can be unusable before a health check; a server that is up but
    // for the other ledger simply fails its health/prove and surfaces as
    // "not detected" for THIS network's server, with the matching docker
    // command on the settings page.
    const url = localUrlForNetwork(network, ps);
    if (!url) {
      return { kind: 'unconfigured', mode: 'local', url: '', reason: 'local-url-missing' };
    }
    if (!isLoopbackProverUrl(url)) {
      return { kind: 'unconfigured', mode: 'local', url, reason: 'local-url-not-loopback' };
    }
    return { kind: 'server', mode: 'local', url, lenientHealth: false };
  }
  if (ps.mode === 'zkpaas') {
    const url = resolveZkpaasUrl(network, ps);
    if (!isZkpaasConfigured(ps) || !url) {
      return { kind: 'unconfigured', mode: 'zkpaas', url, reason: 'zkpaas-unconfigured' };
    }
    return { kind: 'server', mode: 'zkpaas', url, headers: buildZkpaasHeaders(ps), lenientHealth: true };
  }
  return { kind: 'cloud' };
}

/** Where a DApp-delegated proof will be generated. */
export interface DappProvingTarget {
  url: string;
  headers?: Record<string, string>;
  /**
   * `default` = the user is on Gero Cloud (mode `remote`), which only
   * proves whole wallet-built transactions (Nexus `/tx/prove-and-submit`)
   * and cannot serve a dapp's per-circuit `/prove` calls — so delegation
   * falls back to the network's default proof-server URL, the same answer
   * `getConfiguration().proverServerUri` already advertises in that mode.
   */
  source: 'local' | 'zkpaas' | 'default' | 'browser';
  /**
   * Only on a `browser` target: whether this build hosts the shielded (Zswap)
   * key set, copied from the offer (`midnightShieldedKeysHosted()` in the
   * worker). Informational: the Zswap routing decision reads the offer itself
   * (midnightDappProving.ts). `url` is empty: nothing is sent anywhere.
   */
  shieldedHosted?: boolean;
}

/**
 * What the browser prover needs to know to take a DApp's proofs, passed by
 * the caller (the worker reads the flags and probes the local server).
 */
export interface DappBrowserProvingOffer {
  /** `isMidnightDappBrowserProvingEnabled`: without it routing is exactly as before. */
  offered: boolean;
  /** "In this browser" is offered (`isMidnightThreadedProvingEnabled`). */
  threadedOffered: boolean;
  /** The result of a health check of the local server; absent when none was made. */
  localServerAnswers?: boolean;
  shieldedHosted: boolean;
}

/**
 * Thrown when the stored preference cannot serve dapp proofs at all
 * (zkPaaS selected without a usable key/endpoint, or a network with no
 * Midnight endpoints). The message is written for the dapp developer /
 * end user who will read it in the dapp's error surface, so it names the
 * fix.
 */
export class DappProvingUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DappProvingUnavailableError';
  }
}

/**
 * Resolve the proof server that will generate proofs delegated by a
 * connected dapp via `getProvingProvider()`.
 *
 * Privacy note: `local` and the `default` fallback never leave the user's
 * machine (both are loopback URLs). `zkpaas` sends the proof preimages (the
 * private inputs the proof hides, which can include key material) to Arkhia,
 * so it requires the user's recorded zkPaaS consent, the same consent the
 * wallet's own sends require; without it the request is refused.
 */
export function resolveDappProvingTarget(
  network: string,
  ps: ProofServerPreference,
  consent: unknown,
  browser?: DappBrowserProvingOffer,
): DappProvingTarget {
  if (browser?.offered && canProveOnDevice(network)) {
    // The user chose the browser under "This computer", or is on Gero Cloud
    // (which cannot serve a DApp's per-circuit proofs) and no local server answers.
    const chosen = ps.mode === 'local' && ps.localEngine === 'browser' && browser.threadedOffered;
    const fallback = ps.mode === 'remote' && browser.localServerAnswers === false;
    if (chosen || fallback) return { url: '', source: 'browser', shieldedHosted: browser.shieldedHosted };
  }
  const target = resolveProvingTarget(network, ps);
  if (target.kind === 'server') {
    if (target.mode === 'zkpaas' && !hasMidnightProvingConsent(consent, 'zkpaas')) {
      throw new DappProvingUnavailableError(
        'GeroWallet has not been allowed to send proving data to Arkhia zkPaaS yet. '
        + "Accept the Arkhia proving notice in GeroWallet's Midnight proof-server settings, or switch to a local proof server.",
      );
    }
    return { url: target.url, headers: target.headers, source: target.mode };
  }
  if (target.kind === 'unconfigured') {
    if (target.reason === 'local-url-not-loopback') {
      throw new DappProvingUnavailableError(
        'GeroWallet\'s local proof server must run on this computer (localhost). '
        + "Change the local proof server URL in GeroWallet's Midnight proof-server settings.",
      );
    }
    if (target.reason === 'local-url-missing') {
      throw new DappProvingUnavailableError(
        `GeroWallet has no local proof server URL for Midnight ${midnightNetworkName(network)} `
        + `(ledger ${midnightLedgerOrNewest(network)}). Set one in GeroWallet's Midnight proof-server settings.`,
      );
    }
    throw new DappProvingUnavailableError(
      'GeroWallet is set to Arkhia zkPaaS proving but no API key is configured. '
      + 'Add your Arkhia API key in GeroWallet\'s Midnight proof-server settings, or switch to a local proof server.',
    );
  }
  const defaultUrl = getMidnightEndpoints(network)?.defaultProofServerUrl;
  if (!defaultUrl) {
    throw new DappProvingUnavailableError(`No Midnight proof server is configured for network ${network}`);
  }
  return { url: defaultUrl, source: 'default' };
}

/**
 * Turn a failed proof-server request into a message that tells the person
 * reading it (in the dapp's UI) what to do next, without leaking anything
 * about the request body. `detail` is the prover client's own error text
 * (HTTP status / network error), never a payload.
 */
export function describeDappProvingFailure(target: DappProvingTarget, detail: string): string {
  if (target.source === 'zkpaas') {
    return `Arkhia zkPaaS could not generate the proof (${detail}). Check the API key in GeroWallet's Midnight proof-server settings.`;
  }
  if (target.source === 'browser') {
    return `GeroWallet could not make the proof in this browser (${detail}). `
      + "Start a local proof server, or pick a proof server in GeroWallet's Midnight settings.";
  }
  const hint = target.source === 'default'
    ? 'Start a local Midnight proof server (docker `midnightntwrk/proof-server`) or pick a proof server in GeroWallet\'s Midnight settings.'
    : 'Make sure the proof server is running, or change it in GeroWallet\'s Midnight settings.';
  return `GeroWallet's proof server at ${target.url} could not generate the proof (${detail}). ${hint}`;
}

/**
 * Why `getProvingProvider()` refused: the resolved proof server did not
 * answer its health check. Written for the dapp's error surface, like
 * {@link describeDappProvingFailure}, and names the fix for each source.
 * The zkPaaS URL can carry the API key in its path, so it is never echoed.
 */
export function describeDappProvingUnreachable(target: DappProvingTarget): string {
  if (target.source === 'zkpaas') {
    return 'Arkhia zkPaaS did not answer, so GeroWallet cannot generate proofs for this site. '
      + "Check the Arkhia API key and endpoint in GeroWallet's Midnight proof-server settings.";
  }
  if (target.source === 'browser') {
    return 'GeroWallet could not start the prover in this browser, so it cannot generate proofs for this site. '
      + "Start a local proof server, or pick a proof server in GeroWallet's Midnight proof-server settings.";
  }
  if (target.source === 'local') {
    return `GeroWallet's local proof server at ${target.url} did not answer. `
      + "Make sure the proof server is running, or change it in GeroWallet's Midnight proof-server settings.";
  }
  return 'GeroWallet is set to prove with Gero Cloud, which only proves transactions the wallet builds itself, '
    + `so it looked for a local proof server at ${target.url} and got no answer. `
    + 'Start a local Midnight proof server (docker `midnightntwrk/proof-server`), '
    + "or choose a local proof server or Arkhia zkPaaS in GeroWallet's Midnight proof-server settings.";
}
