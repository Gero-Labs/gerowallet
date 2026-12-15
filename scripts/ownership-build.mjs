// Wallet-owned CPU worker entry. Review any change before updating this pin
// and runtimeIntegrity.ts. Both the build and the standalone ZIP gate use it.
export const OWNERSHIP_GUARD_SHA256 = 'e6b0ca7fed522f61b3278f8ae6ee9194222b1c1bf28d241d611333cdc6080df9';

// Build availability only. Each account must still opt in.
// Keep the same defaults for Vite, the MV3 manifest and the independent ZIP check.
// Explicit overrides (including an empty value) still use the exact 'true' gate.
export function ownershipBuildEnv(env = {}) {
  return {
    VITE_OWNERSHIP_ENABLED: env.VITE_OWNERSHIP_ENABLED ?? 'true',
    VITE_OWNERSHIP_PARALLEL: env.VITE_OWNERSHIP_PARALLEL ?? '0',
  };
}
