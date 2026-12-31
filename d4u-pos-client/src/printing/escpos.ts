import type { ReceiptLine } from './receipt';

export type PaperWidth = 58 | 80;

// Characters per line with the standard 12x24 font.
export const columnsFor = (width: PaperWidth) => (width === 58 ? 32 : 48);

const ESC = 0x1b;
const GS = 0x1d;

// Thermal printers' default code page is ASCII based; anything else (e.g. Urdu)
// prints as "?" here. Use "Browser / system printer" mode for such text.
const ascii = (s: string) => Array.from(s, (c) => (c >= ' ' && c <= '~' ? c.charCodeAt(0) : 0x3f));

export function wrap(s: string, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of s.split(/\s+/).filter(Boolean)) {
    let w = word;
    while (w.length > width) {
      if (line) { out.push(line); line = ''; }
      out.push(w.slice(0, width));
      w = w.slice(width);
    }
    if (!w) continue;
    if (!line) line = w;
    else if (line.length + 1 + w.length <= width) line += ` ${w}`;
    else { out.push(line); line = w; }
  }
  if (line) out.push(line);
  return out.length ? out : [''];
}

/** Name on the left, amount flush right; long names continue on extra lines. */
export function columns(left: string, right: string, width: number): string[] {
  const room = Math.max(8, width - right.length - 1);
  const parts = wrap(left, room);
  const first = parts[0] + ' '.repeat(Math.max(1, width - parts[0].length - right.length)) + right;
  return [first, ...parts.slice(1)];
}

export function encodeEscPos(lines: ReceiptLine[], options: { width: PaperWidth; openDrawer?: boolean }): Uint8Array {
  const cols = columnsFor(options.width);
  const bytes: number[] = [ESC, 0x40]; // reset
  const print = (s: string) => bytes.push(...ascii(s), 0x0a);
  const style = (align: 0 | 1, bold: boolean, big: boolean) =>
    bytes.push(ESC, 0x61, align, ESC, 0x45, bold ? 1 : 0, GS, 0x21, big ? 0x01 : 0x00); // big = double height only

  for (const line of lines) {
    if (line.kind === 'feed') { bytes.push(0x0a); continue; }
    if (line.kind === 'rule') { style(0, false, false); print('-'.repeat(cols)); continue; }
    if (line.kind === 'text') {
      style(line.align === 'center' ? 1 : 0, !!line.bold, !!line.big);
      wrap(line.text, cols).forEach(print);
      continue;
    }
    style(0, !!line.bold, !!line.big);
    columns(line.left, line.right, cols).forEach(print);
  }
  style(0, false, false);
  if (options.openDrawer) bytes.push(ESC, 0x70, 0x00, 0x19, 0xfa); // drawer kick, pin 2
  bytes.push(ESC, 0x64, 0x04, GS, 0x56, 0x01); // feed 4 lines, partial cut
  return new Uint8Array(bytes);
}
