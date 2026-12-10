// rawMonoColors: hard-coded white / black / neutral-grey colors that would not
// follow a theme. Counted per occurrence in src/**/*.{vue,scss,css}, minus the
// token definition files (tokens.css, _tokens.scss), where they are the point.
//
// Counted:
//   - rgba(255,255,255,...) and rgba(0,0,0,...) in any spacing
//   - neutral hex #RGB #RGBA #RRGGBB #RRGGBBAA whose R, G, B differ by <= 8
//   - the CSS keywords white / black as a property value
//   - Vuetify props theme="dark", color|bg-color|base-color="white|black"
//
// Exemption: a line that ENDS with the comment `theme-invariant` is skipped
// (for QR codes and other things that must stay black/white in every theme).
// Write it in the comment form of the file; give the reason after a colon:
//   .qr { background: #fff; } /* theme-invariant: scanners need black on white */
//   // theme-invariant
//   <!-- theme-invariant -->
// The marker must be the last thing on the line.

const MARKER = /theme-invariant(?::(?:(?!\*\/|-->).)*)?\s*(?:\*\/|-->)?\s*$/;
const RGBA = /rgba\(\s*(?:255\s*,\s*255\s*,\s*255|0\s*,\s*0\s*,\s*0)\s*,/gi;
const HEX = /#([0-9a-f]{3,8})\b/gi;
const KEYWORD = /[a-z-]+\s*:\s*[^;{}]*?(?<![\w-])(?:white|black)(?![\w-])/gi;
const PROP = /(?<![\w-])(?:theme="dark"|(?:color|bg-color|base-color)="(?:white|black)")/g;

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
    count += (line.match(RGBA) || []).length;
    for (const m of line.matchAll(HEX)) if (neutralHex(m[1])) count++;
    count += (line.match(KEYWORD) || []).length;
    count += (line.match(PROP) || []).length;
  }
  return count;
}
