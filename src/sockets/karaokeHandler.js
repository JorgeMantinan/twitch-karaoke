/**
 * Controlador de karaoke POR CANAL (multi-streamer).
 * Cada canal tiene su cola, estado, votos, historial y sala Socket.IO
 * `karaoke:{channel}`. La autenticación y el registro de conexiones viven
 * en server.js; aquí solo se expone `bindOverlaySocket` + las acciones.
 */
import fs from "node:fs";
import path from "node:path";
import { parseLrc } from "../sync/lrc.js";
import { VoteBox } from "../karaoke/votes.js";

/**
 * @param {import("socket.io").Server} io
 * @param {{
 *   channel: string,
 *   queue: import("../karaoke/queue.js").KaraokeQueue,
 *   state: import("../karaoke/playerState.js").PlayerState,
 *   catalog: typeof import("../karaoke/catalog.js"),
 *   settings: typeof import("../karaoke/settings.js"),
 *   history?: import("../karaoke/history.js").History,
 *   onSongStart?: (entry: any, meta: any) => void
 * }} ctx
 */
export function createChannelController(io, ctx) {
  const { channel, queue, state, catalog, settings } = ctx;
  const room = `karaoke:${channel}`;
  const votes = new VoteBox(settings.getSettings().votesToSkip);
  const history = ctx.history ?? null;

  /**
   * Estado completo del canal (para el que se conecta o cambia de canal).
   */
  function fullState() {
    const cur = state.data.current;
    const s = settings.getSettings();
    const snapshot = state.snapshot();
    if (snapshot.current) {
      const meta = catalog.getSong(snapshot.current.number);
      snapshot.current.coverUrl =
        meta?.cover && process.env.OVERLAY_TOKEN ? assetUrl("cover", meta.number) : null;
    }
    return {
      ...snapshot,
      channel,
      queue: queue.snapshot(),
      offsetMs: cur?.offsetMs ?? 0,
      votes: cur ? votes.peek(cur.number) : { count: 0, threshold: votes.threshold },
      theme: s.theme,
      features: s.features,
      serverNow: Date.now(),
    };
  }

  /** URL de audio/portada para el overlay de ESTE canal. */
  function assetUrl(kind, number) {
    const t = process.env.OVERLAY_TOKEN;
    return kind === "cover" ? `/cover/${number}?t=${t}&ch=${channel}` : `/audio/${number}?t=${t}&ch=${channel}`;
  }

  function broadcastState() {
    io.to(room).emit("state", fullState());
  }

  /** Enlaza el socket de un overlay YA unido a la sala: escucha cuándo acaba el audio. */
  function bindOverlaySocket(socket) {
    socket.on("ended", () => {
      ctx.onEnded?.();
    });
  }

  /**
   * Inicia la siguiente canción de la cola (si no hay ninguna sonando).
   * @returns {Promise<boolean>} true si empezó alguna
   */
  async function playNext() {
    if (state.data.current && !state.isExpired()) return false;
    const entry = queue.shift();
    if (!entry) {
      if (state.data.current) {
        await state.stop();
        io.to(room).emit("end", { number: state.data.current?.number });
      }
      broadcastState();
      return false;
    }
    const meta = catalog.getSong(entry.number);
    if (!meta) {
      return playNext();
    }
    // reparación perezosa: si la canción no tiene duración (import propios
    // antiguos), la medimos ahora para que el servidor sepa cuándo acaba
    if (!meta.duration) {
      try {
        const { probeDurationSec } = await import("../media/converter.js");
        const d = await probeDurationSec(catalog.audioPath(meta));
        if (d) {
          meta.duration = d;
          await catalog.updateCatalog(meta.number, { duration: d });
          console.log(`[${channel}] duración de #${meta.number} reparada: ${d.toFixed(1)}s`);
        }
      } catch {}
    }
    votes.reset();
    const lrc = readLrcSafe(meta);
    await state.play(meta.number, meta.title, entry.requestedBy, lrc, meta.duration, meta.offsetMs ?? 0);
    if (history) history.record(meta.number, meta.title, entry.requestedBy).catch(() => {});
    io.to(room).emit("play", {
      number: meta.number,
      title: meta.title,
      requestedBy: entry.requestedBy,
      audioUrl: assetUrl("audio", meta.number),
      coverUrl: meta.cover ? assetUrl("cover", meta.number) : null,
      lrc,
      offsetMs: meta.offsetMs ?? 0,
      durationSec: meta.duration,
      serverNow: Date.now(),
    });
    ctx.onSongStart?.(entry, meta);
    broadcastState();
    return true;
  }

  async function skipCurrent() {
    const cur = state.data.current;
    await state.stop();
    io.to(room).emit("skip", { number: cur?.number });
    await playNext();
    if (!state.data.current) broadcastState();
  }

  async function stopAll() {
    queue.clear();
    await state.stop();
    io.to(room).emit("stop", {});
    broadcastState();
  }

  async function stopCurrent() {
    const cur = state.data.current;
    await state.stop();
    io.to(room).emit("stop", { keepQueue: true, number: cur?.number });
    broadcastState();
    return Boolean(cur);
  }

  async function pauseCurrent() {
    const did = await state.pause();
    if (did) {
      io.to(room).emit("pause", {});
      broadcastState();
    }
    return did;
  }

  async function resumeCurrent() {
    const did = await state.resume();
    if (did) {
      io.to(room).emit("resume", {});
      broadcastState();
    }
    return did;
  }

  async function setMuted(muted) {
    const value = await state.setMuted(muted);
    io.to(room).emit("muted", { muted: value });
    broadcastState();
    return value;
  }

  async function setOffset(offsetMs) {
    await state.setOffset(offsetMs);
    io.to(room).emit("offset", { offsetMs });
  }

  async function restartCurrent() {
    const cur = state.data.current;
    if (!cur) return false;
    cur.startedAt = Date.now();
    cur.paused = false;
    cur.pausedAt = null;
    await state.persist();
    io.to(room).emit("restart", { number: cur.number });
    broadcastState();
    return true;
  }

  async function castVote(user) {
    const cur = state.data.current;
    if (!cur) return { count: 0, threshold: votes.threshold, done: false, changedSong: false };
    const r = votes.enter(user, cur.number);
    io.to(room).emit("votes", { count: r.count, threshold: r.threshold, songNumber: cur.number });
    broadcastState();
    if (r.done) {
      console.log(`[${channel}] votos umbral (${r.count}/${r.threshold}) -> skip #${cur.number}`);
      await skipCurrent();
    }
    return r;
  }

  function moveEntry(number, dir) {
    const ok = queue.move(number, dir);
    if (ok) broadcastState();
    return ok;
  }

  function removeEntry(number) {
    const ok = queue.remove(number);
    if (ok) broadcastState();
    return ok;
  }

  /** ¿Ha terminado por tiempo? (ticker de seguridad de server.js) */
  function isStale() {
    return state.isStale();
  }

  function readLrcSafe(meta) {
    try {
      const file = catalog.lrcPath(meta);
      const text = fs.readFileSync(file, "utf8");
      if (!text.trim()) return null;
      const lines = parseLrc(text);
      return lines.length > 0 ? lines : null;
    } catch {
      return null;
    }
  }

  return {
    channel,
    room,
    catalog,
    queue,
    state,
    votes,
    history,
    fullState,
    broadcastState,
    bindOverlaySocket,
    playNext,
    skipCurrent,
    stopAll,
    stopCurrent,
    pauseCurrent,
    resumeCurrent,
    setMuted,
    setOffset,
    restartCurrent,
    castVote,
    moveEntry,
    removeEntry,
    isStale,
  };
}
