import { onActivated, onBeforeUnmount, onMounted, ref, type Ref } from 'vue';

/**
 * The min-height that makes `el` reach the bottom of the page's scroll sheet (ContentLayout's
 * `[data-help-scroll]`, else the document). A step page lays its action footer at its own foot
 * (`margin-top: auto`, sticky): with this height the footer sits at the bottom of the window on
 * every step, short or long, so Back and Continue never move when the content above them changes.
 */
export function useFillScroller(el: Ref<HTMLElement | null>): Ref<string | undefined> {
  const minHeight = ref<string | undefined>();

  function measure(): void {
    const node = el.value;
    if (!node) return;
    const sheet = node.closest<HTMLElement>('[data-help-scroll]');
    const top = sheet
      ? node.getBoundingClientRect().top - sheet.getBoundingClientRect().top + sheet.scrollTop
      : node.getBoundingClientRect().top + window.scrollY;
    const height = sheet ? sheet.clientHeight : window.innerHeight;
    minHeight.value = `${Math.max(0, Math.floor(height - top))}px`;
  }

  onMounted(() => {
    measure();
    window.addEventListener('resize', measure);
  });
  // A kept-alive page comes back to a sheet that may have scrolled or resized meanwhile.
  onActivated(measure);
  onBeforeUnmount(() => window.removeEventListener('resize', measure));

  return minHeight;
}
