import { describe, it, expect } from "vitest";
import { VoteBox } from "../src/karaoke/votes.js";

describe("VoteBox", () => {
  it("cuenta votos únicos por usuario", () => {
    const v = new VoteBox(3);
    expect(v.enter("ana", 1).count).toBe(1);
    expect(v.enter("ANA", 1).count).toBe(1); // case-insensitive, no duplica
    expect(v.enter("luis", 1).count).toBe(2);
    expect(v.enter("pepe", 1).done).toBe(true);
  });

  it("alcanza el umbral", () => {
    const v = new VoteBox(2);
    expect(v.enter("a", 5).done).toBe(false);
    expect(v.enter("b", 5).done).toBe(true);
  });

  it("se resetea al cambiar de canción", () => {
    const v = new VoteBox(2);
    v.enter("a", 1);
    const r = v.enter("b", 2);
    expect(r.changedSong).toBe(true);
    expect(r.count).toBe(1);
    expect(v.peek(2).count).toBe(1);
    expect(v.peek(1).count).toBe(0); // canción distinta → 0
  });

  it("setThreshold y peek", () => {
    const v = new VoteBox(5);
    v.setThreshold(10);
    expect(v.threshold).toBe(10);
    expect(v.peek(9).threshold).toBe(10);
    expect(v.peek(9).count).toBe(0);
  });
});
