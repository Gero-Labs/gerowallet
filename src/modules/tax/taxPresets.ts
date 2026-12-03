/**
 * The countries Nexus has presets for (the add-on's "Country presets" table) and the tax years a
 * vault can ask about. A preset is only a default window, currency and time zone: it is not a
 * statement of any country's rules, here or in Nexus. Pure.
 */

export interface TaxCountry {
  /** ISO 3166, as Nexus takes it. */
  readonly code: string;
  readonly currency: string;
  /** The month (1-12) and day the tax year starts. */
  readonly startMonth: number;
  readonly startDay: number;
  readonly timezone: string;
}

export const TAX_COUNTRIES: readonly TaxCountry[] = [
  { code: 'US', currency: 'USD', startMonth: 1, startDay: 1, timezone: 'America/New_York' },
  { code: 'GB', currency: 'GBP', startMonth: 4, startDay: 6, timezone: 'Europe/London' },
  { code: 'DE', currency: 'EUR', startMonth: 1, startDay: 1, timezone: 'Europe/Berlin' },
  { code: 'FR', currency: 'EUR', startMonth: 1, startDay: 1, timezone: 'Europe/Paris' },
  { code: 'ES', currency: 'EUR', startMonth: 1, startDay: 1, timezone: 'Europe/Madrid' },
  { code: 'IT', currency: 'EUR', startMonth: 1, startDay: 1, timezone: 'Europe/Rome' },
  { code: 'NL', currency: 'EUR', startMonth: 1, startDay: 1, timezone: 'Europe/Amsterdam' },
  { code: 'AT', currency: 'EUR', startMonth: 1, startDay: 1, timezone: 'Europe/Vienna' },
  { code: 'PT', currency: 'EUR', startMonth: 1, startDay: 1, timezone: 'Europe/Lisbon' },
  { code: 'IE', currency: 'EUR', startMonth: 1, startDay: 1, timezone: 'Europe/Dublin' },
  { code: 'BE', currency: 'EUR', startMonth: 1, startDay: 1, timezone: 'Europe/Brussels' },
  { code: 'FI', currency: 'EUR', startMonth: 1, startDay: 1, timezone: 'Europe/Helsinki' },
  { code: 'CA', currency: 'CAD', startMonth: 1, startDay: 1, timezone: 'America/Toronto' },
  { code: 'AU', currency: 'AUD', startMonth: 7, startDay: 1, timezone: 'Australia/Sydney' },
  { code: 'CH', currency: 'CHF', startMonth: 1, startDay: 1, timezone: 'Europe/Zurich' },
  { code: 'JP', currency: 'JPY', startMonth: 1, startDay: 1, timezone: 'Asia/Tokyo' },
];

/** No country: the calendar year in UTC, in the currency chosen. */
export const OTHER_COUNTRY = 'OTHER';

/** Currencies Nexus can value in (USD and ones the European Central Bank publishes) that the presets use. */
export const TAX_CURRENCIES: readonly string[] = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'CHF', 'JPY'];

/** Nexus takes tax years from 2017. */
export const FIRST_TAX_YEAR = 2017;

export function taxCountry(code: string): TaxCountry | undefined {
  return TAX_COUNTRIES.find(c => c.code === code);
}

/** The default currency of a country, USD without one. */
export function defaultCurrency(code: string): string {
  return taxCountry(code)?.currency ?? 'USD';
}

/** Year, month and day of a moment in a time zone (UTC when the zone is unknown). */
function localDate(now: number, timezone: string): { year: number; month: number; day: number } {
  const parts = (zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(new Date(now));
  let list: Intl.DateTimeFormatPart[];
  try {
    list = parts(timezone);
  } catch {
    list = parts('UTC');
  }
  const get = (type: string): number => Number(list.find(p => p.type === type)?.value);
  return { year: get('year'), month: get('month'), day: get('day') };
}

/** The year whose tax year is running at `now` in the country's own time zone, as Nexus numbers it (the year it starts in). */
export function currentTaxYear(code: string, now: number): number {
  const country = taxCountry(code);
  const today = localDate(now, country?.timezone ?? 'UTC');
  if (!country) return today.year;
  const started = today.month > country.startMonth || (today.month === country.startMonth && today.day >= country.startDay);
  return started ? today.year : today.year - 1;
}

/** Whether the country's tax year spans two calendar years (named "2025–26"). */
export function spansTwoYears(code: string): boolean {
  const country = taxCountry(code);
  return !!country && (country.startMonth !== 1 || country.startDay !== 1);
}

/** The years to offer, newest first: the running one, then each back to 2017. */
export function taxYears(code: string, now: number): number[] {
  const years: number[] = [];
  for (let y = currentTaxYear(code, now); y >= FIRST_TAX_YEAR; y--) years.push(y);
  return years;
}

/** "2025–26" for a year that spans two, else "2025". */
export function taxYearName(code: string, year: number): string {
  return spansTwoYears(code) ? `${year}–${String((year + 1) % 100).padStart(2, '0')}` : String(year);
}

/**
 * The window to ask Nexus for. With a country, its preset and the year; without, the calendar year
 * in UTC. The currency is sent only when it is not the country's own.
 */
export function taxWindowParams(code: string, year: number, currency: string): Record<string, string> {
  if (taxCountry(code)) {
    return { country: code, taxYear: String(year), ...(currency !== defaultCurrency(code) ? { currency } : {}) };
  }
  return { from: `${year}-01-01`, to: `${year}-12-31`, timezone: 'UTC', currency };
}
