// What a stored wallet link means, for the worker and the pages alike (no store, no chrome APIs).
// One link to gero-sync serves two things: alerts for the wallet, and the GeroVault directory
// (cosigners can invite the wallet by address). A link made for invitations alone has `alerts: false`
// and is muted on this device, so it never alerts.

interface LinkFields {
  readonly registeredAt: number | null;
  readonly alerts?: boolean;
}

/** This wallet alerts on this device: its link exists and is not one kept only for vault invitations. */
export function alertsOn(w: LinkFields | null | undefined): boolean {
  return !!w && w.registeredAt !== null && w.alerts !== false;
}

/** Cosigners can invite this wallet by address: gero-sync's directory lists every device linked to it. */
export function findableOn(w: LinkFields | null | undefined): boolean {
  return !!w && w.registeredAt !== null;
}
