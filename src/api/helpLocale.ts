/** The help backend's name for one of our locale keys. A list of its own, not `localeTag()`: the names are
 *  the backend's (its Spanish is 'es-ES'), and a language is added only once the backend accepts it. Until
 *  then its help is asked for in English (the backend answers an unknown name with 400, so sending
 *  'ja-JP' would fail every help request) and `helpReadsInEnglish()` tells the reader to say so. Japanese
 *  is in that state: `localeWiring.spec.ts` names it and fails if it is forgotten.
 *
 *  In a file of its own, without the HTTP client, so that code which only formats (`helpFormat.ts`)
 *  can read it without loading `help.api.ts`. */
export const helpLocale = (locale: string): string => locale === 'de' ? 'de-DE' : locale === 'es' ? 'es-ES' : 'en-US';
