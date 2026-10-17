/**
 * Karaoke Twitch — servidor local (multi-streamer).
 * - Un servidor atiende N canales (TWITCH_CHANNELS): cola/estado/overlay por canal
 * - Sirve overlay (OBS) y panel (localhost); catálogo de canciones compartido
 * - Lee el chat de todos los canales y enruta comandos al canal de origen
 */
import "./warnings.js"; // DEBE ir el primero: filtra el aviso DEP0040 de punycode
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { Server } from "socket.io";
import { config, ensureTokens } from "./config.js";
import { createInstances, resolveInstance } from "./karaoke/instances.js";
import { createApiRouter } from "./routes/api.js";
import { createChatClient, parseSongRequest, createChatThrottle } from "./chat/tmiClient.js";
import { checkTwitchToken, describeTokenCheck } from "./chat/twitchAuth.js";
import { loadSettings, getSettings, updateSettings } from "./karaoke/settings.js";
import { startTunnelIfPossible, getTunnelUrl, stopTunnel } from "./tunnel.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "..", "public");

const tokensGenerated = ensureTokens();
if (tokensGenerated) {
  console.log("⚠ Se generaron tokens nuevos (no estaban en .env):");
  console.log("  ADMIN_TOKEN  =", config.adminToken);
  console.log("  OVERLAY_TOKEN=", config.overlayToken);
  console.log("  Guárdalos en .env para que no cambien.");
}

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));

// ajustes en vivo (globales: límites, votos, tema, funciones)
const settings = loadSettings({
  queueLimitUser: config.queueLimitUser,
  queueLimitSub: config.queueLimitSub,
  votesToSkip: config.votesToSkip,
});

/** Anillo de errores recientes para la tarjeta «Estado del sistema». */
const runtimeErrors = [];
export function recordError(scope, err) {
  runtimeErrors.unshift({
    t: new Date().toISOString(),
    scope,
    msg: String(err?.message ?? err).slice(0, 300),
  });
  if (runtimeErrors.length > 20) runtimeErrors.length = 20;
}
export function getRuntimeErrors() {
  return runtimeErrors;
}

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: false } });

// ---- instancias por canal ----
const onSongStartByChannel = new Map();
for (const ch of config.channels) {
  onSongStartByChannel.set(ch, (entry, meta) => {
    const f = getSettings().features;
    if (f.announceSong && entry.requestedBy && entry.requestedBy !== "panel") {
      sayThrottled(ch, `🎤 ${entry.requestedBy}, te toca «${meta.title}»`);
    }
  });
}

const instances = createInstances(io, {
  channels: config.channels,
  config,
  settings: { getSettings },
  limits: { queueLimitUser: settings.queueLimitUser, queueLimitSub: settings.queueLimitSub },
  onSongStartByChannel,
});

// ---- Socket.IO: auth + conexiones globales ----
io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  if (token !== config.overlayToken && token !== config.adminToken) {
    return next(new Error("token inválido"));
  }
  socket.data.role = token === config.adminToken ? "admin" : "overlay";
  next();
});

function instanceForAdmin(socket) {
  return instances.get(socket.data.watched) ?? null;
}

io.on("connection", (socket) => {
  if (socket.data.role === "overlay") {
    // el overlay declara su canal (?ch= en la URL del OBS)
    const ch = String(socket.handshake.auth?.channel ?? "").toLowerCase();
    const inst = resolveInstance(instances, ch);
    if (!inst) {
      socket.emit("channelError", { message: `canal desconocido: ${ch || "(vacío)"}` });
      return socket.disconnect(true);
    }
    socket.join(inst.room);
    socket.emit("state", inst.fullState());
    inst.bindOverlaySocket(socket);
    return;
  }

  // panel/admin: observa un canal con "watch" (y puede cambiar de canal)
  socket.on("watch", (d) => {
    const inst = resolveInstance(instances, String(d?.channel ?? "").toLowerCase());
    if (!inst) return;
    for (const r of [...socket.rooms]) {
      if (r.startsWith("karaoke:")) socket.leave(r);
    }
    socket.join(inst.room);
    socket.data.watched = inst.channel;
    socket.emit("state", inst.fullState());
  });
  socket.on("skip", () => instanceForAdmin(socket)?.skipCurrent());
  socket.on("stop", () => instanceForAdmin(socket)?.stopAll());
  socket.on("pause", () => instanceForAdmin(socket)?.pauseCurrent());
  socket.on("resume", () => instanceForAdmin(socket)?.resumeCurrent());
  socket.on("muted", (d) => instanceForAdmin(socket)?.setMuted(Boolean(d?.value)));
  socket.on("vote", (d) => instanceForAdmin(socket)?.castVote(String(d?.by ?? "panel")).catch(() => {}));
});

