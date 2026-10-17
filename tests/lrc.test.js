import { describe, it, expect } from "vitest";
import { parseLrc, writeLrc, lineIndexAt, wordIndexAt } from "../src/sync/lrc.js";

describe("parseLrc", () => {
  it("parsea líneas simples", () => {
    const lrc = "[00:12.34]Hola mundo\n[00:15.00]Segunda línea\n";
    const lines = parseLrc(lrc);
    expect(lines).toHaveLength(2);
    expect(lines[0].start).toBeCloseTo(12.34, 2);
    expect(lines[0].text).toBe("Hola mundo");
    expect(lines[1].start).toBeCloseTo(15.0, 2);
  });

  it("ignora metadatos y líneas vacías", () => {
    const lrc = "[ti:Canción]\n[ar:Autora]\n\n[00:01.00]Solo canto\n";
    const lines = parseLrc(lrc);
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toBe("Solo canto");
  });

  it("parsea enhanced LRC con timestamps por palabra", () => {
    const lrc = "[00:10.00]<00:10.00>Hola <00:10.50>mundo\n";
    const lines = parseLrc(lrc);
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toBe("Hola mundo");
    expect(lines[0].words).toHaveLength(2);
    expect(lines[0].words[0]).toMatchObject({ start: 10.0, text: "Hola" });
    expect(lines[0].words[1].start).toBeCloseTo(10.5, 2);
  });

  it("ordena por tiempo", () => {
    const lrc = "[00:30.00]Tarde\n[00:05.00]Temprano\n";
    const lines = parseLrc(lrc);
    expect(lines[0].text).toBe("Temprano");
  });

  it("soporta horas largas y milisegundos de 3 dígitos", () => {
    const lines = parseLrc("[01:02.345]Larga\n");
    expect(lines[0].start).toBeCloseTo(62.345, 3);
  });
});

describe("writeLrc", () => {
  it("escribe y relee (roundtrip)", () => {
    const lines = [
      { start: 1.5, text: "Uno" },
      { start: 3.25, text: "Dos tres" },
    ];
    const text = writeLrc(lines);
    const back = parseLrc(text);
    expect(back).toHaveLength(2);
    expect(back[0].start).toBeCloseTo(1.5, 2);
    expect(back[1].text).toBe("Dos tres");
  });

  it("escribe enhanced con palabras", () => {
    const lines = [
      {
        start: 5,
        text: "Hola mundo",
        words: [
          { start: 5, text: "Hola" },
          { start: 5.5, text: "mundo" },
        ],
      },
    ];
    const text = writeLrc(lines);
    expect(text).toContain("<00:05.000>");
    const back = parseLrc(text);
    expect(back[0].words).toHaveLength(2);
  });

  it("aplica offset", () => {
    const text = writeLrc([{ start: 10, text: "X" }], { offsetSec: 0.5 });
    const back = parseLrc(text);
    expect(back[0].start).toBeCloseTo(10.5, 2);
  });
});

describe("lineIndexAt / wordIndexAt", () => {
  const lines = [
    { start: 0, text: "a" },
    { start: 10, text: "b" },
    { start: 20, text: "c" },
  ];

  it("encuentra la línea activa", () => {
    expect(lineIndexAt(lines, -1)).toBe(-1);
    expect(lineIndexAt(lines, 0)).toBe(0);
    expect(lineIndexAt(lines, 9.9)).toBe(0);
    expect(lineIndexAt(lines, 10)).toBe(1);
    expect(lineIndexAt(lines, 100)).toBe(2);
  });

  it("encuentra la palabra activa", () => {
    const words = [
      { start: 1, text: "hola" },
      { start: 2, text: "mundo" },
    ];
    expect(wordIndexAt(words, 0.5)).toBe(-1);
    expect(wordIndexAt(words, 1.2)).toBe(0);
    expect(wordIndexAt(words, 2.5)).toBe(1);
  });
});
