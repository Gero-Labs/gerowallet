/**
 * Which ZKIR generation a compiled circuit IR (`.bzkir`) belongs to.
 *
 * A DApp's circuits are proved by `@midnight-ntwrk/zkir-v2` or
 * `@midnightntwrk/zkir-v3`; each refuses the other's IR, so the version is read
 * from the tagged-binary header before anything is loaded. Pure: no WASM.
 *
 * Header: `midnight:ir-source[<tag>]:` followed by the payload. v2 compilers
 * write `v2` (built-in IR) or `v2-generic`; compactc 0.37 writes `v3-generic`.
 */
export type ZkirVersion = 2 | 3;

/** Largest circuit size (k) the wallet proves in the browser for a DApp. */
export const DAPP_BROWSER_MAX_K = 15;

const PREFIX = 'midnight:ir-source[';
const TAGS: ReadonlyMap<string, ZkirVersion> = new Map([
  ['v2', 2],
  ['v2-generic', 2],
  ['v3-generic', 3],
]);
// The longest tag plus its closing `]:`.
const MAX_HEADER = PREFIX.length + 'v2-generic'.length + 2;

export function zkirVersionOf(ir: Uint8Array): ZkirVersion | undefined {
  const head = ir.subarray(0, MAX_HEADER);
  let text = '';
  for (const byte of head) text += String.fromCharCode(byte);
  if (!text.startsWith(PREFIX)) return undefined;
  const end = text.indexOf(']:', PREFIX.length);
  if (end < 0) return undefined;
  return TAGS.get(text.slice(PREFIX.length, end));
}
