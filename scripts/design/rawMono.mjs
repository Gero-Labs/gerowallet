// rawMonoColors: hard-coded white / black / neutral-grey colors that would not
// follow a theme. Counted per occurrence in src/**/*.{vue,scss,css}, minus the
// token definition files (tokens.css, _tokens.scss), where they are the point.
//
// Counted:
//   - rgb()/rgba() of 255 255 255 or 0 0 0, comma or space separated, any alpha
//   - hsl()/hsla() with 0% saturation at 0% or 100% lightness
//   - neutral hex #RGB #RGBA #RRGGBB #RRGGBBAA whose R, G, B differ by <= 8
//   - the CSS keywords white / black as a property value
//   - attributes theme="dark" and color|bg-color|base-color|text-color|icon-color|
//     fill|stroke="white|black" (either quote; bound only with a quoted literal)
//
// Exemption: a line that ENDS with the comment `theme-invariant` is skipped
// (for QR codes and other things that must stay black/white in every theme).
// Write it in the comment form of the file; give the reason after a colon:
//   .qr { background: #fff; } /* theme-invariant: scanners need black on white */
//   // theme-invariant
//   <!-- theme-invariant -->
// The marker must be the last thing on the line.

const MARKER = /theme-invariant(?::(?:(?!\*\/|-->).)*)?\s*(?:\*\/|-->)?\s*$/;
const RGB = /rgba?\(\s*(?:255[\s,]+255[\s,]+255|0[\s,]+0[\s,]+0)\s*[,/)]/gi;
const HSL = /hsla?\(\s*[\d.]+(?:deg)?[\s,]+0%[\s,]+(?:0|100)%/gi;
const HEX = /#([0-9a-f]{3,8})\b/gi;
const KEYWORD = /(?<![\w:-])[a-z-]+:\s*[^;{}]*?(?<![\w-])(?:white|black)(?![\w-])/gi;
// Attributes: literal `name="white"` (either quote) or bound `:name="'white'"`.
// A bound bare identifier (`:color="white"`) is a variable and is not counted.
const NAMES = '(?:bg-color|base-color|text-color|icon-color|color|fill|stroke)';
const LIT = '(?:white|black)';
const PROP = new RegExp(
  `(?<![\\w:-])(?:${NAMES}=(?:"${LIT}"|'${LIT}')|:${NAMES}=(?:"'${LIT}'"|'"${LIT}"'))` +
    `|(?<![\\w:-])(?:theme=(?:"dark"|'dark')|:theme=(?:"'dark'"|'"dark"'))`,
  'gi'
);

function neutralHex(digits) {
  const n = digits.length;
  if (n !== 3 && n !== 4 && n !== 6 && n !== 8) return false;
  const step = n <= 4 ? 1 : 2;
  const ch = [0, 1, 2].map((i) => {
    const s = digits.slice(i * step, i * step + step);
    return parseInt(step === 1 ? s + s : s, 16);
  });
  return Math.max(...ch) - Math.min(...ch) <= 8;
}

export function countRawMono(text) {
  let count = 0;
  for (const line of text.split('\n')) {
    if (MARKER.test(line)) continue;
    count += (line.match(RGB) || []).length;
    count += (line.match(HSL) || []).length;
    for (const m of line.matchAll(HEX)) if (neutralHex(m[1])) count++;
    count += (line.match(KEYWORD) || []).length;
    count += (line.match(PROP) || []).length;
  }
  return count;
}
