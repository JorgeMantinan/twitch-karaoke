import { describe, it, expect } from "vitest";
import { KaraokeQueue } from "../src/karaoke/queue.js";

describe("KaraokeQueue", () => {
  it("añade peticiones en FIFO", () => {
    const q = new KaraokeQueue({ cooldownUserSec: 0, cooldownGlobalSec: 0 });
    expect(q.request(1, "Una", "ana").ok).toBe(true);
    expect(q.request(2, "Dos", "luis").ok).toBe(true);
    expect(q.shift().number).toBe(1);
    expect(q.shift().number).toBe(2);
    expect(q.shift()).toBeNull();
  });

  it("rechaza duplicados en cola", () => {
    const q = new KaraokeQueue({ cooldownUserSec: 0, cooldownGlobalSec: 0 });
    q.request(1, "Una", "ana");
    const dup = q.request(1, "Una", "luis");
    expect(dup.ok).toBe(false);
    expect(dup.reason).toBe("duplicate");
  });

  it("respeta el máximo de cola", () => {
    const q = new KaraokeQueue({ max: 2, cooldownUserSec: 0, cooldownGlobalSec: 0, limitUser: 0 });
    q.request(1, "a", "x");
    q.request(2, "b", "x");
    const full = q.request(3, "c", "y");
    expect(full.ok).toBe(false);
    expect(full.reason).toBe("full");
  });

  it("límite por usuario: solo 1 en cola por defecto", () => {
    const q = new KaraokeQueue({ cooldownUserSec: 0, cooldownGlobalSec: 0, limitUser: 1 });
    expect(q.request(1, "a", "ana").ok).toBe(true);
    const second = q.request(2, "b", "ana");
    expect(second.ok).toBe(false);
    expect(second.reason).toBe("userlimit");
    // otra persona puede
    expect(q.request(2, "b", "luis").ok).toBe(true);
  });

  it("subs/VIPs usan su propio límite (0 = sin límite)", () => {
    const q = new KaraokeQueue({ cooldownUserSec: 0, cooldownGlobalSec: 0, limitUser: 1, limitSub: 0 });
    // sub sin límite: puede llenar la cola
    expect(q.request(1, "a", "subuser", { isSub: true }).ok).toBe(true);
    expect(q.request(2, "b", "subuser", { isSub: true }).ok).toBe(true);
    expect(q.request(3, "c", "subuser", { isVip: true }).ok).toBe(true);
    // normal limitado a 1
    expect(q.request(4, "d", "normal").ok).toBe(true);
    expect(q.request(5, "e", "normal").ok).toBe(false);
  });

  it("noLimit salta el límite (panel)", () => {
    const q = new KaraokeQueue({ cooldownUserSec: 0, cooldownGlobalSec: 0, limitUser: 1 });
    q.request(1, "a", "panel");
    expect(q.request(2, "b", "panel", { noLimit: true }).ok).toBe(true);
  });

  it("mueve entradas arriba/abajo", () => {
    const q = new KaraokeQueue({ cooldownUserSec: 0, cooldownGlobalSec: 0, limitUser: 0 });
    q.request(1, "a", "x");
    q.request(2, "b", "x");
    q.request(3, "c", "x");
    expect(q.move(3, -1)).toBe(true);
    expect(q.snapshot().map((e) => e.number)).toEqual([1, 3, 2]);
    expect(q.move(1, +1)).toBe(true);
    expect(q.snapshot().map((e) => e.number)).toEqual([3, 1, 2]);
    expect(q.move(3, -1)).toBe(false); // ya arriba del todo
    expect(q.move(99, 1)).toBe(false); // no existe
  });

  it("aplica cooldown por usuario", () => {
    const q = new KaraokeQueue({ cooldownUserSec: 60, cooldownGlobalSec: 0 });
    q.request(1, "a", "ana");
    const second = q.checkCooldown("ana");
    expect(second.ok).toBe(false);
    expect(second.reason).toBe("user");
    expect(second.retryIn).toBeGreaterThan(0);
    expect(q.checkCooldown("luis").ok).toBe(true);
  });

  it("aplica cooldown global", () => {
    const q = new KaraokeQueue({ cooldownUserSec: 0, cooldownGlobalSec: 30 });
    q.request(1, "a", "ana");
    const check = q.checkCooldown("luis");
    expect(check.ok).toBe(false);
    expect(check.reason).toBe("global");
  });

  it("case-insensitive en usuarios", () => {
    const q = new KaraokeQueue({ cooldownUserSec: 60, cooldownGlobalSec: 0 });
    q.request(1, "a", "Ana");
    expect(q.checkCooldown("ANA").ok).toBe(false);
    expect(q.checkCooldown("ana").ok).toBe(false);
  });

  it("elimina y limpia", () => {
    const q = new KaraokeQueue({ cooldownUserSec: 0, cooldownGlobalSec: 0, limitUser: 0 });
    q.request(1, "a", "x");
    q.request(2, "b", "x");
    expect(q.remove(1)).toBe(true);
    expect(q.remove(99)).toBe(false);
    expect(q.snapshot()).toHaveLength(1);
    q.clear();
    expect(q.snapshot()).toHaveLength(0);
  });

  it("restore desde snapshot", () => {
    const q = new KaraokeQueue({ max: 5 });
    q.restore([{ number: 7, title: "siete", requestedBy: "z", queuedAt: 1 }]);
    expect(q.snapshot()[0].number).toBe(7);
    expect(q.snapshot()[0].position).toBe(1);
  });
});
