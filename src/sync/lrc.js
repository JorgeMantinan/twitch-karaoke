/**
 * Parser y generador de LRC (y Enhanced LRC con timestamps por palabra).
 *
 * Formato de línea:      [mm:ss.xx]texto
 * Enhanced (palabra):    [mm:ss.xx]<mm:ss.xx>palabra <mm:ss.xx>palabra ...
 */

const LINE_RE = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

function parseTimeTag(mm, ss, frac) {
  const minutes = Number(mm);
  const seconds = Number(ss);
  let millis = 0;
  if (frac) {
    millis = frac.length === 2 ? Number(frac) * 10 : frac.length === 1 ? Number(frac) * 100 : Number(frac);
  }
  return minutes * 60 + seconds + millis / 1000;
}

function fmtTime(sec) {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  const ss = rest.toFixed(2).padStart(5, "0");
  return `${String(m).padStart(2, "0")}:${ss}`;
}

function fmtTimeWord(sec) {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  const ss = rest.toFixed(3).padStart(6, "0");
  return `${String(m).padStart(2, "0")}:${ss}`;
}

/**
 * @typedef {{ start: number, text: string, words?: { start: number, text: string }[] }} LrcLine
 */

/**
 * Parsea texto LRC (normal o enhanced) en líneas ordenadas.
 * @param {string} text
 * @returns {LrcLine[]}
 */
export function parseLrc(text) {
  const lines = [];
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed) continue;

    LINE_RE.lastIndex = 0;
    const stamps = [];
    let m;
    while ((m = LINE_RE.exec(trimmed)) !== null) {
      stamps.push({ start: parseTimeTag(m[1], m[2], m[3]), index: LINE_RE.lastIndex });
    }
    if (stamps.length === 0) continue;

    const body = trimmed.slice(stamps[stamps.length - 1].index).trim();
    if (!body) continue;

    const wordStamps = [...body.matchAll(/<(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?>/g)];
    let words;
    let textOut = body;

    if (wordStamps.length > 0) {
      words = [];
      let plain = "";
      let cursor = 0;
      for (let i = 0; i < wordStamps.length; i++) {
        const tag = wordStamps[i];
        const before = body.slice(cursor, tag.index).trim();
        if (before) plain += (plain ? " " : "") + before;
        const next = wordStamps[i + 1];
        const wordText = body.slice(tag.index + tag[0].length, next ? next.index : body.length).trim();
        if (!wordText) continue;
        words.push({ start: parseTimeTag(tag[1], tag[2], tag[3]), text: wordText });
        plain += (plain ? " " : "") + wordText;
        cursor = next ? next.index : body.length;
      }
      textOut = plain.trim();
      if (words.length === 0) words = undefined;
    }

    for (const st of stamps) {
      lines.push(words ? { start: st.start, text: textOut, words } : { start: st.start, text: textOut });
    }
  }
  lines.sort((a, b) => a.start - b.start);
  return lines;
}

/**
 * Genera texto LRC (enhanced si las líneas tienen `words`).
 * @param {LrcLine[]} lines
 * @param {{ info?: Record<string,string>, offsetSec?: number }} [opts]
 * @returns {string}
 */
export function writeLrc(lines, opts = {}) {
  const out = [];
  const info = opts.info ?? {};
  const offset = opts.offsetSec ?? 0;

  for (const [k, v] of Object.entries(info)) {
    out.push(`[${k}:${v}]`);
  }
  if (offset) out.push(`[offset:${Math.round(offset * 1000)}]`);
  out.push("");

  const sorted = [...lines].sort((a, b) => a.start - b.start);
  for (const line of sorted) {
    const start = Math.max(0, line.start + offset);
    if (line.words && line.words.length > 0) {
      const body = line.words
        .map((w) => `<${fmtTimeWord(Math.max(0, w.start + offset))}>${w.text}`)
        .join(" ");
      out.push(`[${fmtTime(start)}]${body}`);
    } else {
      out.push(`[${fmtTime(start)}]${line.text}`);
    }
  }
  return out.join("\n") + "\n";
}

/**
 * Índice de la línea activa para un tiempo dado (segundos).
 * @param {LrcLine[]} lines
 * @param {number} t
 * @returns {number} -1 si aún no empieza
 */
export function lineIndexAt(lines, t) {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].start <= t) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Índice de la palabra activa dentro de una línea enhanced.
 * @param {{start:number,text:string}[]} words
 * @param {number} t
 * @returns {number} -1 si aún no empieza
 */
export function wordIndexAt(words, t) {
  if (!words || words.length === 0) return -1;
  let lo = 0;
  let hi = words.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (words[mid].start <= t) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}
