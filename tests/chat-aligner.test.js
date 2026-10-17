import { describe, it, expect } from "vitest";
import { parseSongRequest } from "../src/chat/tmiClient.js";
import { parseSunoLyrics, normalizeWord, alignWords, alignLyricsToLrc, wordsToLyricLines } from "../src/sync/aligner.js";

describe("parseSongRequest", () => {
  it("acepta !cancion3 (número pegado al comando)", () => {
    expect(parseSongRequest("cancion3", null)).toBe(3);
    expect(parseSongRequest("canciones12", null)).toBe(12);
    expect(parseSongRequest("cancion03", null)).toBe(3);
  });

  it("acepta !cancion 3 (número como argumento)", () => {
    expect(parseSongRequest("cancion", "3")).toBe(3);
    expect(parseSongRequest("canciones", " 7 ".trim())).toBe(7);
  });

  it("devuelve null si no hay número válido", () => {
    expect(parseSongRequest("cancion", null)).toBeNull();
    expect(parseSongRequest("cancion", "abc")).toBeNull();
    expect(parseSongRequest("cancion", "0")).toBeNull();
    expect(parseSongRequest("cancion", "-2")).toBeNull();
    expect(parseSongRequest("cancion", "1.5")).toBeNull();
    expect(parseSongRequest("hola", "3")).toBeNull();
  });

  it("ignora otros comandos", () => {
    expect(parseSongRequest("skip", "1")).toBeNull();
    expect(parseSongRequest("cola", null)).toBeNull();
  });
});

describe("parseSunoLyrics", () => {
  const sample = `[Intro – orquestral]
Desde Madrid con mi Play,
y un internet que falla.

(Verso 1 – confesional)
Me lanzo solo, otra vez.

[Estribillo]
Soy humilde, solo gano,

*verso2*
Canto con emotion *(suspira)* fuerte,

(Solo instrumental sin texto)`;

  it("elimina líneas que son solo marcas de sección", () => {
    const lines = parseSunoLyrics(sample);
    for (const l of lines) {
      expect(/^\[.*\]$/.test(l.text)).toBe(false);
      expect(/^\(.*\)$/.test(l.text)).toBe(false);
      expect(/^\*.*\*$/.test(l.text)).toBe(false);
      expect(l.text).not.toContain("*");
    }
  });

  it("elimina las acotaciones entre asteriscos (*verso2*, *suspira*)", () => {
    const lines = parseSunoLyrics(sample);
    expect(lines.some((l) => l.text.includes("verso2"))).toBe(false);
    expect(lines.some((l) => l.text.includes("suspira"))).toBe(false);
    // la línea mixta conserva solo lo cantable (sin la acotación)
    const mixed = lines.find((l) => l.text.includes("Canto"));
    expect(mixed.text).toBe("Canto con emotion fuerte,");
    expect(mixed.words).not.toContain("suspira");
  });

  it("conserva las líneas cantables en orden", () => {
    const lines = parseSunoLyrics(sample);
    expect(lines[0].text).toContain("Desde Madrid");
    expect(lines.some((l) => l.text.includes("Soy humilde"))).toBe(true);
    expect(lines.every((l) => l.words.length > 0)).toBe(true);
  });

  it("línea mixta: marca + texto se queda solo el texto", () => {
    const lines = parseSunoLyrics("[Coro] Pa' mancos como tú");
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toBe("Pa' mancos como tú");
  });
});

describe("normalizeWord", () => {
  it("quita tildes y puntuación", () => {
    expect(normalizeWord("¡Ceo!")).toBe("ceo");
    expect(normalizeWord("años")).toBe("anos");
    expect(normalizeWord("humilde,")).toBe("humilde");
    expect(normalizeWord("pa'")).toBe("pa'");
  });
});

describe("alignWords", () => {
  it("alinea secuencias idénticas 1:1", () => {
    const lyric = ["soy", "humilde", "solo", "gano"];
    const tw = ["soy", "humilde", "solo", "gano"].map((norm, i) => ({ norm, start: i, end: i }));
    const m = alignWords(lyric, tw);
    expect(m).toEqual([0, 1, 2, 3]);
  });

  it("tolera ruido extra en el transcript (hallucination)", () => {
    const lyric = ["soy", "humilde"];
    const tw = ["um", "soy", "humilde", "gracias"].map((norm, i) => ({ norm, start: i, end: i }));
    const m = alignWords(lyric, tw);
    expect(m[0]).toBe(1);
    expect(m[1]).toBe(2);
  });

  it("palabra de letra sin match devuelve null (se interpolará)", () => {
    const lyric = ["zzzqqq"];
    const tw = [{ norm: "hola", start: 0, end: 1 }];
    const m = alignWords(lyric, tw);
    expect(m[0]).toBeNull();
  });

  it("resiste faltas de ortografía ligeras", () => {
    const lyric = ["campeon"];
    const tw = [{ norm: "campeoon", start: 5, end: 6 }];
    const m = alignWords(lyric, tw);
    expect(m[0]).toBe(0);
  });
});

