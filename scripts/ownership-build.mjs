// Build availability only. Each account must still opt in.
// Keep the same defaults for Vite, the MV3 manifest and the independent ZIP check.
// Explicit overrides (including an empty value) still use the exact 'true' gate.
export function ownershipBuildEnv(env = {}) {
  return {
    VITE_OWNERSHIP_ENABLED: env.VITE_OWNERSHIP_ENABLED ?? 'true',
    VITE_OWNERSHIP_PARALLEL: env.VITE_OWNERSHIP_PARALLEL ?? '0',
  };
}
