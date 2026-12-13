/**
 * The seam to the builder of maintenance updates. A `maintenance` request, and the committee
 * handover that rides with a `propose-owners` request, are ledger `MaintenanceUpdate`s. A request
 * file does NOT carry the update's bytes: it carries what the update does (the body), the contract
 * and the committee counter, and every device rebuilds the update from them with the vault's
 * pinned build, then signs that update's `dataToSign`.
 *
 * Why no bytes: ledger-v9 gives `MaintenanceUpdate` no serialization of its own, so the only byte
 * form is a whole unproven transaction around it. An update that re-inserts every verifier key of
 * a build took 94% of the size a request file may have (`MIDNIGHT_FILE_MAX_BYTES.request`), and
 * the bytes add nothing: two builds of the same update differ in their carrier bytes (fresh
 * binding randomness) and agree on the update and on `dataToSign`.
 *
 * The requests part makes every check on what the update says. Building it needs
 * `@midnightntwrk/ledger-v9` (WebAssembly) and the pinned verifier keys, which is the maintenance
 * piece's (`src/chains/midnight/vault/maintenance/`, `midnightLedgerMaintenanceRebuilder`).
 * `createMidnightVaultRequests` requires a rebuilder, so no review can skip the update.
 */
import type { Hex32, MidnightMaintenanceBody, MidnightOwnerSetBody, MidnightRequestFile, MidnightVaultNetwork } from '@/modules/gerovault/midnight/contracts';

/** Everything a device needs to rebuild one maintenance update: nothing else decides it. */
export interface MidnightMaintenanceSpec {
  readonly network: MidnightVaultNetwork;
  readonly contract: Hex32;
  /** The vault's pinned build: an inserted verifier key is that build's own key for the circuit. */
  readonly build: string;
  /**
   * The committee counter the update is valid against, decimal: the one on chain when it applies.
   * Applying it raises the chain's counter by one, and a committee it installs carries that next
   * value.
   */
  readonly counter: string;
  /** What the update does: its inserts and removals in the contract's circuit order, and the committee it installs. */
  readonly body: MidnightMaintenanceBody;
}

/** What a built `MaintenanceUpdate` says, read back from the ledger's own object. */
export interface MidnightDecodedMaintenance {
  /** The contract the update is for (`MaintenanceUpdate.address`). */
  readonly contract: Hex32;
  /** The committee counter it is valid against (`MaintenanceUpdate.counter`), decimal. */
  readonly counter: string;
  /** Its inserts (each verifier key named by circuit and SHA-256), removals and authority change. */
  readonly body: MidnightMaintenanceBody;
  /** The bytes the committee signs (`MidnightUpgradeApproval`). */
  readonly dataToSign: Uint8Array;
}

export interface MidnightMaintenanceRebuilder {
  /**
   * The update `spec` describes, built with the pinned build's keys and read back, or undefined
   * when no update of the narrow cases can be built from it. Never throws. The requests part
   * compares what comes back with the spec, so a rebuilder cannot answer for another update.
   */
  rebuild(spec: MidnightMaintenanceSpec): Promise<MidnightDecodedMaintenance | undefined>;
}

/** The committee an owner set holds: its upgrade keys, in slot order, at its threshold. */
export function ownerSetCommittee(set: MidnightOwnerSetBody): { readonly keys: readonly string[]; readonly threshold: number } {
  return { keys: set.owners.filter(owner => owner !== null).map(owner => owner!.upgradeKey), threshold: set.threshold };
}

/** The body of the committee handover of an owner change: nothing but the new owners' committee. */
export function committeeHandoverBody(owners: MidnightOwnerSetBody): MidnightMaintenanceBody {
  return { inserts: [], removals: [], authority: ownerSetCommittee(owners) };
}

/**
 * The update a request file stands for, or undefined when it stands for none:
 * - `maintenance`: its body, at the counter the request signs (`nonce`);
 * - `propose-owners`: the committee handover to the proposed owners, at the committee counter the
 *   file names (`maintenance.counter`).
 * Whoever signs, checks an approval or submits rebuilds from exactly this.
 */
export function midnightRequestMaintenanceSpec(file: MidnightRequestFile): MidnightMaintenanceSpec | undefined {
  const base = { network: file.network, contract: file.contract, build: file.build };
  if (file.kind === 'maintenance') return { ...base, counter: file.nonce, body: file.body };
  if (file.kind === 'propose-owners' && file.maintenance) return { ...base, counter: file.maintenance.counter, body: committeeHandoverBody(file.body) };
  return undefined;
}

/** Whether two bodies describe the same update: same inserts, removals and committee, in the same order. */
export function sameMaintenanceBody(a: MidnightMaintenanceBody, b: MidnightMaintenanceBody): boolean {
  const canonical = (m: MidnightMaintenanceBody) => JSON.stringify({
    inserts: m.inserts.map(i => [i.circuit, i.verifierKeySha256]),
    removals: [...m.removals],
    authority: m.authority === null ? null : [[...m.authority.keys], m.authority.threshold],
  });
  return canonical(a) === canonical(b);
}
