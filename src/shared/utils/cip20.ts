/** Cardano CIP-20. The ledger limits each text item by UTF-8 byte count. */
const utf8 = new TextEncoder();
export const MESSAGE_INPUT_LIMIT = 512;

const LINE_BYTES = 64;
const fits = (line: string): boolean => utf8.encode(line).length <= LINE_BYTES;

/**
 * One typed line as the items it takes on chain. A line that is too long is cut after its last
 * space, and nothing is dropped: the items put back end to end are the line as typed. Only a
 * word longer than an item is cut inside the word.
 */
function wrapLine(paragraph: string): string[] {
  const out: string[] = [];
  let line = '';
  for (const point of paragraph) {
    if (fits(line + point)) {
      line += point;
      continue;
    }
    // After the last space, when what follows it still fits an item with this character.
    const cut = line.lastIndexOf(' ') + 1;
    const carried = line.slice(cut) + point;
    if (cut > 0 && cut < line.length && fits(carried)) {
      out.push(line.slice(0, cut));
      line = carried;
    } else {
      out.push(line);
      line = point;
    }
  }
  out.push(line);
  return out;
}

export function messageLines(text: string): string[] {
  if (!text.trim()) return [];
  return text.split(/\r\n?|\n/).flatMap(wrapLine);
}

/** The first word of a line with the space after it, or the single space a line starts with. */
const firstToken = (line: string): string => {
  const space = line.indexOf(' ');
  return space < 0 ? line : line.slice(0, space + 1);
};

/**
 * The items of a message as text to read: items the 64-byte limit forced apart are one
 * paragraph again, and a line break the sender chose stays a line break. Only a cut that shows
 * is undone: an item full to the brim (another wallet's cut inside a word, or ours), or one that
 * ends with the space `messageLines` keeps where the next word would not have fitted. Both are
 * joined with nothing. CIP-20 does not mark explicit breaks, so a chosen break at a full item
 * can look like a wrap. Keep the original items in signed data and structured JSON exports.
 */
export function messageParagraphs(lines: readonly string[]): string[] {
  const out: string[] = [];
  lines.forEach((line, i) => {
    const previous = i > 0 ? lines[i - 1] : '';
    const forced = previous !== '' && line !== '' && (
      !fits(previous + [...line][0])
      || (previous.endsWith(' ') && !fits(previous + firstToken(line)))
    );
    if (forced) out[out.length - 1] += line;
    else out.push(line);
  });
  return out;
}

/** Plain text for CSV cells, using the same paragraph boundaries as the wallet. */
export function publicMessageText(lines?: readonly string[]): string {
  return messageParagraphs(lines ?? []).join('\n');
}

export function messageMetadata(text: string) {
  const msg = messageLines(text);
  return msg.length ? { 674: { msg } } : undefined;
}

/** The SDK returns Maps with bigint labels. Indexed history uses JSON objects. */
export function readPublicMessage(blob: unknown): string[] | undefined {
  const entry = blob instanceof Map ? blob.get(674n) : (blob as Record<string, unknown> | undefined)?.[674];
  if (!entry || typeof entry !== 'object') return undefined;
  // CIP-83 uses this same label with an encryption marker.
  if (entry instanceof Map ? entry.has('enc') : 'enc' in entry) return undefined;
  const msg = entry instanceof Map ? entry.get('msg') : (entry as { msg?: unknown }).msg;
  if (!Array.isArray(msg) || !msg.length || !msg.every(s => typeof s === 'string' && utf8.encode(s).length <= 64)) return undefined;
  return msg.some(s => s.trim()) ? msg : undefined;
}
