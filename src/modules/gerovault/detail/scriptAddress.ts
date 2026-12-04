/**
 * Whether a destination is locked by a script, and by which: the first question of the deposit
 * guard (`depositGuard.ts`), since only such an address can be a vault's. Light on purpose: the
 * wallet's own Send screens import it, and the vault library loads only when this says yes.
 */
import { Cardano } from '@cardano-sdk/core';

/** An address's payment credential (as `keyCreds.paymentCredential`, read here so this file stays light). */
function paymentCredential(address: string): Cardano.Credential | undefined {
  try {
    return Cardano.Address.fromString(address)?.getProps().paymentPart;
  } catch {
    return undefined;
  }
}

/** The lowercase payment script hash of an address locked by a script, else undefined (key, Byron, unparseable). */
export function paymentScriptHashOf(address: string | null | undefined): string | undefined {
  if (typeof address !== 'string' || address.trim() === '') return undefined;
  const credential = paymentCredential(address.trim());
  if (!credential) return undefined;
  return credential.type === Cardano.CredentialType.ScriptHash ? credential.hash.toLowerCase() : undefined;
}

/** The lowercase stake script hash of a base address whose stake part is a script, else undefined (enterprise, pointer, key stake). */
export function stakeScriptHashOf(address: string | null | undefined): string | undefined {
  if (typeof address !== 'string' || address.trim() === '') return undefined;
  try {
    const stake = Cardano.Address.fromString(address.trim())?.getProps().delegationPart;
    return stake?.type === Cardano.CredentialType.ScriptHash ? stake.hash.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/** Whether any of the addresses is locked by a script: only those can be a vault's. */
export function anyScriptAddress(addresses: Iterable<string | null | undefined>): boolean {
  for (const address of addresses) if (paymentScriptHashOf(address) !== undefined) return true;
  return false;
}
