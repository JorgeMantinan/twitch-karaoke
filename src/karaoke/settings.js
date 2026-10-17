/**
 * Ajustes en vivo (límites de cola, votos, tema del overlay).
 * Se guardan en state/settings.json y pisan los valores de .env al arrancar.
 * El panel los modifica en caliente.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

const DIR = path.join(process.cwd(), "state");
const FILE = path.join(DIR, "settings.json");

export const defaultSettings = {
  queueLimitUser: 1,
  queueLimitSub: 0, // 0 = sin límite para subs/VIPs
  votesToSkip: 5,
  theme: {
    accent: "#ffd54a",
    fontScale: 1,
    bottomPct: 6,
    position: "bottom", // "bottom" | "top"
  },
  // funciones opcionales (todos los interruptores del panel)
  features: {
    announceSong: false, // "🎤 @user te toca" en el chat (opcional)
    upNext: true, // widget «A continuación» en el overlay
    coverArt: true, // portada de Suno junto al título
    watchPage: true, // página /watch para viewers
    keyboardShortcuts: true, // atajos de teclado en el panel
  },
  // nombres de comandos del chat (sin el "!"); editables en el panel
  commands: {
    request: "cancion", // !cancion 3 / !cancion3 / !cancion humilde
    list: "canciones",
    queue: "cola",
    vote: "votar",
    skip: "skip",
    stop: "stop",
  },
};

let settings = structuredClone(defaultSettings);

export function loadSettings(overrides = {}) {
  settings = { ...structuredClone(defaultSettings), ...overrides };
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, "utf8"));
    if (raw && typeof raw === "object") {
      settings = { ...settings, ...raw };
      settings.theme = { ...defaultSettings.theme, ...(raw.theme ?? {}) };
      settings.features = { ...defaultSettings.features, ...(raw.features ?? {}) };
      settings.commands = { ...defaultSettings.commands, ...(raw.commands ?? {}) };
    }
  } catch {
    /* primera ejecución */
  }
  return settings;
}

export function getSettings() {
  return settings;
}

export async function updateSettings(patch) {
  if (patch.queueLimitUser !== undefined) settings.queueLimitUser = Math.max(0, Number(patch.queueLimitUser) || 0);
  if (patch.queueLimitSub !== undefined) settings.queueLimitSub = Math.max(0, Number(patch.queueLimitSub) || 0);
  if (patch.votesToSkip !== undefined) settings.votesToSkip = Math.max(1, Number(patch.votesToSkip) || 1);
  if (patch.theme && typeof patch.theme === "object") {
    const t = patch.theme;
    if (t.accent && /^#[0-9a-fA-F]{3,8}$/.test(t.accent)) settings.theme.accent = t.accent;
    if (t.fontScale !== undefined) settings.theme.fontScale = Math.min(1.6, Math.max(0.5, Number(t.fontScale) || 1));
    if (t.bottomPct !== undefined) settings.theme.bottomPct = Math.min(40, Math.max(0, Number(t.bottomPct) || 0));
    if (t.position === "top" || t.position === "bottom") settings.theme.position = t.position;
  }
  if (patch.features && typeof patch.features === "object") {
    for (const key of Object.keys(defaultSettings.features)) {
      if (patch.features[key] !== undefined) {
        settings.features[key] = Boolean(patch.features[key]);
      }
    }
  }
  if (patch.commands && typeof patch.commands === "object") {
    const next = { ...settings.commands };
    for (const key of Object.keys(defaultSettings.commands)) {
      const v = String(patch.commands[key] ?? "").trim().toLowerCase().replace(/^!/, "");
      // letras, números y guion bajo; sin espacios ni símbolos raros
      if (/^[a-z0-9_]{1,20}$/.test(v)) next[key] = v;
    }
    // deben ser distintos entre sí
    const values = Object.values(next);
    if (new Set(values).size === values.length) {
      settings.commands = next;
    }
  }
  await fsp.mkdir(DIR, { recursive: true });
  await fsp.writeFile(FILE, JSON.stringify(settings, null, 2), "utf8");
  return settings;
}
