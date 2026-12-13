/** The swap widget's name for one of our locale keys. The widget (`src/vendor/gero-swap`) renders its own
 *  copy and ships English, German and Spanish; it takes our keys as they are and reads 'us' as English. A
 *  language is added here only once a vendored build carries it. Until then the Swap page reads in English
 *  for that language, said here rather than left to the widget's own fallback. Japanese is in that state:
 *  `localeWiring.spec.ts` names it and fails if a new language is forgotten. */
export const swapWidgetLocale = (locale: string): string => (locale === 'de' || locale === 'es' ? locale : 'us');
