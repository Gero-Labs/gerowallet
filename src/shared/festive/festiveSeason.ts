import { featureFlagsStore } from '@/stores/featureFlagsStore';

/** The holiday look runs from 1 December to 6 January, in the user's own time zone. */
export function isFestiveSeason(now: Date): boolean {
  const month = now.getMonth();
  return month === 11 || (month === 0 && now.getDate() <= 6);
}

/**
 * Whether this page wears the holiday look (the hat on the Gero mark, the snowfall): in season, with
 * `isFestiveLookEnabled` on. Read it in a computed: the flag arrives after mount. Never in a
 * scripted browser: the e2e visual gate compares screens byte for byte, and neither a date nor a
 * random flake may change them.
 */
export function showFestiveLook(now: Date = new Date()): boolean {
  return featureFlagsStore.isFestiveLookEnabled() && isFestiveSeason(now) && navigator.webdriver !== true;
}
