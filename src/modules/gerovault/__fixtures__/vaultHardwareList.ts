/**
 * For specs that run a device's vault path before the device is listed in
 * `VAULT_KEY_HARDWARE_WALLET_TYPES`. In the spec:
 *
 *   vi.mock('@/modules/gerovault/vaultHardware', async original =>
 *     (await import('@/modules/gerovault/__fixtures__/vaultHardwareList')).listedVaultHardware(original));
 *
 * then set `vaultHardwareList.types` (null = the shipped list).
 */
import type * as VaultHardware from '@/modules/gerovault/vaultHardware';

export const vaultHardwareList: { types: readonly string[] | null } = { types: null };

export async function listedVaultHardware(original: () => Promise<unknown>): Promise<typeof VaultHardware> {
  const actual = await original() as typeof VaultHardware;
  return {
    ...actual,
    isVaultKeyHardware: (walletType, allowed) =>
      actual.isVaultKeyHardware(walletType, allowed ?? vaultHardwareList.types ?? actual.VAULT_KEY_HARDWARE_WALLET_TYPES),
  };
}
