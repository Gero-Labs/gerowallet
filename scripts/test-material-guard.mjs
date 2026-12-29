// The wallet tests and standalone tools can use these sources. Extension builds cannot.
// Check source paths before minification loses them and packaged paths after static copies.
const testMaterial = /(?:^|\/)(?:__fixtures__\/|notify-b0\/|(?:signed-response-vectors\.mjs|signedResponse\.vectors\.json|xprove-vectors\.json|invite-vectors\.json)$)/i;

export function isTestMaterial(id) {
  const path = id.split(/[?#]/, 1)[0].replaceAll('\\', '/');
  return testMaterial.test(path);
}

/** @type {import('vite').Plugin} */
export const excludeTestMaterial = {
  name: 'exclude-test-material',
  apply: 'build',
  generateBundle(_options, bundle) {
    for (const entry of Object.values(bundle)) {
      const sources = entry.type === 'chunk' ? Object.keys(entry.modules) : entry.originalFileNames ?? [];
      const forbidden = sources.find(isTestMaterial);
      if (forbidden) this.error('Test material in ' + entry.fileName + ' from ' + forbidden);
    }
  },
};
