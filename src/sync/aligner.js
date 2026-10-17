/**
 * Alinea la letra de Suno (texto con marcas [Verso]/(direcciones))
 * contra la transcripción de Whisper (palabras con timestamps)
 * y genera Enhanced LRC (línea + palabra).
 *
 * Método: Needleman-Wunsch (distancia de edición ponderada) entre
 * palabras normalizadas de la letra y del transcript, luego las líneas
 * sin match se interpolan entre vecinos.
 */

/**
 * Quita tildes, pasa a minúsculas y elimina puntuación para comparar.
 * @param {string} w
 */
export function normalizeWord(w) {
  return w
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9ñ']/g, "");
}

/** Distancia de edición (Levenshtein) simple. */
export function editDistance(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array(b.length + 1);
  const cur = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j];
  }
  return prev[b.length];
}

/**
 * Extrae las líneas "cantables" de una letra de Suno.
 * Elimina las líneas/marcas de sección: [Intro], (Verso 1)… y también las
 * acotaciones entre asteriscos (*verso1*, *suspira*) que usa Suno a veces.
 * @param {string} lyricsTxt
 * @returns {{ text: string, words: string[] }[]}
 */
export function parseSunoLyrics(lyricsTxt) {
  const out = [];
  for (const raw of lyricsTxt.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    // *direcciones* entre asteriscos → fuera (marcas de sección y acotaciones inline);
    // si la línea queda vacía, era solo una marca (*verso1*) y se descarta
    const noStars = line.replace(/\*[^*]+\*/g, " ").replace(/\s+/g, " ").trim();
    if (!noStars) continue;
    // línea que es solo una marca: [Intro – ...], (Coro)…
    if (/^\[[^\]]*\]$/.test(noStars)) continue;
    if (/^\([^)]*\)$/.test(noStars)) continue;
    // marca al principio seguida de texto real en la misma línea
    const stripped = noStars
      .replace(/^\[[^\]]*\]\s*/, "")
      .replace(/^\([^)]*\)\s*/, "")
      .trim();
    if (!stripped) continue;
    const words = stripped
      .split(/\s+/)
      .map((w) => w.replace(/[.,;:!?¿¡…—–\-"'`]/g, ""))
      .filter((w) => w.length > 0 && normalizeWord(w).length > 0);
    if (words.length === 0) continue;
    out.push({ text: stripped, words });
  }
  return out;
}

/**
 * Coste de emparejar palabra de letra (l) con palabra del transcript (t).
 * @returns {number} 0 = igual, ~1 = distinta
 */
function matchCost(l, t) {
  if (l === t) return 0;
  // una es prefijo/subcadena de la otra (sufijos cantados: "campeóoon" ~ "campeon")
  if (l.length >= 3 && t.length >= 3 && (l.includes(t) || t.includes(l))) return 0.15;
  const d = editDistance(l, t);
  const maxLen = Math.max(l.length, t.length);
  const ratio = d / maxLen;
  if (ratio <= 0.34) return 0.3;
  if (ratio <= 0.5) return 0.6;
  return 1.2;
}

/**
 * Alineación Needleman-Wunsch entre palabras de letra y del transcript.
 * @param {string[]} lyricWords palabras normalizadas de la letra
 * @param {{ norm: string, start: number, end: number }[]} tw palabras del transcript
 * @returns {(number|null)[]} para cada palabra de letra, índice en tw o null
 */
export function alignWords(lyricWords, tw) {
  const n = lyricWords.length;
  const m = tw.length;
  if (n === 0) return [];
  if (m === 0) return new Array(n).fill(null);

  const GAP = 0.45;
  // dp[i][j] = coste mínimo alineando primeras i letras con j transcript
  const dp = new Float64Array((n + 1) * (m + 1));
  const back = new Int8Array((n + 1) * (m + 1)); // 0=diag, 1=up(gap transcript), 2=left(gap letra)
  const idx = (i, j) => i * (m + 1) + j;

  for (let i = 1; i <= n; i++) {
    dp[idx(i, 0)] = i * GAP;
    back[idx(i, 0)] = 1;
  }
  for (let j = 1; j <= m; j++) {
    dp[idx(0, j)] = j * GAP;
    back[idx(0, j)] = 2;
  }

  for (let i = 1; i <= n; i++) {
    const lw = lyricWords[i - 1];
    for (let j = 1; j <= m; j++) {
      const c = matchCost(lw, tw[j - 1].norm);
      const diag = dp[idx(i - 1, j - 1)] + c;
      const up = dp[idx(i - 1, j)] + GAP; // letra sin usar (se salta palabra de la letra)
      const left = dp[idx(i, j - 1)] + GAP; // transcript sin usar (ruido/hallucination)
      let best = diag;
      let b = 0;
      if (up < best) {
        best = up;
        b = 1;
      }
      if (left < best) {
        best = left;
        b = 2;
      }
      dp[idx(i, j)] = best;
      back[idx(i, j)] = b;
    }
  }

  // backtrack
  const mapping = new Array(n).fill(null);
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    const b = back[idx(i, j)];
    if (b === 0) {
      // solo mapea si el coste es aceptable (evita matches forzados)
      const c = matchCost(lyricWords[i - 1], tw[j - 1].norm);
      if (c <= 0.6) mapping[i - 1] = j - 1;
      i--;
      j--;
    } else if (b === 1) {
      i--;
    } else {
      j--;
    }
  }
  return mapping;
}

