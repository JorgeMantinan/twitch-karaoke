/**
 * API REST para el panel del streamer (protegida con ADMIN_TOKEN).
 */
import { Router } from "express";
import multer from "multer";
import { spawn } from "node:child_process";
import { fetchSunoSong } from "../suno/scraper.js";
import { downloadDecryptedAudio } from "../suno/decrypt.js";
import { toMp3, tmpPath, ensureTmpDir, removeIfExists } from "../media/converter.js";
import { transcribeWords } from "../sync/whisper.js";
import { alignLyricsToLrc, wordsToLyricLines } from "../sync/aligner.js";
import { writeLrc, parseLrc } from "../sync/lrc.js";
import { getSettings, updateSettings } from "../karaoke/settings.js";
import fs from "node:fs";
import os from "node:os";
import fsp from "node:fs/promises";
import path from "node:path";

/**
 * @param {{
 *   getInstance: (ch?: string) => any,
 *   getInstances: () => Map<string, any>,
 *   channels: string[],
 *   config: typeof import("../config.js").config,
 *   settings: typeof import("../karaoke/settings.js"),
 *   updateSettings: typeof import("../karaoke/settings.js").updateSettings,
 *   applyLimitsToAll: (s: any) => void,
 *   botStatus?: { configured: boolean, ok: boolean|null, detail: string, login: string|null },
 *   recordError?: (scope: string, err: any) => void,
 *   getRuntimeErrors?: () => { t: string, scope: string, msg: string }[],
 *   startedAt?: number
 * }} ctx
 */
