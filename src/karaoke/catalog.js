/**
 * Catálogo de canciones POR CANAL (multi-streamer).
 * Cada canal vive en songs/<canal>/ con su catalog.json y sus carpetas.
 * El catálogo de la raíz songs/catalog.json (instalación antigua de un
 * solo canal) se migra automáticamente a songs/<primer-canal>/ al arrancar.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

const SONGS_ROOT = path.join(process.cwd(), "songs");

export class ChannelCatalog {
  /** @param {string} channel */
  constructor(channel) {
    this.channel = channel;
    this.root = path.join(SONGS_ROOT, channel);
    this._migrateLegacy();
  }

  /** Migra el catálogo antiguo de la raíz a songs/<canal>/ (solo la primera vez). */
  _migrateLegacy() {
    const legacyCatalog = path.join(SONGS_ROOT, "catalog.json");
    const target = path.join(this.root, "catalog.json");
    if (fs.existsSync(target) || !fs.existsSync(legacyCatalog)) return;
    fs.mkdirSync(this.root, { recursive: true });
    let entries = [];
    try {
      entries = JSON.parse(fs.readFileSync(legacyCatalog, "utf8"));
    } catch {}
    for (const e of entries) {
      if (!e.dir) continue;
      const from = path.join(SONGS_ROOT, e.dir);
      const to = path.join(this.root, e.dir);
      if (fs.existsSync(from) && !fs.existsSync(to)) {
        try {
          fs.renameSync(from, to);
        } catch (err) {
          console.error(`[catalog] no pude mover ${e.dir}:`, err.message);
        }
      }
    }
    try {
      fs.renameSync(legacyCatalog, target);
      console.log(`[catalog] catálogo existente migrado a songs/${this.channel}/ (${entries.length} canciones)`);
    } catch (err) {
      console.error("[catalog] fallo al migrar catalog.json:", err.message);
    }
  }

  catalogFile() {
    return path.join(this.root, "catalog.json");
  }

  /**
   * @returns {any[]}
   */
  listSongs() {
    try {
      const arr = JSON.parse(fs.readFileSync(this.catalogFile(), "utf8"));
      return Array.isArray(arr) ? arr.sort((a, b) => a.number - b.number) : [];
    } catch {
      return [];
    }
  }

  /**
   * @param {number} number
   */
  getSong(number) {
    return this.listSongs().find((s) => s.number === number) ?? null;
  }

  songDir(meta) {
    return path.join(this.root, meta.dir);
  }

  audioPath(meta) {
    return path.join(this.songDir(meta), "audio.mp3");
  }

  lrcPath(meta) {
    return path.join(this.songDir(meta), "lyrics.lrc");
  }

  lyricsTxtPath(meta) {
    return path.join(this.songDir(meta), "lyrics.txt");
  }

  metaPath(meta) {
    return path.join(this.songDir(meta), "meta.json");
  }

  nextNumber() {
    return this.listSongs().reduce((max, c) => Math.max(max, c.number || 0), 0) + 1;
  }

  /**
   * @param {any} entry
   */
  async addToCatalog(entry) {
    const catalog = this.listSongs();
    if (catalog.some((c) => c.id === entry.id || c.number === entry.number)) {
      throw new Error(`El catálogo ya tiene la entrada ${entry.number}/${entry.id}`);
    }
    catalog.push(entry);
    catalog.sort((a, b) => a.number - b.number);
    await fsp.mkdir(this.root, { recursive: true });
    await fsp.writeFile(this.catalogFile(), JSON.stringify(catalog, null, 2), "utf8");
    return entry;
  }

  /**
   * @param {number} number
   * @param {object} patch
   */
  async updateCatalog(number, patch) {
    const catalog = this.listSongs();
    const idx = catalog.findIndex((c) => c.number === number);
    if (idx === -1) throw new Error(`No existe la canción #${number}`);
    catalog[idx] = { ...catalog[idx], ...patch };
    await fsp.mkdir(this.root, { recursive: true });
    await fsp.writeFile(this.catalogFile(), JSON.stringify(catalog, null, 2), "utf8");
    return catalog[idx];
  }
}