/**
 * Genera Enhanced LRC a partir de la letra de Suno y el transcript de Whisper.
 * @param {string} lyricsTxt
 * @param {{ text: string, start: number, end: number }[]} whisperWords
 * @param {{ info?: Record<string,string> }} [opts]
 * @returns {{ lines: { start: number, text: string, words: { start: number, text: string }[] }[], stats: { lyricWords: number, matched: number } }}
 */
export function alignLyricsToLrc(lyricsTxt, whisperWords, opts = {}) {
  const lyricLines = parseSunoLyrics(lyricsTxt);

  // plano de palabras de letra con referencia a su línea
  /** @type {{ norm: string, orig: string, line: number, pos: number }[]} */
  const flat = [];
  lyricLines.forEach((line, li) => {
    line.words.forEach((w, pi) => {
      flat.push({ norm: normalizeWord(w), orig: w, line: li, pos: pi });
    });
  });

  const tw = whisperWords.map((w) => ({
    norm: normalizeWord(w.text),
    start: w.start,
    end: w.end,
  }));

  const mapping = alignWords(
    flat.map((f) => f.norm),
    tw
  );

  let matched = 0;
  /** @type {{ start: number, text: string, words: { start: number, text: string }[] }[]} */
  const lines = lyricLines.map((line, li) => {
    const words = line.words.map((orig, pi) => {
      const flatIdx = flat.findIndex((f) => f.line === li && f.pos === pi);
      const twIdx = mapping[flatIdx];
      if (twIdx !== null && twIdx !== undefined) {
        matched++;
        return { start: tw[twIdx].start, text: orig };
      }
      return { start: -1, text: orig };
    });
    return { start: -1, text: line.text, words };
  });

  // interpolar palabras sin match
  for (const line of lines) {
    interpolateWords(line.words);
  }

  // calcular start de línea = primera palabra con tiempo
  for (const line of lines) {
    const first = line.words.find((w) => w.start >= 0);
    line.start = first ? first.start : -1;
  }

  // interpolación/propagación de líneas sin tiempo
  interpolateLines(lines);

  // paso final: si una línea quedó con palabras sin tiempo (línea entera
  // ausente del transcript), repartimos desde el start de la línea
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const nextStart = li + 1 < lines.length ? lines[li + 1].start : line.start + line.words.length * 0.4;
    const span = Math.max(0.4, nextStart - line.start);
    const unknown = line.words.filter((w) => w.start < 0).length;
    if (unknown === 0) continue;
    let k = 0;
    for (const w of line.words) {
      if (w.start < 0) {
        w.start = line.start + (span * (k + 0.5)) / (unknown + 1);
        k++;
      }
    }
  }

  return {
    lines: lines.filter((l) => l.start >= 0),
    stats: { lyricWords: flat.length, matched },
  };
}

