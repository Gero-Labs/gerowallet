/**
 * A stored look image as something an `<img>` can show: an object URL made from the stored bytes,
 * revoked when the image changes and when the component goes. Bytes that are not WebP are never
 * given a URL (the store refuses them on write; this is the same rule again where they are drawn).
 */
import { getCurrentScope, onScopeDispose, shallowRef, watch, type ShallowRef } from 'vue';
import { isWebp, type VaultLookImage } from './lookRules';

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function useLookImageUrl(image: () => VaultLookImage | undefined): Readonly<ShallowRef<string | undefined>> {
  const url = shallowRef<string | undefined>(undefined);
  let shown: Uint8Array | undefined;
  const revoke = (): void => {
    if (url.value !== undefined) URL.revokeObjectURL(url.value);
    url.value = undefined;
    shown = undefined;
  };
  watch(image, next => {
    // The same picture read again from the store (a list that reloads) keeps its URL: no flicker.
    if (next && shown && url.value !== undefined && sameBytes(next.bytes, shown)) return;
    revoke();
    if (!next || !isWebp(next.bytes) || typeof URL.createObjectURL !== 'function') return;
    shown = next.bytes;
    url.value = URL.createObjectURL(new Blob([next.bytes as BlobPart], { type: 'image/webp' }));
  }, { immediate: true });
  if (getCurrentScope()) onScopeDispose(revoke);
  return url;
}
