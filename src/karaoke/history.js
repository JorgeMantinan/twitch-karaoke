/**
 * Historial de canciones sonadas + estadísticas ligeras.
 * Persistido en state/history.json (últimas 50).
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

const DIR = path.join(process.cwd(), "state");
const LEGACY_FILE = path.join(DIR, "history.json");
const MAX = 50;

export class History {
  /** @param {string} [channel] */
  constructor(channel) {
    this.file = channel ? path.join(DIR, `history-${channel}.json`) : LEGACY_FILE;
    /** @type {{ number:number, title:string, requestedBy:string|null, playedAt:number }[]} */
    this.entries = [];
    this._load();
  }

  _load() {
    try {
      let file = this.file;
      if (!fs.existsSync(file) && this.file !== LEGACY_FILE && fs.existsSync(LEGACY_FILE)) {
        fs.copyFileSync(LEGACY_FILE, file);
      }
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (Array.isArray(raw)) this.entries = raw.slice(0, MAX);
    } catch {}
  }

  async _persist() {
    await fsp.mkdir(DIR, { recursive: true });
    await fsp.writeFile(this.file, JSON.stringify(this.entries.slice(0, MAX), null, 2), "utf8");
  }

  /** Registra una canción que empieza a sonar. */
  async record(number, title, requestedBy) {
    this.entries.unshift({
      number,
      title,
      requestedBy: requestedBy ?? null,
      playedAt: Date.now(),
    });
    this.entries = this.entries.slice(0, MAX);
    await this._persist();
  }

  /** Últimas n canciones (más recientes primero). */
  list(n = 10) {
    return this.entries.slice(0, n);
  }

  /** Estadísticas rápidas. */
  stats() {
    const byUser = {};
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    let today = 0;
    for (const e of this.entries) {
      const u = (e.requestedBy ?? "desconocido").toLowerCase();
      byUser[u] = (byUser[u] ?? 0) + 1;
      if (e.playedAt >= todayStart.getTime()) today++;
    }
    const topUsers = Object.entries(byUser)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([user, plays]) => ({ user, plays }));
    return { total: this.entries.length, today, topUsers };
  }
}
