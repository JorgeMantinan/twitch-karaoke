import "dotenv/config";
import crypto from "node:crypto";

function int(name, fallback) {
  const v = Number(process.env[name]);
  return Number.isFinite(v) ? v : fallback;
}

function str(name, fallback) {
  const v = process.env[name];
  return v && v.trim() !== "" ? v.trim() : fallback;
}

export const config = {
  /**
   * Canales atendidos (multi-streamer). TWITCH_CHANNELS="ceo_dos,otro"
   * o TWITCH_CHANNEL único. El primero es el canal principal.
   */
  channels: (() => {
    const raw = str("TWITCH_CHANNELS", "");
    if (raw) {
      return raw
        .split(",")
        .map((c) => c.trim().toLowerCase().replace(/^@/, ""))
        .filter((c) => /^[a-z0-9_]{1,25}$/.test(c));
    }
    return [str("TWITCH_CHANNEL", "ceo_dos").toLowerCase().replace(/^@/, "")];
  })(),
  port: int("PORT", 7777),
  adminToken: str("ADMIN_TOKEN", ""),
  overlayToken: str("OVERLAY_TOKEN", ""),
  cooldownUser: int("COOLDOWN_USER", 30),
  cooldownGlobal: int("COOLDOWN_GLOBAL", 10),
  queueMax: int("QUEUE_MAX", 10),
  whisperModel: str("WHISPER_MODEL", "Xenova/whisper-small"),
  whisperLanguage: str("WHISPER_LANGUAGE", "spanish"),
  tunnel: str("TUNNEL", "1") !== "0",
  // Bot con identidad (opcional): si se configura, el bot puede ESCRIBIR en el chat.
  // Scopes mínimos: chat:edit chat:read
  botUsername: str("BOT_USERNAME", ""),
  botOauth: str("BOT_OAUTH", ""),
  chatReplies: str("CHAT_REPLIES", "1") !== "0",
  // Límites por usuario (0 = sin límite). Los subs/VIPs por defecto no se limitan.
  queueLimitUser: int("QUEUE_LIMIT_USER", 1),
  queueLimitSub: int("QUEUE_LIMIT_SUB", 0),
  votesToSkip: int("VOTES_TO_SKIP", 5),
  // URL fija (opcional): el karaoke publica su URL de túnel en tu backend de
  // manti-twitch, y el streamer usa siempre la misma URL de redirect.
  publishUrl: str("KARAOKE_PUBLISH_URL", ""),
  publishSecret: str("KARAOKE_PUBLISH_SECRET", ""),
};

export function ensureTokens() {
  const missing = [];
  if (!config.adminToken || config.adminToken === "cambiate_esto") missing.push("ADMIN_TOKEN");
  if (!config.overlayToken || config.overlayToken === "cambiate_esto_tambien") missing.push("OVERLAY_TOKEN");
  if (missing.length > 0) {
    const gen = () => crypto.randomBytes(24).toString("hex");
    if (missing.includes("ADMIN_TOKEN")) config.adminToken = gen();
    if (missing.includes("OVERLAY_TOKEN")) config.overlayToken = gen();
    return true;
  }
  return false;
}