// ticker de seguridad: si el overlay no avisa y la canción expiró, avanzamos
setInterval(async () => {
  for (const inst of instances.values()) {
    if (inst.state.data.current && inst.isStale()) {
      await inst.playNext();
    }
  }
}, 5000);

// persistencia periódica de colas
setInterval(() => {
  for (const inst of instances.values()) {
    inst.state.data.queue = inst.queue.snapshot();
    inst.state.persist().catch(() => {});
  }
}, 15000);

// ---- salud del token del bot ----
const botStatus = { configured: Boolean(config.botOauth), ok: null, detail: "sin comprobar", login: null };

async function refreshBotStatus() {
  if (!config.botOauth) {
    botStatus.configured = false;
    botStatus.ok = null;
    botStatus.detail = "anonimo (solo lectura)";
    return;
  }
  const r = await checkTwitchToken(config.botOauth);
  botStatus.configured = true;
  botStatus.ok = r.ok;
  botStatus.login = r.login ?? null;
  botStatus.detail = describeTokenCheck(r);
  console.log(`[bot] ${botStatus.detail}`);
}
refreshBotStatus();
setInterval(refreshBotStatus, 6 * 3600 * 1000);

/** Aplica límites/votos nuevos a TODAS las instancias (panel → settings). */
function applyLimitsToAll(s) {
  for (const inst of instances.values()) {
    inst.queue.setLimits(s.queueLimitUser, s.queueLimitSub);
    inst.votes.setThreshold(s.votesToSkip);
    inst.broadcastState();
  }
}

app.use(
  "/api",
  createApiRouter({
    getInstance: (ch) => resolveInstance(instances, ch),
    getInstances: () => instances,
    channels: config.channels,
    config,
    settings,
    updateSettings,
    applyLimitsToAll,
    botStatus,
    recordError,
    getRuntimeErrors,
    startedAt: Date.now(),
  })
);

app.get("/audio/:number", (req, res) => {
  if (req.query.t !== config.overlayToken) return res.status(401).end();
  const inst = resolveInstance(instances, req.query.ch);
  if (!inst) return res.status(400).end();
  const song = inst.catalog.getSong(Number(req.params.number));
  if (!song) return res.status(404).end();
  const file = inst.catalog.audioPath(song);
  if (!fs.existsSync(file)) return res.status(404).end();
  res.sendFile(file);
});

app.get("/cover/:number", (req, res) => {
  if (req.query.t !== config.overlayToken) return res.status(401).end();
  const inst = resolveInstance(instances, req.query.ch);
  if (!inst) return res.status(400).end();
  const song = inst.catalog.getSong(Number(req.params.number));
  if (!song || !song.cover) return res.status(404).end();
  const file = path.join(inst.catalog.songDir(song), song.cover);
  if (!fs.existsSync(file)) return res.status(404).end();
  res.sendFile(file);
});

app.get("/watch", (req, res) => {
  if (req.query.t !== config.overlayToken) return res.status(401).end();
  if (!getSettings().features.watchPage) {
    return res.status(404).send("<h1 style='color:#fff;font-family:sans-serif'>Pagina de viewers desactivada (panel → Funciones)</h1>");
  }
  res.sendFile(path.join(PUBLIC_DIR, "watch.html"));
});

app.get("/overlay", (req, res) => {
  if (req.query.t !== config.overlayToken) {
    return res.status(401).send("<h1 style='color:#fff;font-family:sans-serif'>Token invalido</h1>");
  }
  res.sendFile(path.join(PUBLIC_DIR, "overlay.html"));
});

app.get("/", (req, res) => res.redirect("/panel"));
app.get("/panel", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "panel.html")));

app.use(express.static(PUBLIC_DIR, { index: false }));

