/**
 * Túnel público con Cloudflare Quick Tunnel (gratis, sin cuenta).
 * Arranca `cloudflared tunnel --url http://localhost:PORT` como hijo,
 * parsea la URL de trycloudflare.com y la expone para el panel.
 *
 * Si cloudflared no está instalado, se intenta con winget una vez.
 */
import { spawn, execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const URL_FILE = path.join(process.cwd(), "state", "tunnel-url.txt");
const LOCAL_BIN = path.join(process.cwd(), "tools", "cloudflared.exe");

let url = "";
let child = null;
let attempts = 0;

/** Binario a usar: el local de tools/ si existe, si cualquiera del PATH. */
function binCandidates() {
  const list = [];
  if (fs.existsSync(LOCAL_BIN)) list.push(LOCAL_BIN);
  list.push("cloudflared");
  return list;
}

function setUrl(v) {
  url = v;
  try {
    fs.mkdirSync(path.dirname(URL_FILE), { recursive: true });
    fs.writeFileSync(URL_FILE, v, "utf8");
  } catch {}
}

export function getTunnelUrl() {
  try {
    const v = fs.readFileSync(URL_FILE, "utf8").trim();
    if (v && v !== url) url = v;
  } catch {}
  return url;
}

function findCloudflared() {
  const bins = binCandidates();
  return new Promise((resolve) => {
    const tryNext = (i) => {
      if (i >= bins.length) return resolve(null);
      execFile(bins[i], ["--version"], { windowsHide: true }, (err) => {
        if (err) tryNext(i + 1);
        else resolve(bins[i]);
      });
    };
    tryNext(0);
  });
}

async function startTunnel(port) {
  const bin = await findCloudflared();
  if (!bin) return;
  child = spawn(bin, ["tunnel", "--url", `http://localhost:${port}`], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let buf = "";
  const onChunk = (d) => {
    buf += d.toString();
    // la URL aparece en líneas tipo: https://xxxx.trycloudflare.com
    const m = buf.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (m && m[0] !== url) {
      setUrl(m[0]);
      console.log(`Tunel publico: ${m[0]}/overlay (en el panel encontraras la URL completa con token)`);
    }
    if (buf.length > 8000) buf = buf.slice(-4000);
  };
  child.stdout.on("data", onChunk);
  child.stderr.on("data", onChunk);
  child.on("error", (err) => {
    console.error("No se pudo arrancar cloudflared:", err.message);
    child = null;
  });
  child.on("close", (code) => {
    if (url) setUrl(""); // la URL ya no sirve
    child = null;
    if (attempts < 3) {
      attempts++;
      console.log(`cloudflared termino (codigo ${code}), reintento ${attempts}/3...`);
      setTimeout(() => startTunnel(port), 3000);
    } else {
      console.error("Tunel caido tras 3 intentos. El overlay local sigue funcionando.");
    }
  });
}

/**
 * Intenta arrancar el túnel. No lanza excepción si cloudflared no está:
 * el sistema funciona igualmente en local.
 * @param {number} port
 */
export async function startTunnelIfPossible(port) {
  const has = await findCloudflared();
  if (!has) {
    console.log("cloudflared no encontrado (solo afecta al acceso remoto). Instalacion:");
    console.log("  winget install --id Cloudflare.cloudflared");
    return false;
  }
  startTunnel(port);
  return true;
}

export function stopTunnel() {
  if (child) {
    try {
      child.kill();
    } catch {}
    child = null;
  }
  if (url) setUrl("");
}
