/**
 * Where a close-out may send everything (GV-91), checked before anything is built:
 * - a key address on the vault's network (base or enterprise, the sheet's own address rules);
 * - or the full address of another vault this wallet accepted;
 * - never this vault's payment script, under any stake part (the funds would stay where they are);
 * - never another script address: the wallet cannot tell a native script from a Plutus one by its
 *   hash, and an output at a Plutus script without a datum can never be spent.
 */
import { Cardano } from '@cardano-sdk/core';
import { readRecipientAddress } from '@/modules/gerovault/spend/buildSpend';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import type { KnownVault } from '@/modules/gerovault/spend/review';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';

export type CloseOutDestinationProblem = 'invalid' | 'wrong_network' | 'own_vault' | 'script';

export type CloseOutDestination =
  | { readonly ok: true; readonly address: string; readonly kind: 'key' | 'other_vault'; readonly vault?: KnownVault }
  | { readonly ok: false; readonly problem: CloseOutDestinationProblem };

export function readCloseOutDestination(
  text: string,
  context: Pick<VaultSpendContext, 'networkId' | 'paymentScriptHash'>,
  knownVaults: readonly KnownVault[],
): CloseOutDestination {
  let address: string;
  try {
    address = readRecipientAddress(text, context);
  } catch (error) {
    const detail = error instanceof VaultSpendError ? (error as { detail?: unknown }).detail : undefined;
    return { ok: false, problem: detail === 'network_mismatch' ? 'wrong_network' : 'invalid' };
  }
  const parsed = Cardano.Address.fromBech32(address);
  const credential = parsed.asBase()?.getPaymentCredential() ?? parsed.asEnterprise()?.getPaymentCredential();
  if (!credential) return { ok: false, problem: 'invalid' };
  if (credential.type === Cardano.CredentialType.KeyHash) return { ok: true, address, kind: 'key' };
  if (String(credential.hash) === context.paymentScriptHash) return { ok: false, problem: 'own_vault' };
  const hex = parsed.toBytes();
  const vault = knownVaults.find(v => v.baseAddressHex === hex);
  return vault ? { ok: true, address, kind: 'other_vault', vault } : { ok: false, problem: 'script' };
}