/**
 * Agrupa las palabras de un transcript de Whisper en líneas de karaoke.
 * Corta por silencios (> maxGap s), por largo de línea (palabras o caracteres)
 * y respeta puntuación final de frase cuando existe.
 * @param {{ text: string, start: number, end: number }[]} words
 * @param {{ maxGap?: number, maxWords?: number, maxChars?: number }} [opts]
 * @returns {{ start: number, text: string, words: { start: number, text: string }[] }[]}
 */
export function wordsToLyricLines(words, opts = {}) {
  const maxGap = opts.maxGap ?? 0.85;
  const maxWords = opts.maxWords ?? 8;
  const maxChars = opts.maxChars ?? 44;
  const lines = [];
  let cur = [];
  let curChars = 0;

  const flush = () => {
    if (cur.length === 0) return;
    const text = cur.map((w) => w.text).join(" ").trim();
    if (text) {
      lines.push({ start: cur[0].start, text, words: cur.map((w) => ({ start: w.start, text: w.text })) });
    }
    cur = [];
    curChars = 0;
  };

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const clean = String(w.text ?? "").trim();
    if (!clean) continue;
    const item = { start: w.start, text: clean };
    if (cur.length > 0) {
      const gap = w.start - cur[cur.length - 1].start;
      const endsPhrase = /[.!?…,:;]$/.test(cur[cur.length - 1].text);
      if (gap > maxGap || cur.length >= maxWords || curChars + clean.length + 1 > maxChars || endsPhrase) {
        flush();
      }
    }
    cur.push(item);
    curChars += clean.length + 1;
  }
  flush();
  return lines;
}
function interpolateWords(words) {
  const known = words.map((w, i) => (w.start >= 0 ? i : -1)).filter((i) => i >= 0);
  if (known.length === 0) {
    // palabra sin tiempo en línea sin nada: dejar start a la línea se resuelve fuera
    return;
  }
  for (let i = 0; i < words.length; i++) {
    if (words[i].start >= 0) continue;
    // anterior
    let prev = -1;
    for (let k = i - 1; k >= 0; k--) {
      if (words[k].start >= 0) {
        prev = k;
        break;
      }
    }
    let next = -1;
    for (let k = i + 1; k < words.length; k++) {
      if (words[k].start >= 0) {
        next = k;
        break;
      }
    }
    if (prev >= 0 && next >= 0) {
      const span = next - prev;
      const frac = (i - prev) / span;
      words[i].start = words[prev].start + frac * (words[next].start - words[prev].start);
    } else if (next >= 0) {
      // antes de la primera conocida: repartimos un poco antes
      words[i].start = Math.max(0, words[next].start - (next - i) * 0.35);
    } else if (prev >= 0) {
      words[i].start = words[prev].start + (i - prev) * 0.35;
    }
  }
}

/**
 * Asigna start a líneas sin tiempo interpolando entre vecinas.
 * @param {{ start: number, words: { start: number }[] }[]} lines
 */
function interpolateLines(lines) {
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].start >= 0) continue;
    let prev = -1;
    for (let k = i - 1; k >= 0; k--) {
      if (lines[k].start >= 0) {
        prev = k;
        break;
      }
    }
    let next = -1;
    for (let k = i + 1; k < lines.length; k++) {
      if (lines[k].start >= 0) {
        next = k;
        break;
      }
    }
    if (prev >= 0 && next >= 0) {
      lines[i].start = (lines[prev].start + lines[next].start) / 2;
    } else if (next >= 0) {
      lines[i].start = Math.max(0, lines[next].start - 4);
    } else if (prev >= 0) {
      lines[i].start = lines[prev].start + 4;
    } else {
      lines[i].start = 0;
    }
  }
  // asegurar orden monótono
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].start < lines[i - 1].start) {
      lines[i].start = lines[i - 1].start;
    }
  }
}
