declare global {
  interface ImportMetaEnv {
    readonly DEV_OWNERSHIP_WORKER?: string;
    readonly VITE_OWNERSHIP_ENABLED?: string;
    readonly VITE_OWNERSHIP_NATIVE?: string;
  }
}

// Release gates are independent of per-wallet consent. A stored preference
// or a dashboard message can never turn on a method omitted from the build.
export const OWNERSHIP_ENABLED = import.meta.env.VITE_OWNERSHIP_ENABLED === 'true';
export const NATIVE_OWNERSHIP_ENABLED = OWNERSHIP_ENABLED && import.meta.env.VITE_OWNERSHIP_NATIVE === 'true';
