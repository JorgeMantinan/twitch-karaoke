/**
 * Cliente de Twitch chat (tmi.js).
 * - Sin identidad: conexión anónima justinfanXXXX, solo lectura (sin privilegios).
 * - Con identidad (BOT_USERNAME + BOT_OAUTH): lee y ESCRIBE en el chat.
 * Detección de mods/broadcaster por badges del mensaje.
 */
import tmi from "tmi.js";

/**
 * @param {{
 *   channels: string[],
 *   botUsername?: string,
 *   botOauth?: string,
 *   onCommand: (cmd: { name: string, arg: string|null, user: string, channel: string, isMod: boolean, isBroadcaster: boolean, isSub: boolean, isVip: boolean, raw: string }) => void,
 *   onReady?: (hasIdentity: boolean) => void,
 *   onError?: (err: Error) => void
 * }} opts
 */
export function createChatClient(opts) {
  const hasIdentity = Boolean(opts.botUsername && opts.botOauth);
  const config = {
    options: { skipUpdatingEmotesets: true },
    connection: { reconnect: true, secure: true },
    // COPIA: tmi.js muta el array recibido (añade "#" delante de cada canal)
    channels: [...opts.channels],
  };
  if (hasIdentity) {
    const password = opts.botOauth.startsWith("oauth:") ? opts.botOauth : `oauth:${opts.botOauth}`;
    config.identity = { username: opts.botUsername, password };
  }

  const client = new tmi.Client(config);

  client.on("message", (channel, tags, message, self) => {
    if (self) return;
    const text = message.trim();
    if (!text.startsWith("!")) return;

    const [rawCmd, ...rest] = text.slice(1).split(/\s+/);
    const name = rawCmd.toLowerCase();
    const arg = rest.join(" ") || null;

    const badges = tags.badges ?? {};
    const isMod = badges.mod === "1" || tags.mod === "1";
    const isBroadcaster = badges.broadcaster === "1";
    const isSub = badges.subscriber === "1";
    const isVip = badges.vip === "1";
    const user = tags["display-name"] || tags.username || "anon";
    const channelName = channel.replace(/^#/, "").toLowerCase();

    opts.onCommand({ name, arg, user, channel: channelName, isMod, isBroadcaster, isSub, isVip, raw: text });
  });

  client.on("connected", () => opts.onReady?.(hasIdentity));
  client.on("disconnected", (reason) => opts.onError?.(new Error(String(reason))));

  return {
    client,
    identity: hasIdentity ? opts.botUsername : null,
    connect: () => client.connect().catch((err) => opts.onError?.(err)),
    disconnect: () => client.disconnect().catch(() => {}),
    /**
     * Envia mensaje al chat de un canal (solo con identidad).
     * @param {string} channel sin #
     * @param {string} text
     */
    say: (channel, text) => {
      if (!hasIdentity) return Promise.resolve();
      return client.say(channel, text).catch((err) => {
        console.error("No se pudo enviar al chat:", err?.message ?? err);
      });
    },
  };
}

/**
 * Parsea el comando de petición de canción: acepta `!<request>3`,
 * `!<request> 3` (número) o `!<request> <texto>` (búsqueda por nombre).
 * Los nombres vienen de settings.commands (por defecto cancion/canciones).
 * @param {string} name
 * @param {string|null} arg
 * @param {{ request: string, list: string }} cmds
 * @returns {number|null} número de canción
 */
export function parseSongRequest(name, arg, cmds = { request: "cancion", list: "canciones" }) {
  const req = (cmds.request || "cancion").toLowerCase();
  const list = (cmds.list || "canciones").toLowerCase();
  const isReq = name === req || name === list;
  if (!isReq) {
    // número pegado al comando: !cancion3 / !canciones12 — prefijo MÁS largo primero
    // (si no, "canciones12" casaría con "cancion" y el sufijo sería "ones12")
    let suffix = null;
    if (name.startsWith(list)) suffix = name.slice(list.length);
    else if (name.startsWith(req)) suffix = name.slice(req.length);
    if (suffix === null) return null;
    const n = Number(suffix);
    return Number.isInteger(n) && n > 0 ? n : null;
  }
  const n = Number(arg);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Throttler de cola para no spamear el chat: ejecuta un mensaje cada
 * `minIntervalMs`, en FIFO, sin perder avisos (máx. 5 en cola).
 */
export function createChatThrottle(minIntervalMs = 2000) {
  const pending = [];
  let timer = null;
  let last = 0;

  function pump() {
    if (pending.length === 0) {
      timer = null;
      return;
    }
    const wait = Math.max(0, last + minIntervalMs - Date.now());
    timer = setTimeout(() => {
      const fn = pending.shift();
      last = Date.now();
      try {
        fn();
      } catch {}
      pump();
    }, wait);
  }

  return function schedule(fn) {
    pending.push(fn);
    if (pending.length > 5) pending.shift();
    if (!timer) pump();
  };
}
