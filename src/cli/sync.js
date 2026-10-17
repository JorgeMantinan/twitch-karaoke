/**
 * Sincroniza la letra de una canción del catálogo con Whisper:
 * MP3 → transcripción con palabras → alineación → lyrics.lrc (enhanced).
 * Uso: node src/cli/sync.js <número-de-canción> | --all
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { listSongs, getSong, audioPath, lrcPath, lyricsTxtPath, updateCatalog } from "../karaoke/catalog.js";
import { transcribeWords } from "../sync/whisper.js";
import { alignLyricsToLrc } from "../sync/aligner.js";
import { writeLrc } from "../sync/lrc.js";

const arg = process.argv[2];
if (!arg) {
  console.error("Uso: node src/cli/sync.js <número> | --all");
  process.exit(1);
}

const targets = arg === "--all" ? listSongs() : [getSong(Number(arg))].filter(Boolean);
if (targets.length === 0) {
  console.error("No encontré esa canción.");
  process.exit(1);
}

for (const song of targets) {
  console.log(`\n=== #${song.number} ${song.title}`);
  const lyricsFile = lyricsTxtPath(song);
  if (!fs.existsSync(lyricsFile)) {
    console.log("  ✗ Sin lyrics.txt (no se pudo raspar la letra). Salto.");
    continue;
  }
  const lyrics = await fsp.readFile(lyricsFile, "utf8");
  const audio = audioPath(song);
  if (!fs.existsSync(audio)) {
    console.log("  ✗ Sin audio. Salto.");
    continue;
  }

  console.log("  Transcribiendo con Whisper (puede tardar)...");
  const t0 = Date.now();
  const { words } = await transcribeWords(audio);
  console.log(`  ${words.length} palabras transcritas en ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  if (words.length === 0) {
    console.log("  ✗ Whisper no transcribió nada. Salto.");
    continue;
  }
  console.log(`  Muestra: "${words.slice(0, 8).map((w) => w.text).join(" ")}"`);

  const { lines, stats } = alignLyricsToLrc(lyrics, words);
  const pct = stats.lyricWords ? Math.round((stats.matched / stats.lyricWords) * 100) : 0;
  console.log(`  Alineación: ${stats.matched}/${stats.lyricWords} palabras (${pct}%) → ${lines.length} líneas`);

  const lrcText = writeLrc(lines, {
    info: { ti: song.title, ar: song.creator ?? "", ve: "karaoke-twitch" },
  });
  await fsp.writeFile(lrcPath(song), lrcText, "utf8");
  await updateCatalog(song.number, { synced: true });
  console.log(`  ✓ ${path.basename(lrcPath(song))}`);
}

console.log("\nListo.");