// ---- chat de TODOS los canales ----
const chat = createChatClient({
  channels: config.channels,
  botUsername: config.botUsername,
  botOauth: config.botOauth,
  onReady: (hasIdentity) => {
    const chans = config.channels.map((c) => "@" + c).join(", ");
    if (hasIdentity) {
      console.log(`Conectado al chat de ${chans} como ${config.botUsername} (lectura + escritura)`);
    } else {
      console.log(`Conectado al chat de ${chans} (anonimo, solo lectura)`);
      console.log("  (sin BOT_USERNAME/BOT_OAUTH: el bot no puede responder en chat)");
    }
  },
  onError: (err) => {
    console.error("Chat error:", err.message);
    recordError("chat", err);
  },
  onCommand: async (cmd) => {
    const inst = instances.get(cmd.channel);
    if (!inst) return;
    const { queue, state } = inst;
    const cmds = getSettings().commands;

    const songNum = parseSongRequest(cmd.name, cmd.arg, cmds);
    if (songNum !== null || songQuery(cmd.name, cmd.arg, cmds)) {
      let song = songNum !== null ? inst.catalog.getSong(songNum) : null;
      let notFoundNum = songNum;
      if (!song && songNum === null) {
        song = findSongByText(songQuery(cmd.name, cmd.arg, cmds), inst.catalog);
        notFoundNum = null;
      }
      if (!song) {
        console.log(`[${cmd.channel}] ${cmd.user} pidio ${notFoundNum ? "#" + notFoundNum : JSON.stringify(cmd.arg)} - no existe`);
        sayThrottled(cmd.channel, `${cmd.user}, no encontré esa canción — mira !canciones`);
        return;
      }
      const cd = queue.checkCooldown(cmd.user);
      if (!cd.ok) {
        console.log(`[${cmd.channel}] ${cmd.user} en cooldown (${cd.reason}, ${cd.retryIn}s)`);
        if (shouldWarnCooldown(cmd.user)) {
          sayThrottled(cmd.channel, `${cmd.user}, espera ${cd.retryIn}s`);
        }
        return;
      }
      const result = queue.request(song.number, song.title, cmd.user, {
        currentNumber: state.data.current?.number ?? null,
        isSub: cmd.isSub,
        isVip: cmd.isVip,
      });
      if (!result.ok) {
        console.log(`[${cmd.channel}] ${cmd.user} -> ${result.reason}`);
        const why = {
          duplicate: "ya está en cola",
          full: "la cola está llena",
          playing: "¡esa está sonando ahora!",
          userlimit: `ya tienes ${result.limit} en cola`,
        }[result.reason];
        if (why) sayThrottled(cmd.channel, `${cmd.user}, ${why}`);
        return;
      }
      const wasIdle = !state.data.current || state.isExpired();
      console.log(`[${cmd.channel}] ${cmd.user} pidio #${song.number} "${song.title}" (pos ${result.position})`);
      if (wasIdle) {
        sayThrottled(cmd.channel, `🎵 ${song.title}`);
        await inst.playNext();
      } else {
        sayThrottled(cmd.channel, `${cmd.user}: «${song.title}» en cola (#${result.position})`);
        inst.broadcastState();
      }
      return;
    }

    switch (cmd.name) {
      case cmds.vote: {
        if (!state.data.current) {
          sayThrottled(cmd.channel, `${cmd.user}, no hay nada sonando`);
          return;
        }
        const v = await inst.castVote(cmd.user);
        if (!v.changedSong) {
          sayThrottled(cmd.channel, v.done ? "¡Votos suficientes, saltando!" : `${cmd.user} votó (${v.count}/${v.threshold})`);
        }
        break;
      }
      case cmds.queue: {
        const entries = queue.snapshot();
        console.log(`[${cmd.channel}] ${cmd.user} pidio la cola (${entries.length} en cola)`);
        if (entries.length === 0) {
          sayThrottled(cmd.channel, state.data.current ? `Sonando: ${state.data.current.title} · cola vacía` : "No hay nada en cola");
        } else {
          const list = entries.slice(0, 4).map((e) => `#${e.number}`).join(" ");
          const more = entries.length > 4 ? ` +${entries.length - 4}` : "";
          sayThrottled(cmd.channel, `Cola: ${list}${more}`);
        }
        inst.broadcastState();
        break;
      }
      case cmds.list: {
        const songs = inst.catalog.listSongs();
        console.log(`[${cmd.channel}] ${cmd.user} pidio catalogo (${songs.length}).`);
        if (config.chatReplies && songs.length <= 8) {
          sayThrottled(cmd.channel, songs.map((s) => `#${s.number} ${s.title}`).join(" · "));
        } else {
          sayThrottled(cmd.channel, `${songs.length} canciones disponibles — escribe !${cmds.request}<N>`);
        }
        break;
      }
      case cmds.skip:
        if (!cmd.isMod && !cmd.isBroadcaster) {
          console.log(`[${cmd.channel}] ${cmd.user} intento skip sin permisos`);
          return;
        }
        console.log(`[${cmd.channel}] skip por ${cmd.user}`);
        await inst.skipCurrent();
        break;
      case cmds.stop:
        if (!cmd.isBroadcaster) {
          console.log(`[${cmd.channel}] ${cmd.user} intento stop sin permisos`);
          return;
        }
        console.log(`[${cmd.channel}] stop por ${cmd.user}`);
        await inst.stopAll();
        break;
      default:
        break;
    }
  },
});