export function createApiRouter(ctx) {
  const r = Router();

  /** Parchea el meta.json de una carpeta de canción (alias, etc.). */
  function patchSongMetaFile(inst, number, patch) {
    try {
      const song = inst.catalog.getSong(number);
      if (!song) return;
      const file = inst.catalog.metaPath(song);
      const meta = JSON.parse(fs.readFileSync(file, "utf8"));
      Object.assign(meta, patch);
      fs.writeFileSync(file, JSON.stringify(meta, null, 2), "utf8");
    } catch {
      /* meta.json ausente o ilegible: el catálogo JSON ya lleva el cambio */
    }
  }

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 80 * 1024 * 1024 },
  });

  // las rutas de cola, historial Y catálogo son POR CANAL (?ch=;
  // opcional si solo hay uno configurado)
  function requireInstance(req, res, next) {
    const inst = ctx.getInstance(req.query.ch);
    if (!inst) {
      const many = ctx.getInstances().size > 1;
      return res.status(400).json({
        error: many ? "Falta ?ch= (hay varios canales configurados)" : "No hay canal configurado",
      });
    }
    req.inst = inst;
    next();
  }
  r.use("/queue", requireInstance);
  r.use("/songs", requireInstance);
  r.use("/import", requireInstance);
  r.use("/import-local", requireInstance);
  r.use("/import-youtube", requireInstance);
  r.use("/sync", requireInstance);
  r.use("/lyrics", requireInstance);
  r.use("/lyric-lines", requireInstance);
  r.use("/backup", requireInstance);
  r.use("/history", requireInstance);

  /** Crea carpeta de canción propia (no-Suno) a partir de un buffer de audio. */
  async function createOwnSong(inst, title, audioBuf, audioExt, lyrics, source) {
    const cat = inst.catalog;
    const number = cat.nextNumber();
    const slug =
      title
        .toLowerCase()
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40) || "cancion";
    const dirName = `${String(number).padStart(3, "0")}-${slug}`;
    const dir = path.join(cat.root, dirName);
    await fsp.mkdir(dir, { recursive: true });

    // normalizamos siempre a mp3 256k (acepta mp3/m4a/wav/ogg como entrada)
    const rawIn = tmpPath("own") + `.${audioExt || "mp3"}`;
    await fsp.writeFile(rawIn, audioBuf);
    await toMp3(rawIn, path.join(dir, "audio.mp3"));
    await removeIfExists(rawIn);

    // duración real: el servidor la necesita para saber cuándo acaba
    let duration = null;
    try {
      const { probeDurationSec } = await import("../media/converter.js");
      duration = await probeDurationSec(path.join(dir, "audio.mp3"));
    } catch {}

    if (lyrics && lyrics.trim()) await fsp.writeFile(path.join(dir, "lyrics.txt"), lyrics.trim(), "utf8");

    const meta = {
      number,
      id: `own-${Date.now().toString(36)}-${number}`,
      title,
      creator: null,
      handle: null,
      duration,
      tags: null,
      caption: null,
      model: null,
      source,
      addedAt: new Date().toISOString(),
      synced: false,
      offsetMs: 0,
      dir: dirName,
    };
    await cat.addToCatalog(meta);
    return { ...meta, hasLyrics: Boolean(lyrics && lyrics.trim()) };
  }

  function findYtDlp() {
    const local = path.join(process.cwd(), "tools", "yt-dlp.exe");
    if (fs.existsSync(local)) return local;
    return "yt-dlp";
  }

  function runYtDlp(args, cwd) {
    return new Promise((resolve, reject) => {
      const p = spawn(findYtDlp(), args, { cwd, windowsHide: true });
      let out = "";
      let err = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (err += d));
      p.on("error", reject);
      p.on("close", (code) => {
        if (code === 0) resolve(out);
        else reject(new Error(`yt-dlp salió con código ${code}: ${err.slice(-800)}`));
      });
    });
  }

  r.use((req, res, next) => {
    const t = req.query.token || req.headers["x-admin-token"];
    if (t !== ctx.config.adminToken) return res.status(401).json({ error: "token inválido" });
    next();
  });

  r.get("/config", async (req, res) => {
    const { getTunnelUrl } = await import("../tunnel.js");
    // ¿el modelo de Whisper ya está descargado en cache? (para avisar en el panel)
    const model = (ctx.config.whisperModel ?? "").replace(/\//g, "--");
    const whisperCached =
      model !== "" &&
      (fs.existsSync(path.join(os.homedir(), ".cache", "huggingface", "hub", `models--${model}`)) ||
        fs.existsSync(path.join(process.cwd(), "node_modules", ".cache", "transformers", model)));
    res.json({
      overlayToken: ctx.config.overlayToken,
      channels: ctx.channels,
      defaultChannel: ctx.channels[0],
      port: ctx.config.port,
      tunnelUrl: getTunnelUrl() || null,
      bot: ctx.botStatus ?? null,
      settings: getSettings(),
      whisperCached,
      // URL fija del streamer (redirect en manti-twitch-backend) si está configurada
      fixedUrl: ctx.config.publishUrl
        ? ctx.config.publishUrl.replace(/\/api\/public\/karaoke\/?$/, "/karaoke/overlay") +
          `?t=${ctx.config.overlayToken}`
        : null,
    });
  });

  r.get("/songs", (req, res) => {
    res.json(req.inst.catalog.listSongs().map((s) => ({
      id: s.id,
      number: s.number,
      title: s.title,
      creator: s.creator,
      duration: s.duration,
      synced: s.synced,
      dir: s.dir,
      alias: s.alias ?? null,
      hasLyrics: fs.existsSync(req.inst.catalog.lyricsTxtPath(s)),
      isSuno: /suno\.com/i.test(String(s.source ?? "")),
    })));
  });

  // copiar una canción de ESTE canal a otro (sin re-importar de Suno)
  r.post("/songs/:number/copy", async (req, res) => {
    const src = req.inst;
    const song = src.catalog.getSong(Number(req.params.number));
    if (!song) return res.status(404).json({ error: "no existe" });
    const targetChannel = String(req.body?.to ?? "").toLowerCase().replace(/^@/, "");
    if (!targetChannel || targetChannel === src.channel) {
      return res.status(400).json({ error: "Canal destino inválido (elige otro canal)" });
    }
    const target = ctx.getInstances().get(targetChannel);
    if (!target) {
      return res.status(404).json({ error: `El canal @${targetChannel} no existe` });
    }
    if (target.catalog.listSongs().some((s) => s.id === song.id)) {
      return res.status(409).json({ error: `@${targetChannel} ya tiene esa canción` });
    }
    try {
      const newNumber = target.catalog.nextNumber();
      const slug = song.dir.replace(/^\d+-/, "") || "cancion";
      const dirName = `${String(newNumber).padStart(3, "0")}-${slug}`;
      const fromDir = src.catalog.songDir(song);
      const toDir = path.join(target.catalog.root, dirName);
      await fsp.mkdir(toDir, { recursive: true });
      let copied = 0;
      for (const name of ["audio.mp3", "lyrics.lrc", "lyrics.txt", "meta.json", "cover.jpg"]) {
        const f = path.join(fromDir, name);
        if (fs.existsSync(f)) {
          await fsp.copyFile(f, path.join(toDir, name));
          copied++;
        }
      }
      const meta = {
        number: newNumber,
        id: song.id,
        title: song.title,
        creator: song.creator ?? null,
        handle: song.handle ?? null,
        duration: song.duration ?? null,
        tags: song.tags ?? null,
        caption: song.caption ?? null,
        model: song.model ?? null,
        source: song.source,
        addedAt: new Date().toISOString(),
        synced: fs.existsSync(path.join(toDir, "lyrics.lrc")),
        offsetMs: 0,
        dir: dirName,
        ...(fs.existsSync(path.join(toDir, "cover.jpg")) ? { cover: "cover.jpg" } : {}),
      };
      await target.catalog.addToCatalog(meta);
      res.json({ ok: true, song: meta, channel: targetChannel, files: copied });
    } catch (err) {
      ctx.recordError?.("copy", err);
      res.status(500).json({ error: String(err?.message ?? err) });
    }
  });

  // alias (palabra clave para pedir la canción: !cancion <alias>)
  r.post("/songs/:number/alias", async (req, res) => {
    const song = req.inst.catalog.getSong(Number(req.params.number));
    if (!song) return res.status(404).json({ error: "no existe" });
    const alias = String(req.body?.alias ?? "")
      .trim()
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/^!/, "");
    if (alias === "") {
      // limpiar alias
      await req.inst.catalog.updateCatalog(song.number, { alias: null });
      patchSongMetaFile(req.inst, song.number, { alias: null });
      return res.json({ ok: true, alias: null });
    }
    if (!/^[a-z0-9_]{1,24}$/.test(alias)) {
      return res.status(400).json({ error: "El alias solo puede llevar letras, números y _ (máx. 24)" });
    }
    const clash = req.inst.catalog.listSongs().find((s) => s.number !== song.number && s.alias === alias);
    if (clash) {
      return res.status(409).json({ error: `El alias ya lo usa la #${clash.number} «${clash.title}»` });
    }
    await req.inst.catalog.updateCatalog(song.number, { alias });
    patchSongMetaFile(req.inst, song.number, { alias });
    res.json({ ok: true, alias });
  });

  r.get("/queue", (req, res) => {
    const inst = req.inst;
    res.json({
      channel: inst.channel,
      current: inst.state.snapshot().current,
      queue: inst.queue.snapshot(),
      muted: inst.state.data.muted,
    });
  });

  r.post("/queue/request", async (req, res) => {
    const inst = req.inst;
    const number = Number(req.body?.number);
    const song = inst.catalog.getSong(number);
    if (!song) return res.status(404).json({ error: "no existe esa canción" });
    const who = String(req.body?.by ?? "panel");
    const result = inst.queue.request(song.number, song.title, who, {
      currentNumber: inst.state.data.current?.number ?? null,
      noLimit: true, // el panel es herramienta del mod: sin límite por usuario
    });
    if (!result.ok) return res.status(409).json({ error: result.reason });
    if (!inst.state.data.current || inst.state.isExpired()) {
      await inst.playNext();
    } else {
      inst.broadcastState();
    }
    res.json({ ok: true, position: result.position, channel: inst.channel });
  });

  r.post("/queue/skip", async (req, res) => {
    await req.inst.skipCurrent();
    res.json({ ok: true });
  });

  r.post("/queue/stop", async (req, res) => {
    await req.inst.stopAll();
    res.json({ ok: true });
  });

  r.post("/queue/stopcurrent", async (req, res) => {
    const did = await req.inst.stopCurrent();
    res.json({ ok: true, stopped: did });
  });

  r.post("/queue/pause", async (req, res) => {
    const did = await req.inst.pauseCurrent();
    res.json({ ok: true, paused: did });
  });

  r.post("/queue/resume", async (req, res) => {
    const did = await req.inst.resumeCurrent();
    res.json({ ok: true, resumed: did });
  });

  r.post("/queue/muted", async (req, res) => {
    const muted = Boolean(req.body?.muted);
    const value = await req.inst.setMuted(muted);
    res.json({ ok: true, muted: value });
  });

  r.post("/queue/restart", async (req, res) => {
    const did = await req.inst.restartCurrent();
    res.json({ ok: true, restarted: did });
  });

  r.post("/queue/vote", async (req, res) => {
    const by = String(req.body?.by ?? "panel");
    const result = await req.inst.castVote(by);
    res.json({ ok: true, ...result });
  });

  r.post("/queue/move", (req, res) => {
    const number = Number(req.body?.number);
    const dir = Number(req.body?.dir) < 0 ? -1 : 1;
    if (!Number.isInteger(number)) return res.status(400).json({ error: "number inválido" });
    const ok = req.inst.moveEntry(number, dir);
    res.json({ ok, moved: ok });
  });

  r.post("/queue/remove", (req, res) => {
    const number = Number(req.body?.number);
    if (!Number.isInteger(number)) return res.status(400).json({ error: "number inválido" });
    const ok = req.inst.removeEntry(number);
    res.json({ ok, removed: ok });
  });

  r.post("/queue/offset", async (req, res) => {
    const ms = Number(req.body?.offsetMs);
    if (!Number.isFinite(ms)) return res.status(400).json({ error: "offsetMs inválido" });
    await req.inst.setOffset(ms);
    res.json({ ok: true, offsetMs: ms });
  });

  r.post("/queue/next", async (req, res) => {
    const started = await req.inst.playNext();
    res.json({ ok: true, started });
  });

  // límites, votos, tema y funciones (globales: aplican a todos los canales)
  r.get("/limits", (req, res) => res.json(getSettings()));

  r.post("/limits", async (req, res) => {
    const s = await updateSettings(req.body ?? {});
    ctx.applyLimitsToAll(s);
    res.json({ ok: true, settings: s });
  });

  // importar desde enlace de Suno (sincrónico, puede tardar)
  r.post("/import", async (req, res) => {
    const url = String(req.body?.url ?? "");
    // playlist de Suno → devolvemos los ids (el panel las importa una a una)
    if (/suno\.com\/playlist\//i.test(url)) {
      try {
        const resp = await fetch(url, {
          headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0" },
        });
        const html = await resp.text();
        const ids = [...new Set([...html.matchAll(/suno\.com\/(?:song|s)\/([0-9a-f-]{36})/g)].map((m) => m[1]))];
        if (ids.length === 0) {
          return res.status(422).json({ error: "No encontré canciones en esa playlist (¿es privada?)" });
        }
        const known = new Set(req.inst.catalog.listSongs().map((s) => s.id));
        return res.json({ ok: true, type: "playlist", ids, already: ids.filter((i) => known.has(i)).length });
      } catch (err) {
        ctx.recordError?.("playlist", err);
        return res.status(500).json({ error: String(err?.message ?? err) });
      }
    }
    if (!/suno\.com\/(song|s)\//i.test(url)) {
      return res.status(400).json({ error: "No parece un enlace de Suno" });
    }
    try {
      const song = await fetchSunoSong(url);
      const cat = req.inst.catalog;
      if (cat.listSongs().some((s) => s.id === song.id)) {
        return res.status(409).json({ error: "Ya estaba en el catálogo", id: song.id });
      }
      if (!song.audioUrl) {
        return res.status(422).json({
          error: "No se encontró el audio en esa página de Suno. Copia el enlace completo con Share.",
        });
      }
      const number = cat.nextNumber();
      const slug = song.title.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
      const dirName = `${String(number).padStart(3, "0")}-${slug || "cancion"}`;
      const songDir = path.join(cat.root, dirName);
      await fsp.mkdir(songDir, { recursive: true });

      const raw = tmpPath("raw") + ".m4a";
      ensureTmpDir();
      const plain = await downloadDecryptedAudio(song.id, song.audioUrl);
      await fsp.writeFile(raw, plain);
      await toMp3(raw, path.join(songDir, "audio.mp3"));
      await removeIfExists(raw);

      // duración: la de Suno o medida con ffmpeg si viniese null
      let duration = song.duration ?? null;
      if (!duration) {
        try {
          const { probeDurationSec } = await import("../media/converter.js");
          duration = await probeDurationSec(path.join(songDir, "audio.mp3"));
        } catch {}
      }

      if (song.lyrics) await fsp.writeFile(path.join(songDir, "lyrics.txt"), song.lyrics, "utf8");

      // portada (opcional: si falla, seguimos sin ella)
      let cover;
      if (song.imageUrl) {
        try {
          const { downloadAudio } = await import("../media/converter.js");
          await downloadAudio(song.imageUrl, path.join(songDir, "cover.jpg"));
          cover = "cover.jpg";
        } catch {
          cover = undefined;
        }
      }

      const meta = {
        number, id: song.id, title: song.title, creator: song.creator, handle: song.handle,
        duration, tags: song.tags, caption: song.caption, model: song.model,
        source: url, addedAt: new Date().toISOString(), synced: false, offsetMs: 0, dir: dirName,
        ...(cover ? { cover } : {}),
      };
      await cat.addToCatalog(meta);
      res.json({ ok: true, song: { ...meta, hasLyrics: Boolean(song.lyrics) } });
    } catch (err) {
      console.error("[import] fallo:", err);
      ctx.recordError?.("import", err);
      res.status(500).json({ error: String(err?.message ?? err) });
    }
  });

  // sincronizar letra con Whisper (puede tardar minutos)
  r.post("/sync/:number", async (req, res) => {
    const number = Number(req.params.number);
    const cat = req.inst.catalog;
    const song = cat.getSong(number);
    if (!song) return res.status(404).json({ error: "no existe" });
    if (!fs.existsSync(cat.lyricsTxtPath(song))) {
      return res.status(422).json({
        error:
          "Esta canción no tiene letra. Pulsa «Transcribir» para que la IA la genere desde el audio, o pégala en el editor.",
      });
    }
    try {
      const lyrics = await fsp.readFile(cat.lyricsTxtPath(song), "utf8");
      const { words } = await transcribeWords(cat.audioPath(song));
      const { lines, stats } = alignLyricsToLrc(lyrics, words);
      const lrcText = writeLrc(lines, { info: { ti: song.title, ar: song.creator ?? "" } });
      await fsp.writeFile(cat.lrcPath(song), lrcText, "utf8");
      await cat.updateCatalog(number, { synced: true });
      res.json({ ok: true, lines: lines.length, stats });
    } catch (err) {
      ctx.recordError?.("sync", err);
      res.status(500).json({ error: String(err?.message ?? err) });
    }
  });

  // transcripción automática: genera letra + LRC desde el audio (sin letra previa)
  // La IA (Whisper local) transcribe lo que canta; la calidad es buena en voz clara
  // y aproximada en coros rápidos — se puede corregir después en el editor.
  r.post("/songs/:number/transcribe", async (req, res) => {
    const cat = req.inst.catalog;
    const song = cat.getSong(Number(req.params.number));
    if (!song) return res.status(404).json({ error: "no existe" });
    try {
      const { words } = await transcribeWords(cat.audioPath(song));
      if (words.length === 0) {
        return res.status(422).json({ error: "Whisper no oyó voz en este audio (¿instrumental?)" });
      }
      const lines = wordsToLyricLines(words);
      // lyrics.txt = la transcripción (editable; sirve para re-sincronizar con aligner)
      const txt = lines.map((l) => l.text).join("\n");
      await fsp.writeFile(cat.lyricsTxtPath(song), txt + "\n", "utf8");
      await fsp.writeFile(
        cat.lrcPath(song),
        writeLrc(lines, { info: { ti: song.title, ar: song.creator ?? "", ve: "whisper-auto" } }),
        "utf8"
      );
      await cat.updateCatalog(song.number, { synced: true });
      res.json({
        ok: true,
        lines: lines.length,
        words: words.length,
        sample: lines.slice(0, 3).map((l) => l.text),
      });
    } catch (err) {
      ctx.recordError?.("transcribe", err);
      res.status(500).json({ error: String(err?.message ?? err) });
    }
  });

  // guardar la letra en bruto de una canción (para propias sin lyrics.txt)
  r.post("/songs/:number/lyrics-txt", async (req, res) => {
    const cat = req.inst.catalog;
    const song = cat.getSong(Number(req.params.number));
    if (!song) return res.status(404).json({ error: "no existe" });
    const text = String(req.body?.text ?? "").trim();
    if (text.length < 10) {
      return res.status(400).json({ error: "La letra es demasiado corta" });
    }
    await fsp.writeFile(cat.lyricsTxtPath(song), text + "\n", "utf8");
    res.json({ ok: true, chars: text.length });
  });

  r.get("/songs/:number/lyrics-txt", (req, res) => {
    const cat = req.inst.catalog;
    const song = cat.getSong(Number(req.params.number));
    if (!song) return res.status(404).json({ error: "no existe" });
    try {
      res.json({ text: fs.readFileSync(cat.lyricsTxtPath(song), "utf8") });
    } catch {
      res.json({ text: "" });
    }
  });

  // eliminar una canción del catálogo del canal (carpeta incluida)
  r.delete("/songs/:number", async (req, res) => {
    const inst = req.inst;
    const song = inst.catalog.getSong(Number(req.params.number));
    if (!song) return res.status(404).json({ error: "no existe" });
    try {
      // si estaba sonando o en cola, la sacamos para no dejar fantasmas
      if (inst.state.data.current?.number === song.number) {
        await inst.stopCurrent();
      }
      inst.queue.remove(song.number);
      inst.broadcastState();
      const catalog = inst.catalog.listSongs().filter((s) => s.number !== song.number);
      await fsp.writeFile(inst.catalog.catalogFile(), JSON.stringify(catalog, null, 2), "utf8");
      await fsp.rm(inst.catalog.songDir(song), { recursive: true, force: true });
      res.json({ ok: true, removed: song.number });
    } catch (err) {
      ctx.recordError?.("delete-song", err);
      res.status(500).json({ error: String(err?.message ?? err) });
    }
  });

  // reparar: vuelve a bajar la letra desde Suno (source en meta) y resincroniza.
  // Útil cuando lyrics.txt quedó corrupto/parcial (p. ej. se cerró el panel a mitad).
  r.post("/songs/:number/repair", async (req, res) => {
    const inst = req.inst;
    const cat = inst.catalog;
    const song = cat.getSong(Number(req.params.number));
    if (!song) return res.status(404).json({ error: "no existe" });
    if (!song.source || !/suno\.com/i.test(String(song.source))) {
      return res.status(422).json({
        error: "Esta canción no tiene enlace de Suno en su origen (es propia). Pega la letra en el editor y pulsa Re-sinc.",
      });
    }
    try {
      const info = await fetchSunoSong(song.source);
      if (!info.lyrics) {
        return res.status(422).json({ error: "Suno no devolvió letra para esa canción" });
      }
      await fsp.writeFile(cat.lyricsTxtPath(song), info.lyrics.trim() + "\n", "utf8");
      const { words } = await transcribeWords(cat.audioPath(song));
      const { lines, stats } = alignLyricsToLrc(info.lyrics, words);
      await fsp.writeFile(
        cat.lrcPath(song),
        writeLrc(lines, { info: { ti: song.title, ar: song.creator ?? "" } }),
        "utf8"
      );
      await cat.updateCatalog(song.number, { synced: true });
      res.json({
        ok: true,
        title: info.title,
        lines: lines.length,
        stats,
        sample: lines.slice(0, 3).map((l) => l.text),
      });
    } catch (err) {
      ctx.recordError?.("repair", err);
      res.status(500).json({ error: String(err?.message ?? err) });
    }
  });

  r.get("/lyrics/:number", (req, res) => {
    const cat = req.inst.catalog;
    const song = cat.getSong(Number(req.params.number));
    if (!song) return res.status(404).end();
    try {
      const lrc = fs.readFileSync(cat.lrcPath(song), "utf8");
      res.type("text/plain").send(lrc);
    } catch {
      res.status(404).end();
    }
  });

  // ---- historial (por canal) ----
  r.get("/history", requireInstance, (req, res) => {
    const h = req.inst.history ?? { list: () => [], stats: () => ({ total: 0, today: 0, topUsers: [] }) };
    res.json({ channel: req.inst.channel, entries: h.list(15), stats: h.stats() });
  });

  // ---- estado del sistema (agrega todos los canales) ----
  r.get("/health", (req, res) => {
    let songsMB = 0;
    const channels = [...ctx.getInstances().values()].map((inst) => {
      let count = 0;
      for (const s of inst.catalog.listSongs()) {
        count++;
        const f = inst.catalog.audioPath(s);
        if (fs.existsSync(f)) songsMB += fs.statSync(f).size / (1024 * 1024);
      }
      const cur = inst.state.snapshot().current;
      return {
        channel: inst.channel,
        songs: count,
        current: cur ? { number: cur.number, title: cur.title } : null,
        queueLen: inst.queue.snapshot().length,
      };
    });
    res.json({
      uptimeSec: Math.round((Date.now() - (ctx.startedAt ?? Date.now())) / 1000),
      songsMB: Math.round(songsMB * 10) / 10,
      channels,
      bot: ctx.botStatus ?? null,
      errors: ctx.getRuntimeErrors ? ctx.getRuntimeErrors() : [],
    });
  });

  // ---- backup del catálogo del canal (sin audios) ----
  r.get("/backup", async (req, res) => {
    try {
      const cat = req.inst.catalog;
      const JSZip = (await import("jszip")).default;
      const zip = new JSZip();
      const songs = cat.listSongs();
      zip.file("catalog.json", JSON.stringify(songs, null, 2));
      for (const s of songs) {
        for (const name of ["lyrics.lrc", "lyrics.txt", "meta.json", "cover.jpg"]) {
          const f = path.join(cat.songDir(s), name);
          if (fs.existsSync(f)) zip.file(`${s.dir}/${name}`, fs.readFileSync(f));
        }
      }
      const buf = await zip.generateAsync({ type: "nodebuffer" });
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="karaoke-backup-${req.inst.channel}.zip"`
      );
      res.setHeader("Content-Type", "application/zip");
      res.send(buf);
    } catch (err) {
      ctx.recordError?.("backup", err);
      res.status(500).json({ error: String(err?.message ?? err) });
    }
  });

  // ---- editor de letra línea a línea ----
  r.get("/lyric-lines/:number", (req, res) => {
    const cat = req.inst.catalog;
    const song = cat.getSong(Number(req.params.number));
    if (!song) return res.status(404).json({ error: "no existe" });
    try {
      const text = fs.readFileSync(cat.lrcPath(song), "utf8");
      res.json({ lines: parseLrc(text) });
    } catch {
      res.status(404).json({ error: "sin letra sincronizada todavía" });
    }
  });

  r.post("/lyrics/:number", async (req, res) => {
    const cat = req.inst.catalog;
    const song = cat.getSong(Number(req.params.number));
    if (!song) return res.status(404).json({ error: "no existe" });
    const lines = req.body?.lines;
    if (!Array.isArray(lines) || lines.length === 0) {
      return res.status(400).json({ error: "lines inválido" });
    }
    try {
      const clean = lines
        .filter((l) => l && typeof l.text === "string" && Number.isFinite(Number(l.start)))
        .map((l) => ({
          start: Number(l.start),
          text: String(l.text),
          words: Array.isArray(l.words)
            ? l.words
                .filter((w) => w && Number.isFinite(Number(w.start)))
                .map((w) => ({ start: Number(w.start), text: String(w.text ?? "") }))
            : undefined,
        }))
        .sort((a, b) => a.start - b.start);
      await fsp.writeFile(cat.lrcPath(song), writeLrc(clean, { info: { ti: song.title, ar: song.creator ?? "" } }), "utf8");
      res.json({ ok: true, lines: clean.length });
    } catch (err) {
      res.status(500).json({ error: String(err?.message ?? err) });
    }
  });

  // ---- re-descargar portada de Suno (canciones antiguas sin cover) ----
  r.post("/songs/:number/cover", async (req, res) => {
    const cat = req.inst.catalog;
    const song = cat.getSong(Number(req.params.number));
    if (!song) return res.status(404).json({ error: "no existe" });
    try {
      const info = await fetchSunoSong(song.source);
      if (!info.imageUrl) return res.status(404).json({ error: "Suno no devolvió portada" });
      const { downloadAudio } = await import("../media/converter.js");
      const dest = path.join(cat.songDir(song), "cover.jpg");
      await downloadAudio(info.imageUrl, dest);
      await cat.updateCatalog(song.number, { cover: "cover.jpg" });
      res.json({ ok: true, cover: "cover.jpg" });
    } catch (err) {
      ctx.recordError?.("cover", err);
      res.status(500).json({ error: String(err?.message ?? err) });
    }
  });

  // ---- canciones propias: MP3 subido (multer) ----
  r.post("/import-local", upload.single("audio"), async (req, res) => {
    try {
      const title = String(req.body?.title ?? "").trim();
      const lyrics = String(req.body?.lyrics ?? "");
      if (!title) return res.status(400).json({ error: "Falta el título" });
      if (!req.file) return res.status(400).json({ error: "Falta el fichero de audio" });
      const ext = (req.file.originalname ?? "audio.mp3").split(".").pop().toLowerCase();
      const meta = await createOwnSong(req.inst, title, req.file.buffer, ext, lyrics, "local");
      res.json({ ok: true, song: meta });
    } catch (err) {
      ctx.recordError?.("import-local", err);
      res.status(500).json({ error: String(err?.message ?? err) });
    }
  });

  // ---- canciones propias: YouTube vía yt-dlp ----
  r.post("/import-youtube", async (req, res) => {
    const url = String(req.body?.url ?? "").trim();
    const titleOverride = String(req.body?.title ?? "").trim();
    const lyrics = String(req.body?.lyrics ?? "");
    if (!/youtube\.com|youtu\.be/i.test(url)) {
      return res.status(400).json({ error: "No parece un enlace de YouTube" });
    }
    try {
      // carpeta temporal de descarga
      const tmpDir = tmpPath("yt");
      await fsp.mkdir(tmpDir, { recursive: true });
      ensureTmpDir();

      // título del vídeo
      let title = titleOverride;
      if (!title) {
        const t = await runYtDlp(["--skip-download", "--no-playlist", "--print", "title", url], tmpDir);
        title = t.trim().split("\n").pop() || "Canción YouTube";
      }

      // descarga + conversión a mp3 con el ffmpeg que lleve yt-dlp (o el nuestro)
      await runYtDlp(
        ["-x", "--audio-format", "mp3", "--audio-quality", "0", "--no-playlist", "-o", "audio.%(ext)s", url],
        tmpDir
      );
      const mp3 = path.join(tmpDir, "audio.mp3");
      if (!fs.existsSync(mp3)) throw new Error("yt-dlp no produjo audio.mp3");
      const buf = await fsp.readFile(mp3);

      const meta = await createOwnSong(req.inst, title, buf, "mp3", lyrics, url);
      await fsp.rm(tmpDir, { recursive: true, force: true });
      res.json({ ok: true, song: meta });
    } catch (err) {
      ctx.recordError?.("import-youtube", err);
      res.status(500).json({ error: String(err?.message ?? err) });
    }
  });

  return r;
}
