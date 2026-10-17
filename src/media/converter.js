/**
 * Descarga de audio y conversión con ffmpeg-static.
 * - downloadAudio: URL → fichero .m4a en disco
 * - toMp3: m4a/otro → mp3 256k (lo que reproduce el overlay)
 * - toWav16k: mp3/m4a → wav 16 kHz mono (lo que come Whisper)
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import ffmpegPath from "ffmpeg-static";

/**
 * @param {string} url
 * @param {string} destPath
 */
export async function downloadAudio(url, destPath) {
  const res = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    },
  });
  if (!res.ok) {
    throw new Error(`No se pudo descargar el audio (HTTP ${res.status})`);
  }
  await fsp.mkdir(path.dirname(destPath), { recursive: true });
  const buf = Buffer.from(await res.arrayBuffer());
  await fsp.writeFile(destPath, buf);
  return destPath;
}

/**
 * @param {string[]} args
 * @returns {Promise<string>} stdout+stderr
 */
function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) {
      reject(new Error("ffmpeg-static no encontró el binario de ffmpeg"));
      return;
    }
    const p = spawn(ffmpegPath, ["-hide_banner", "-y", ...args], {
      windowsHide: true,
    });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("error", reject);
    p.on("close", (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(`ffmpeg salió con código ${code}\n${out.slice(-2000)}`));
    });
  });
}

/**
 * Convierte cualquier audio a MP3 256k estéreo 44.1 kHz.
 * @param {string} input
 * @param {string} output mp3
 */
export async function toMp3(input, output) {
  await runFfmpeg(["-i", input, "-vn", "-map_metadata", "-1", "-codec:a", "libmp3lame", "-b:a", "256k", "-ar", "44100", output]);
  return output;
}

/**
 * Convierte a WAV 16 kHz mono Float32-friendly (Int16) para Whisper.
 * @param {string} input
 * @param {string} output wav
 */
export async function toWav16k(input, output) {
  await runFfmpeg(["-i", input, "-vn", "-ac", "1", "-ar", "16000", "-sample_fmt", "s16", output]);
  return output;
}

/**
 * Lee un WAV PCM 16-bit y devuelve Float32Array normalizado [-1,1].
 * Suficiente para los WAVs que genera toWav16k.
 * @param {string} filePath
 * @returns {Promise<Float32Array>}
 */
export async function readWavFloat32(filePath) {
  const buf = await fsp.readFile(filePath);
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("No es un fichero WAV válido");
  }
  let offset = 12;
  let fmt = null;
  let dataOffset = -1;
  let dataSize = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === "fmt ") {
      fmt = {
        channels: buf.readUInt16LE(offset + 10),
        sampleRate: buf.readUInt32LE(offset + 12),
        bitsPerSample: buf.readUInt16LE(offset + 22),
      };
    } else if (id === "data") {
      dataOffset = offset + 8;
      dataSize = size;
    }
    offset += 8 + size + (size % 2);
  }
  if (!fmt || dataOffset === -1) throw new Error("WAV sin cabecera fmt/data");
  if (fmt.bitsPerSample !== 16) throw new Error(`Se esperaba WAV de 16 bits, llegó ${fmt.bitsPerSample}`);

  const samples = Math.floor(dataSize / 2);
  const out = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    out[i] = buf.readInt16LE(dataOffset + i * 2) / 32768;
  }
  return out;
}

/**
 * Lee la duración real de un fichero de audio con ffmpeg (segundos).
 * Necesaria para que el servidor sepa cuándo acaba una canción
 * (propias/YouTube) y no se quede la cola "pillada" en sonando.
 * @param {string} file
 * @returns {Promise<number|null>}
 */
export async function probeDurationSec(file) {
  try {
    const out = await runFfmpeg(["-i", file, "-f", "null", "-"]);
    const m = out.match(/Duration:\s*(\d+):(\d{2}):(\d{2}\.\d+)/);
    if (!m) return null;
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  } catch {
    return null;
  }
}

/** Borra temporales concretos si existen. */
export async function removeIfExists(...paths) {
  for (const p of paths) {
    try {
      await fsp.unlink(p);
    } catch {
      /* ya no estaba */
    }
  }
}

export function tmpPath(name) {
  return path.join(process.cwd(), "state", "tmp", `${name}-${Date.now()}`);
}

export function ensureTmpDir() {
  fs.mkdirSync(path.join(process.cwd(), "state", "tmp"), { recursive: true });
}
