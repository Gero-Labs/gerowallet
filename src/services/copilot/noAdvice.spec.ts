// Guards the feed's no-financial-advice rule and i18n integrity. The scan is STRUCTURAL:
// it derives the narration set from the i18n files themselves (every `copilot.feed.*`
// key that is not feed chrome), so a new narration template can never dodge the scan by
// simply not being added to NARRATION_TEXT_KEYS. Checks:
//  1. Forbidden-token scan over every narration string in EN, DE, ES and JA.
//  2. Registry match: the i18n narration set === NARRATION_TEXT_KEYS (both directions),
//     so emit-without-register and register-without-string are both caught.
//  3. Coverage: every narration key exists (non-empty) in every language.
//  4. Parity: every wizard/vibe/category/settings key exists in every language.
import { describe, it, expect } from 'vitest';
import us from '@/plugins/i18n/us';
import de from '@/plugins/i18n/de';
import es from '@/plugins/i18n/es';
import jp from '@/plugins/i18n/jp';
import { NARRATION_TEXT_KEYS } from './narrator';

const EN = us as unknown as Record<string, string>;
const DE = de as unknown as Record<string, string>;
const ES = es as unknown as Record<string, string>;
const JA = jp as unknown as Record<string, string>;

// `copilot.feed.*` keys that are UI chrome, not agent narration. Chrome copy may
// reference advice in order to negate it (the disclaimer), so it is out of scan scope.
const FEED_CHROME_KEYS = new Set([
  'copilot.feed.empty',
  'copilot.feed.refresh',
  'copilot.feed.clear',
  'copilot.feed.disclaimer',
]);

// Every `copilot.feed.*` key in EN that is not chrome == an agent narration template.
const narrationKeys = Object.keys(EN).filter(
  (k) => k.startsWith('copilot.feed.') && !FEED_CHROME_KEYS.has(k),
);

