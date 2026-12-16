// Archive tasks return only a success bit and typed results. Error identifiers
// are translated in Vue. Do not instantiate a locale composer inside this worker.
const archive = id => /\/src\/shared\/utils\/archive\.worker\.ts(?:\?|$)/.test(String(id).replaceAll('\\', '/'));

export function archiveWorkerGuard() {
  let active = false;
  return {
    name: 'gero-archive-worker-guard',
    enforce: 'pre',
    buildStart({ input }) {
      active = (typeof input === 'string' ? [input] : Object.values(input ?? {})).some(archive);
    },
    transform(_source, id) {
      if (active && id.replaceAll('\\', '/').endsWith('/src/plugins/i18n.ts')) {
        return { code: 'export default { t: key => key };', map: null };
      }
    },
    generateBundle(_options, bundle) {
      const chunks = Object.values(bundle).filter(part => part.type === 'chunk');
      if (!chunks.some(part => archive(part.facadeModuleId))) return;
      // Check the whole worker graph, including modules loaded only for a
      // password verification. No storage permissions belong in these tasks.
      for (const chunk of chunks) {
        const ids = Object.keys(chunk.modules).map(id => id.replaceAll('\\', '/'));
        if (
          ids.some(id => /\/src\/(?:db\/(?:gero-db|wallet-db)|stores\/|plugins\/i18n\/)|virtual:gero-locale/.test(id))
        ) {
          this.error('Wallet archive worker imported application storage or locale catalogs in ' + chunk.fileName);
        }
        if (/\b(?:chrome|browser)\s*(?:\??\.\s*storage\b|\[\s*['"]storage['"]\s*\])/.test(chunk.code)) {
          this.error('Wallet archive worker references extension storage in ' + chunk.fileName);
        }
      }
    },
  };
}
