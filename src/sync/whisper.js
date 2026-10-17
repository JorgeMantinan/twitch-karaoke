/**
 * Transcripción con Whisper local (@huggingface/transformers) y timestamps por palabra.
 * El modelo se descarga la primera vez (~40 MB tiny / ~250 MB small) y se cachea.
 */
import { pipeline } from "@huggingface/transformers";
import { toWav16k, readWavFloat32, tmpPath, ensureTmpDir, removeIfExists } from "../media/converter.js";
import { config } from "../config.js";

/** @type {any} */
let transcriber = null;
let loading = null;

async function getTranscriber() {
  if (transcriber) return transcriber;
  if (!loading) {
    loading = (async () => {
      transcriber = await pipeline("automatic-speech-recognition", config.whisperModel, {
        dtype: "q8",
        device: "cpu",
      });
      return transcriber;
    })();
  }
  await loading;
  return transcriber;
}

/**
 * Transcribe un fichero de audio (mp3/m4a/…) con timestamps por palabra.
 * @param {string} audioPath ruta a mp3/m4a/wav
 * @param {{ language?: string }} [opts]
 * @returns {Promise<{ words: { text: string, start: number, end: number }[], text: string }>}
 */
export async function transcribeWords(audioPath, opts = {}) {
  const pipe = await getTranscriber();
  ensureTmpDir();
  const wav = tmpPath("whisper") + ".wav";
  try {
    await toWav16k(audioPath, wav);
    const samples = await readWavFloat32(wav);
    const language = opts.language ?? config.whisperLanguage;
    const out = await pipe(samples, {
      return_timestamps: "word",
      chunk_length_s: 30,
      stride_length_s: 5,
      language: language === "auto" ? undefined : language,
      task: "transcribe",
    });
    const words = (out.chunks ?? []).map((c) => ({
      text: String(c.text ?? "").trim(),
      start: c.timestamp?.[0] ?? 0,
      end: c.timestamp?.[1] ?? c.timestamp?.[0] ?? 0,
    })).filter((w) => w.text.length > 0);
    return { words, text: out.text ?? "" };
  } finally {
    await removeIfExists(wav);
  }
}
