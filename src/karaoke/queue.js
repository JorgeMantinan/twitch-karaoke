/**
 * Cola de karaoke: canción actual + peticiones pendientes + cooldowns.
 * Estado en memoria; persistencia JSON aparte (playerState).
 */

/** @typedef {{ number:number, title:string, requestedBy:string|null, queuedAt:number }} QueueEntry */

export class KaraokeQueue {
  /**
   * @param {{ max?: number, cooldownUserSec?: number, cooldownGlobalSec?: number, limitUser?: number, limitSub?: number }} [opts]
   */
  constructor(opts = {}) {
    this.max = opts.max ?? 10;
    this.cooldownUserSec = opts.cooldownUserSec ?? 30;
    this.cooldownGlobalSec = opts.cooldownGlobalSec ?? 10;
    /** límite de entradas en cola por usuario (0 = sin límite) */
    this.limitUser = opts.limitUser ?? 1;
    /** límite para subs/VIPs (0 = sin límite) */
    this.limitSub = opts.limitSub ?? 0;
    /** @type {QueueEntry[]} */
    this.entries = [];
    /** @type {Map<string, number>} último uso por usuario */
    this.lastUserUse = new Map();
    /** @type {number} */
    this.lastGlobalUse = 0;
  }

  /** Aplica límites nuevos desde el panel. */
  setLimits(limitUser, limitSub) {
    this.limitUser = Math.max(0, limitUser);
    this.limitSub = Math.max(0, limitSub);
  }

  /**
   * Comprueba cooldowns sin consumirlos.
   * @param {string} user
   * @returns {{ ok: boolean, reason?: string, retryIn?: number }}
   */
  checkCooldown(user) {
    const now = Date.now() / 1000;
    const userLast = this.lastUserUse.get(user.toLowerCase()) ?? 0;
    if (now - userLast < this.cooldownUserSec) {
      return { ok: false, reason: "user", retryIn: Math.ceil(this.cooldownUserSec - (now - userLast)) };
    }
    if (now - this.lastGlobalUse < this.cooldownGlobalSec) {
      return { ok: false, reason: "global", retryIn: Math.ceil(this.cooldownGlobalSec - (now - this.lastGlobalUse)) };
    }
    return { ok: true };
  }

  /** Marca el uso de cooldown (llamar solo cuando se acepta la petición). */
  consumeCooldown(user) {
    const now = Date.now() / 1000;
    this.lastUserUse.set(user.toLowerCase(), now);
    this.lastGlobalUse = now;
  }

  /**
   * Añade una petición a la cola.
   * @param {number} number
   * @param {string} title
   * @param {string|null} requestedBy
   * @param {{ currentNumber?: number|null, isSub?: boolean, isVip?: boolean, noLimit?: boolean }} [opts]
   *   currentNumber: canción sonando ahora (rechaza duplicado "playing")
   *   isSub/isVip: usa el límite alto de subs
   *   noLimit: salta el límite por usuario (panel/mods)
   * @returns {{ ok: boolean, reason?: string, entry?: QueueEntry, position?: number, limit?: number }}
   */
  request(number, title, requestedBy, opts = {}) {
    if (opts.currentNumber != null && opts.currentNumber === number) {
      return { ok: false, reason: "playing" };
    }
    const dup = this.entries.find((e) => e.number === number);
    if (dup) {
      return { ok: false, reason: "duplicate" };
    }
    // límite de entradas por usuario (subs/VIPs pueden tener el suyo; 0 = ilimitado)
    if (!opts.noLimit && requestedBy) {
      const limit = opts.isSub || opts.isVip ? this.limitSub : this.limitUser;
      if (limit > 0) {
        const mine = this.entries.filter(
          (e) => (e.requestedBy ?? "").toLowerCase() === requestedBy.toLowerCase()
        ).length;
        if (mine >= limit) {
          return { ok: false, reason: "userlimit", limit };
        }
      }
    }
    if (this.entries.length >= this.max) {
      return { ok: false, reason: "full" };
    }
    const entry = {
      number,
      title,
      requestedBy: requestedBy ?? null,
      queuedAt: Date.now(),
    };
    this.entries.push(entry);
    this.consumeCooldown(requestedBy ?? "?");
    return { ok: true, entry, position: this.entries.length };
  }

  /**
   * Mueve una entrada de la cola arriba (-1) o abajo (+1).
   * @param {number} number
   * @param {number} dir -1 | +1
   */
  move(number, dir) {
    const idx = this.entries.findIndex((e) => e.number === number);
    if (idx === -1) return false;
    const to = idx + (dir < 0 ? -1 : 1);
    if (to < 0 || to >= this.entries.length) return false;
    const [entry] = this.entries.splice(idx, 1);
    this.entries.splice(to, 0, entry);
    return true;
  }

  /**
   * Saca la siguiente de la cola (FIFO).
   * @returns {QueueEntry|null}
   */
  shift() {
    return this.entries.shift() ?? null;
  }

  /**
   * Elimina una entrada por número.
   * @param {number} number
   */
  remove(number) {
    const idx = this.entries.findIndex((e) => e.number === number);
    if (idx === -1) return false;
    this.entries.splice(idx, 1);
    return true;
  }

  clear() {
    this.entries = [];
  }

  /**
   * Snapshot para el overlay/panel.
   */
  snapshot() {
    return this.entries.map((e, i) => ({ ...e, position: i + 1 }));
  }

  /**
   * Restaura desde snapshot (tras reinicio).
   * @param {QueueEntry[]} entries
   */
  restore(entries) {
    this.entries = Array.isArray(entries) ? entries.slice(0, this.max) : [];
  }
}
