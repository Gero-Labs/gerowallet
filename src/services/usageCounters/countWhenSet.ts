import { watch, type WatchSource } from 'vue';

/**
 * Calls `count` when `source` goes from empty to set: once per result, however often the
 * flow writes the result over afterwards. A value already set when this is called is not
 * a new result and is not counted.
 */
export function countWhenSet(source: WatchSource<unknown>, count: () => void): void {
  watch(source, (value, before) => {
    if (value && !before) count();
  });
}
