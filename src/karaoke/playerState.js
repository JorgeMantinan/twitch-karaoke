/**
 * Estado del reproductor: canción actual, reproducción activa, persistencia JSON.
 * El overlay se sincroniza con esto al conectarse (resync tras recarga de OBS).
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

const STATE_DIR = path.join(process.cwd(), "state");
const LEGACY_FILE = path.join(STATE_DIR, "karaoke-state.json");

/**
 * @typedef {{
 *   current: null | {
 *     number: number, title: string, requestedBy: string|null,
 *     startedAt: number, durationSec: number|null, lrc: any[]|null, offsetMs: number
 *   },
 *   queue: import("./queue.js").QueueEntry[]
 * }} PersistedState
 */

export class PlayerState {
  /**
   * @param {string} [channel] nombre de canal (multi-streamer); sin él usa el fichero legacy
   */
  constructor(channel) {
    this.channel = channel ?? null;
    this.file = channel
      ? path.join(STATE_DIR, `karaoke-state-${channel}.json`)
      : LEGACY_FILE;
    /** @type {PersistedState & { muted?: boolean }} */
    this.data = { current: null, queue: [], muted: false };
    this._load();
  }

  _load() {
    try {
      let file = this.file;
      // migración: la primera vez que un canal pide su fichero, hereda el legacy
      if (!fs.existsSync(file) && this.channel && fs.existsSync(LEGACY_FILE)) {
        fs.copyFileSync(LEGACY_FILE, file);
      }
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (raw && typeof raw === "object") {
        this.data.queue = Array.isArray(raw.queue) ? raw.queue : [];
        this.data.muted = Boolean(raw.muted);
        // La canción "en curso" NO se restaura tras un reinicio: startedAt sería
        // viejo y el overlay reanudaría a mitad de tema (y la cola se quedaba
        // bloqueada esperando que acabara una canción fantasma).
        if (raw.current) {
          console.log(
            `[estado] canción #${raw.current.number} que estaba sonando al cerrar NO se reanuda (se limpia); la cola sí se conserva`
          );
        }
      }
    } catch {
      /* primera ejecución */
    }
  }

  async persist() {
    await fsp.mkdir(STATE_DIR, { recursive: true });
    await fsp.writeFile(this.file, JSON.stringify(this.data, null, 2), "utf8");
  }

  /**
   * Inicia una canción.
   * @param {number} number
   * @param {string} title
   * @param {string|null} requestedBy
   * @param {any[]|null} lrc
   * @param {number} durationSec
   * @param {number} offsetMs
   */
  async play(number, title, requestedBy, lrc, durationSec, offsetMs = 0) {
    this.data.current = {
      number,
      title,
      requestedBy,
      startedAt: Date.now(),
      durationSec: durationSec ?? null,
      lrc,
      offsetMs,
      paused: false,
      pausedAt: null,
    };
    await this.persist();
  }

  /** Pausa la canción actual (congela el tiempo transcurrido). */
  async pause() {
    if (!this.data.current || this.data.current.paused) return false;
    this.data.current.paused = true;
    this.data.current.pausedAt = Date.now();
    await this.persist();
    return true;
  }

  /** Reanuda la canción pausada. */
  async resume() {
    if (!this.data.current || !this.data.current.paused) return false;
    this.data.current.paused = false;
    this.data.current.pausedAt = null;
    await this.persist();
    return true;
  }

  async stop() {
    this.data.current = null;
    await this.persist();
  }

  /** Cambia el offset global (ms) de la canción actual. */
  async setOffset(offsetMs) {
    if (this.data.current) {
      this.data.current.offsetMs = offsetMs;
      await this.persist();
    }
  }

  /**
   * Segundos transcurridos de la canción actual (0 si no hay).
   * Si está pausada, se congela el momento de la pausa.
   */
  elapsedSec() {
    if (!this.data.current) return 0;
    const end = this.data.current.paused && this.data.current.pausedAt
      ? this.data.current.pausedAt
      : Date.now();
    return (end - this.data.current.startedAt) / 1000;
  }

  /** ¿Ha terminado la canción actual por tiempo? (no caduca si está pausada) */
  isExpired(nowMs = Date.now()) {
    if (!this.data.current) return false;
    if (this.data.current.paused) return false;
    if (!this.data.current.durationSec) return false;
    return nowMs - this.data.current.startedAt > (this.data.current.durationSec + 2) * 1000;
  }

  /**
   * Variante conservadora para el ticker de seguridad: solo salta si la
   * canción lleva MUCHO tiempo vencida (el overlay "ended" es la vía principal;
   * esto cubre overlay desconectado y buffers lentos del túnel).
   */
  isStale(nowMs = Date.now()) {
    if (!this.data.current) return false;
    if (this.data.current.paused) return false;
    if (!this.data.current.durationSec) return false;
    return nowMs - this.data.current.startedAt > (this.data.current.durationSec + 20) * 1000;
  }

  /** Cambia el estado de silencio global (no pausa: la letra sigue avanzando). */
  async setMuted(muted) {
    this.data.muted = Boolean(muted);
    await this.persist();
    return this.data.muted;
  }

  /**
   * Snapshot para clientes que se conectan (overlay / panel).
   */
  snapshot() {
    return {
      current: this.data.current
        ? { ...this.data.current, elapsedSec: this.elapsedSec() }
        : null,
      muted: this.data.muted,
    };
  }
}
