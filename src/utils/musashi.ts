// Dedicated loopback port forwards for the isolated test cluster. Never send a
// Musashi watch address to the configured production backend or sync gateway.
export const MUSASHI_ENABLED = import.meta.env.DEV && import.meta.env['VITE_MUSASHI_ENABLED'] === 'true';
export const MUSASHI_BACKEND = 'http://127.0.0.1:18081';
export const MUSASHI_SYNC = 'ws://127.0.0.1:18082';
