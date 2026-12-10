declare global {
  interface ImportMetaEnv {
    readonly DEV_OWNERSHIP_WORKER?: string;
    readonly VITE_OWNERSHIP_ENABLED?: string;
  }
}

// The release gate is independent of per-wallet consent. A stored preference
// or a dashboard message can never turn on an ownership check omitted from the build.
export const OWNERSHIP_ENABLED = import.meta.env.VITE_OWNERSHIP_ENABLED === 'true';
