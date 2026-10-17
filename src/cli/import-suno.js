/**
 * Importa una canción de Suno por enlace:
 * raspa página → letra + metadatos → descifra audio → MP3 → guardla en songs/.
 * Uso: node src/cli/import-suno.js <url> [url2 ...]
 */
import { fetchSunoSong } from "../suno/scraper.js";
import { downloadDecryptedAudio } from "../suno/decrypt.js";
import { toMp3, tmpPath, ensureTmpDir, removeIfExists } from "../media/converter.js";
import fsp from "node:fs/promises";
import path from "node:path";

const urls = process.argv.slice(2);
if (urls.length === 0) {
  console.error("Uso: node src/cli/import-suno.js <url-suno> [url2 ...]");
  process.exit(1);
}

const songsDir = path.join(process.cwd(), "songs");
await fsp.mkdir(songsDir, { recursive: true });

// leer catálogo existente
const catalogPath = path.join(songsDir, "catalog.json");
let catalog = [];
try {
  catalog = JSON.parse(await fsp.readFile(catalogPath, "utf8"));
} catch {
  catalog = [];
}

for (const url of urls) {
  console.log(`\n=== ${url}`);
  const song = await fetchSunoSong(url);
  console.log(`Título:   ${song.title}`);
  console.log(`Autora:   ${song.creator ?? "?"}`);
  console.log(`Duración: ${song.duration ? song.duration.toFixed(1) + "s" : "?"}`);
  console.log(`Letra:    ${song.lyrics ? song.lyrics.length + " chars" : "AUSENTE"}`);

  if (!song.audioUrl) {
    console.error("  ✗ Sin URL de audio, salto.");
    continue;
  }
  if (catalog.some((c) => c.id === song.id)) {
    console.log("  · Ya estaba en el catálogo, salto.");
    continue;
  }

  const nextNum = catalog.reduce((max, c) => Math.max(max, c.number || 0), 0) + 1;
  const slug = song.title
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  const dirName = `${String(nextNum).padStart(3, "0")}-${slug || "cancion"}`;
  const songDir = path.join(songsDir, dirName);
  await fsp.mkdir(songDir, { recursive: true });

  console.log("  Descargando y descifrando audio...");
  ensureTmpDir();
  const raw = tmpPath("raw") + ".m4a";
  const plain = await downloadDecryptedAudio(song.id, song.audioUrl);
  await fsp.writeFile(raw, plain);

  console.log("  Convirtiendo a MP3...");
  await toMp3(raw, path.join(songDir, "audio.mp3"));
  await removeIfExists(raw);

  if (song.lyrics) {
    await fsp.writeFile(path.join(songDir, "lyrics.txt"), song.lyrics, "utf8");
  }

  const meta = {
    number: nextNum,
    id: song.id,
    title: song.title,
    creator: song.creator,
    handle: song.handle,
    duration: song.duration,
    tags: song.tags,
    caption: song.caption,
    model: song.model,
    source: url,
    addedAt: new Date().toISOString(),
    synced: false,
    offsetMs: 0,
    dir: dirName,
  };
  await fsp.writeFile(path.join(songDir, "meta.json"), JSON.stringify(meta, null, 2), "utf8");
  catalog.push(meta);
  console.log(`  ✓ #${nextNum} → songs/${dirName}`);
}

catalog.sort((a, b) => a.number - b.number);
await fsp.writeFile(catalogPath, JSON.stringify(catalog, null, 2), "utf8");
console.log(`\nCatálogo: ${catalog.length} canciones → ${catalogPath}`);