describe("wordsToLyricLines (transcripción automática)", () => {
  const w = (text, start) => ({ text, start, end: start + 0.3 });

  it("corta por silencios largos", () => {
    const words = [
      w("hola", 1), w("mundo", 1.4),
      w("otra", 5), w("vez", 5.3), // 3.6s de hueco → nueva línea
    ];
    const lines = wordsToLyricLines(words, { maxGap: 0.85 });
    expect(lines).toHaveLength(2);
    expect(lines[0].text).toBe("hola mundo");
    expect(lines[0].start).toBeCloseTo(1, 2);
    expect(lines[1].text).toBe("otra vez");
  });

  it("respeta el máximo de palabras por línea", () => {
    const words = Array.from({ length: 20 }, (_, i) => w("pal" + i, 1 + i * 0.3));
    const lines = wordsToLyricLines(words, { maxGap: 10, maxWords: 5 });
    expect(lines.length).toBe(4);
    for (const l of lines) expect(l.words.length).toBeLessThanOrEqual(5);
  });

  it("corta tras puntuación de frase", () => {
    const words = [w("fin.", 1), w("despues", 1.4)];
    const lines = wordsToLyricLines(words, { maxGap: 10, maxWords: 20 });
    expect(lines).toHaveLength(2);
    expect(lines[0].text).toBe("fin.");
  });

  it("todas las palabras tienen tiempo y texto", () => {
    const words = [w("uno", 2), w("dos", 2.5), w("tres", 3)];
    const lines = wordsToLyricLines(words);
    for (const l of lines) {
      expect(l.words.every((x) => x.start >= 0 && x.text.length > 0)).toBe(true);
    }
  });
});

describe("alignLyricsToLrc (integración offline)", () => {
  it("genera líneas con tiempos crecientes a partir de un transcript simulado", () => {
    const lyrics = `[Verso 1]
Soy humilde solo gano
Cuando elimino grito alto

[Coro]
Perro perro perro`;

    const whisper = [];
    let t = 1.0;
    for (const w of ["soy", "humilde", "solo", "gano", "cuando", "elimino", "grito", "alto", "perro", "perro", "perro"]) {
      whisper.push({ text: w, start: t, end: t + 0.3 });
      t += 0.5;
    }

    const { lines, stats } = alignLyricsToLrc(lyrics, whisper);
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(stats.matched).toBeGreaterThanOrEqual(11 * 0.8);
    for (let i = 1; i < lines.length; i++) {
      expect(lines[i].start).toBeGreaterThanOrEqual(lines[i - 1].start);
    }
    // la primera línea empieza cerca de 1.0
    expect(lines[0].start).toBeLessThan(1.5);
    // todas las palabras tienen tiempo
    for (const l of lines) {
      expect(l.words.every((w) => w.start >= 0)).toBe(true);
    }
  });

  it("línea ausente en el transcript se interpola entre vecinas (no pierde la letra)", () => {
    // caso real: línea instrumental/mal transcrita → se interpola entre vecinas
    const lyrics = `Uno dos tres
Linea fantasma que falto
Cuatro cinco seis`;
    const words = ["uno", "dos", "tres", "cuatro", "cinco", "seis"];
    const times = [5, 6, 7, 20, 21, 22];
    const whisper = words.map((text, i) => ({ text, start: times[i], end: times[i] + 0.4 }));

    const { lines } = alignLyricsToLrc(lyrics, whisper);
    expect(lines.length).toBe(3);
    expect(lines[0].start).toBeCloseTo(5, 1);
    expect(lines[2].start).toBeCloseTo(20, 1);
    // la línea fantasma queda entre 7 y 20
    expect(lines[1].start).toBeGreaterThan(7);
    expect(lines[1].start).toBeLessThan(20);
    // sus palabras también tienen tiempo (interpolado)
    expect(lines[1].words.every((w) => w.start >= 0)).toBe(true);
  });
});