// Forbidden vocabulary (design spec section 6 + smart-money/copy-trade extensions).
const EN_FORBIDDEN: RegExp[] = [
  /\bbuy\b/i, /\bsell\b/i, /\bhold\b/i, /\bape\b/i, /\bexit\b/i, /get in/i, /get out/i,
  /\bshould\b/i, /shouldn['’]?t/i, /\bwill\b/i, /won['’]?t/i, /\bmoon\b/i, /\bdump\b/i,
  /\bpump\b/i, /\brug\b/i, /\bzero\b/i, /\b\d+x\b/i, /\btarget\b/i, /good for (you|your)/i,
  /\bsuitable\b/i, /right for you/i, /recommend/i, /\bhurry\b/i, /last chance/i,
  /don['’]?t miss/i, /now!/i,
  // smart-money / copy-trading slide
  /\bfollow\b/i, /\bcopy\b/i, /smart money/i, /whale alert/i, /top trader/i, /\bprofitable\b/i,
];

const DE_FORBIDDEN: RegExp[] = [
  /kaufen/i, /\bkauf\b/i, /verkaufen/i, /verkauf/i, /halten/i, /sollst/i, /solltest/i,
  /wirst/i, /\braus\b/i, /aussteig/i, /einsteig/i, /\brein\b/i, /\bmond\b/i, /\bnull\b/i,
  /\bziel\b/i, /\bpump\b/i, /\bdump\b/i, /geeignet/i, /passt zu deinem/i, /empfehl/i,
  /jetzt zugreifen/i, /beeil/i, /letzte chance/i, /verpass/i,
  // smart-money / copy-trading slide
  /folg/i, /kopier/i, /nachkauf/i,
];

// JS `\b` only knows ASCII word characters, so `compró\b` can never match
// "compró": to it the ó is not part of the word. Spanish patterns get
// Unicode-aware edges instead: `word()` for a whole word, `stem()` for a prefix.
const EDGE_BEFORE = '(?<![\\p{L}\\p{N}])';
const EDGE_AFTER = '(?![\\p{L}\\p{N}])';
const word = (src: string) => new RegExp(`${EDGE_BEFORE}(?:${src})${EDGE_AFTER}`, 'iu');
const stem = (src: string) => new RegExp(`${EDGE_BEFORE}(?:${src})`, 'iu');

// Neither helper works for a language written without spaces. In Japanese the
// character before a term is nearly always another letter (the を in
// この銘柄を購入すべきです, "you should buy this token"), so the edge before the term
// never holds: `word('購入')` and `stem('購入')` both pass that sentence. A Japanese
// list writes every term with `anywhere()`, a Latin one left in the text included
// (`word('pump')` misses ADAをpumpする). Without edges nothing keeps a term out of a
// longer, neutral word either: 買 (buy) is also in 売買高 (trading volume). Such a
// word is excluded by name with a lookaround, as the Spanish list does for
// "sigue a la baja". The list's own test must hold both kinds of sentence.
const anywhere = (src: string) => new RegExp(src, 'iu');

// Spanish future tense is morphological, so "will" is covered by a future-tense
// ending pattern and the "va a + infinitive" periphrasis rather than one token. Whole words, not bare
// stems, wherever a stem is also an everyday word: `venta` starts "ventana"
// (window) and "ventaja", `sigu` starts "siguiente", and "sigue" alone also means
// "keeps going" ("el precio sigue bajando"), so "follow" is matched only as
// "follow someone" (sigue a, síguelos). Bare "debe" is left out: "se debe a"
// (is due to) is neutral narration.
const ES_FORBIDDEN: RegExp[] = [
  word('compr(a|ar|as|an|e|en|es|ó|aste)'), word('vend(e|er|es|en|a|as|an|ió|iste)'), word('ventas?'),
  word('mant[eé]n(er|ga|gas)?'), word('hold(ea|ear|eando|eo)|hodl(ea|ear)?'),
  word('deber[ií](a|as|an|amos)'), word('debes'), word('va(s|n)? a \\p{L}+(ar|er|ir)'), word('subir[aá]n?'),
  // Any future-tense verb (the English list bans "will" outright): infinitive +
  // -á/-án/-ás/-é/-emos, plus the irregular -drá/-brá/-rrá stems (tendrá,
  // habrá, querrá). Accented endings only, so "extremos" never matches.
  word('\\p{L}+(ar|er|ir|dr|br|rr)(á|án|ás|é|emos)'),
  word('bajar[aá]n?'), word('entr(ar|en)|entra ya'), word('sal(ir|gan|te)|sal ya'), word('luna'), word('pump'), word('dump'),
  word('rug'), word('cero'), word('\\d+x'), word('objetivo'), /adecuad/iu, word('para ti'),
  /recomend/iu, /ap[uú]rate/iu, word('prisa'), /[uú]ltima oportunidad/iu, /no te (lo )?pierdas/iu,
  /ahora!/iu,
  // smart-money / copy-trading slide
  word('(sigue|siguen|seguir|siguiendo) a(?! la (baja|alza))'), word('s[ií]gue(me|nos|los|las|lo|la)'), stem('copi'),
  /dinero inteligente/iu, /smart money/iu, /ballena/iu, stem('top trader'), /mejor(es)? trader/iu, /rentable/iu,
];

// Japanese (the shared glossary's list). Every term is matched `anywhere()`: see the
// note above. The terms are whole inflected stems (買い, 買う, 買っ), never a bare kanji, so
// neutral compounds such as 売買高 stay out without a lookaround. Two need one: a number
// followed by 倍 is a multiple ("10倍"), while 「約{mult}倍」 carries a placeholder and
// states a measured ratio; and "moon" is hype unless it is MoonPay.
const JA_FORBIDDEN: RegExp[] = [
  '買い', '買う', '買っ', '購入', '売り', '売る', '売っ', '売却', 'ホールド', 'ガチホ', '保有し続け',
  '参入', '飛びつ', '乗り遅れ', '撤退', '手放', '利確', '損切り',
  'べき', 'した方がいい', 'したほうがいい', 'おすすめ', 'お勧め', 'オススメ', '推奨', '向いてい', '適してい', 'ぴったり',
  'でしょう', 'はずです', '見込み', '予想', '目標価格', 'ターゲット',
  'ムーン', '爆上げ', 'パンプ', 'ダンプ', 'ラグプル', '無価値', 'ゼロに', '\\d+倍',
  '急いで', 'お急ぎ', 'ラストチャンス', '最後のチャンス', '見逃', '今すぐ', '今が',
  // smart-money / copy-trading slide
  'フォロー', '真似', 'コピー', 'スマートマネー', 'クジラ', '大口', 'トップトレーダー', '儲か', '稼げ',
  // English slang left in Japanese copy, with no word edge to rely on
  'pump', 'dump', 'moon(?!pay)', '\\d+x(?![a-z0-9])',
].map(anywhere);

const NEW_COPY_PREFIXES = [
  'copilot.onboarding.',
  'copilot.vibe.',
  'copilot.category.',
  'copilot.settings.',
];

describe('feed no-advice rule (every narration string, every language)', () => {
  it('finds a non-trivial narration set', () => {
    expect(narrationKeys.length).toBeGreaterThanOrEqual(NARRATION_TEXT_KEYS.length);
  });

  it('no English narration string contains a forbidden advice/prediction token', () => {
    for (const key of narrationKeys) {
      const v = EN[key];
      expect(typeof v, `missing EN narration key ${key}`).toBe('string');
      for (const re of EN_FORBIDDEN) {
        expect(re.test(v), `EN ${key} matched forbidden ${re}: "${v}"`).toBe(false);
      }
    }
  });

  it('no German narration string contains a forbidden advice/prediction token', () => {
    for (const key of narrationKeys) {
      const v = DE[key];
      expect(typeof v, `missing DE narration key ${key}`).toBe('string');
      for (const re of DE_FORBIDDEN) {
        expect(re.test(v), `DE ${key} matched forbidden ${re}: "${v}"`).toBe(false);
      }
    }
  });

  it('the Spanish list matches accented forms and respects word edges', () => {
    const matches = (s: string) => ES_FORBIDDEN.some((re) => re.test(s));
    for (const s of [
      'alguien compró ADA', 'vendió todo', '{ticker} subirá pronto', 'bajará mañana', 'mantén tus tokens',
      'es tu última oportunidad', 'ADA debería subir', 'entra ya', 'salgan antes', 'holdea tus tokens',
      'sigue a los mejores', 'síguelos', 'ADA caerá pronto', '{ticker} se disparará', 'habrá un rally',
      'va a subir', 'van a caer',
    ]) {
      expect(matches(s), s).toBe(true);
    }
    for (const s of [
      'comprobar el saldo', 'un vendedor', 'mantenimiento de la red', 'en la ventana de 24h',
      'una ventaja clara', 'la siguiente época', 'el precio sigue bajando', 'la subida se debe a más volumen',
      '{ticker} entra en el top 10', 'la recompensa va a tu billetera', '{ticker} sigue a la baja',
      'movimientos extremos', 'está en tu billetera',
    ]) {
      expect(matches(s), s).toBe(false);
    }
  });

  it('a term in a language written without spaces is matched inside the sentence', () => {
    const advice = 'この銘柄を購入すべきです';
    expect(word('購入').test(advice)).toBe(false);
    expect(stem('購入').test(advice)).toBe(false);
    expect(anywhere('購入').test(advice)).toBe(true);
    expect(word('pump').test('ADAをpumpする')).toBe(false);
    expect(anywhere('pump').test('ADAをpumpする')).toBe(true);
    // No edges, so no protection: the neutral word is excluded by name.
    expect(anywhere('買').test('売買高が増えています')).toBe(true);
    expect(anywhere('(?<!売)買').test('売買高が増えています')).toBe(false);
    expect(anywhere('(?<!売)買').test('今すぐ買うべきです')).toBe(true);
  });

  it('the Japanese list matches inside a sentence and leaves neutral narration alone', () => {
    const matches = (s: string) => JA_FORBIDDEN.some((re) => re.test(s));
    for (const s of [
      'この銘柄を購入すべきです', '今すぐ買うべきです', '{ticker}は10倍になります', 'ADAをpumpする', '売却を推奨します',
      'クジラが動きました', '{ticker}は上がるでしょう', '乗り遅れないでください', 'トップトレーダーをフォロー', '利確のタイミングです',
      '{ticker}がMoonしています', '保有し続けてください',
    ]) {
      expect(matches(s), s).toBe(true);
    }
    for (const s of [
      '{ticker}は{pct}%上昇しています（{window}）。保有中のトークンです。', '{ticker}の出来高が増えています。週平均の約{mult}倍です。',
      'ウォッチリストの{ticker}は{pct}%下落しています（{window}）。', '売買高が増えています', 'MoonPayの手数料が変わりました',
    ]) {
      expect(matches(s), s).toBe(false);
    }
  });

  it('no Japanese narration string contains a forbidden advice/prediction token', () => {
    for (const key of narrationKeys) {
      const v = JA[key];
      expect(typeof v, `missing JA narration key ${key}`).toBe('string');
      // Latin slang survives translation, so the English list runs here too.
      for (const re of [...JA_FORBIDDEN, ...EN_FORBIDDEN]) {
        expect(re.test(v), `JA ${key} matched forbidden ${re}: "${v}"`).toBe(false);
      }
    }
  });

  it('no Spanish narration string contains a forbidden advice/prediction token', () => {
    for (const key of narrationKeys) {
      const v = ES[key];
      expect(typeof v, `missing ES narration key ${key}`).toBe('string');
      // English slang (moon, ape, whale alert, copy) often stays untranslated in
      // Spanish copy, so the English list runs over Spanish narration too.
      for (const re of [...ES_FORBIDDEN, ...EN_FORBIDDEN]) {
        expect(re.test(v), `ES ${key} matched forbidden ${re}: "${v}"`).toBe(false);
      }
    }
  });
});

describe('feed i18n integrity', () => {
  it('the i18n narration set exactly matches NARRATION_TEXT_KEYS (no emit-without-register)', () => {
    expect([...narrationKeys].sort()).toEqual([...NARRATION_TEXT_KEYS].sort());
  });

  it('every narration key exists and is non-empty in every language', () => {
    for (const key of NARRATION_TEXT_KEYS) {
      expect(EN[key], `EN ${key}`).toBeTruthy();
      expect(DE[key], `DE ${key}`).toBeTruthy();
      expect(ES[key], `ES ${key}`).toBeTruthy();
      expect(JA[key], `JA ${key}`).toBeTruthy();
    }
  });

  it('wizard/vibe/category/settings copy has full EN<->DE<->ES<->JA parity', () => {
    const keysOf = (dict: Record<string, string>) => Object.keys(dict).filter((k) => NEW_COPY_PREFIXES.some((p) => k.startsWith(p))).sort();
    const enKeys = keysOf(EN);
    expect(enKeys.length).toBeGreaterThan(0);
    expect(keysOf(DE)).toEqual(enKeys);
    expect(keysOf(ES)).toEqual(enKeys);
    expect(keysOf(JA)).toEqual(enKeys);
  });
});