// enviar al chat con tope de1 msg cada 2s (no spamear jamás; límite global del bot)
const sayQueue = createChatThrottle(2000);
function sayThrottled(channel, text) {
  if (!config.chatReplies) return;
  sayQueue(() => chat.say(channel, text).catch(() => {}));
}

// avisos de cooldown: como máximo uno por usuario cada 60s
const lastCooldownWarn = new Map();
function shouldWarnCooldown(user) {
  const now = Date.now();
  const last = lastCooldownWarn.get(user.toLowerCase()) ?? 0;
  if (now - last < 60000) return false;
  lastCooldownWarn.set(user.toLowerCase(), now);
  return true;
}

// publica la URL del túnel en el backend de manti-twitch (para la URL fija del streamer)
let lastPublishedUrl = null;
async function publishTunnelUrl(force = false) {
  const url = getTunnelUrl();
  if (!config.publishUrl || !config.publishSecret || !url) return;
  if (!force && url === lastPublishedUrl) return;
  try {
    const res = await fetch(config.publishUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: config.publishSecret, url }),
    });
    if (res.ok) {
      lastPublishedUrl = url;
      console.log(`[publish] URL del túnel publicada para la URL fija del streamer`);
    } else {
      recordError("publish", new Error(`HTTP ${res.status} al publicar la URL del túnel`));
    }
  } catch (err) {
    recordError("publish", err);
  }
}
// en cuanto el túnel tenga URL nueva se publica; y refresco periódico por si Render reinicia
setInterval(() => publishTunnelUrl(false), 60 * 1000);
setInterval(() => publishTunnelUrl(true), 10 * 60 * 1000);
setTimeout(() => publishTunnelUrl(false), 12000);

/** Normaliza para búsqueda: minúsculas sin tildes. */
function normSearch(s) {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
}

/** Extrae la consulta de texto si el comando es !<request> <texto>. */
function songQuery(name, arg, cmds = { request: "cancion" }) {
  if (name !== (cmds.request || "cancion").toLowerCase()) return null;
  const q = String(arg ?? "").trim();
  return q.length >= 2 ? q : null;
}

/** Busca por alias exacto primero, luego por nombre/título difuso (catálogo del canal). */
function findSongByText(query, cat) {
  const nq = normSearch(query);
  // 1) alias exacto (editable en el panel: catálogo → alias)
  for (const s of cat.listSongs()) {
    if (s.alias && normSearch(s.alias) === nq) return s;
  }
  // 2) coincidencia difusa por título
  const words = nq.split(/\s+/).filter((w) => w.length >= 3);
  let best = null;
  let bestScore = 0;
  for (const s of cat.listSongs()) {
    const t = normSearch(s.title);
    let score = 0;
    if (t.includes(nq)) score = 1;
    else if (words.length > 0) {
      const hits = words.filter((w) => t.includes(w)).length;
      score = (hits / words.length) * 0.7;
    }
    if (score > bestScore) {
      bestScore = score;
      best = s;
    }
  }
  return bestScore >= 0.5 ? best : null;
}

server.listen(config.port, "127.0.0.1", () => {
  console.log(`\nKaraoke listo`);
  console.log(`  Panel:   http://localhost:${config.port}/panel?token=${config.adminToken}`);
  const chans = config.channels.map((c) => `@${c}`).join(", ");
  console.log(`  Overlay: http://localhost:${config.port}/overlay?t=${config.overlayToken}&ch=${config.channels[0]}`);
  console.log(`  Canales: ${chans}\n`);
  chat.connect();
  if (config.tunnel) {
    startTunnelIfPossible(config.port).catch(() => {});
  }
});

process.on("SIGINT", () => {
  stopTunnel();
  process.exit(0);
});
process.on("exit", () => {
  stopTunnel();
});
