/**
 * Raspa la página pública de una canción de Suno y extrae:
 * título, letra, URL de audio (.m4a en CloudFront) y metadatos.
 *
 * Suno usa Next.js App Router: los datos viajan en un único
 * <script>self.__next_f.push([1,"..."])</script> (React Flight / RSC)
 * y la letra además está renderizada en el HTML (SSR).
 */

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const SONG_ID_RE = /suno\.com\/(?:song|s)\/([a-f0-9-]{36})/i;

/**
 * @param {string} url
 * @returns {string} id de la canción (UUID)
 */
export function extractSongId(url) {
  const m = url.match(SONG_ID_RE);
  if (!m) {
    throw new Error(`No parece un enlace de Suno válido: ${url}`);
  }
  return m[1];
}

/**
 * @param {string} html
 * @returns {string|null}
 */
function extractLyricsFromHtml(html) {
  const m = html.match(/<p class="pr-6 whitespace-pre-wrap">([\s\S]*?)<\/p>/);
  if (!m) return null;
  return decodeEntities(m[1]).trim();
}

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

/**
 * Extrae el payload RSC (self.__next_f.push([1,"..."])) y devuelve las filas.
 * @param {string} html
 * @returns {string[]}
 */
function rscRows(html) {
  const m = html.match(/self\.__next_f\.push\(\[1,"([\s\S]*?)"\]\)<\/script>/);
  if (!m) return [];
  let payload;
  try {
    payload = JSON.parse('"' + m[1] + '"');
  } catch {
    return [];
  }
  return payload.split("\n");
}

/**
 * Localiza el objeto de datos de la canción dentro del payload RSC.
 * @param {string[]} rows
 * @returns {object|null}
 */
function findClipData(rows) {
  for (const row of rows) {
    if (!row.includes('"dehydratedState"')) continue;
    const idx = row.indexOf("[");
    if (idx === -1) continue;
    try {
      const arr = JSON.parse(row.slice(idx));
      const node = arr.find((x) => x && typeof x === "object" && x.prefetched);
      const queries = node?.prefetched?.dehydratedState?.queries;
      if (Array.isArray(queries) && queries[0]?.state?.data) {
        return queries[0].state.data;
      }
    } catch {
      /* fila que no era JSON válido, seguimos */
    }
  }
  return null;
}

function extractTitle(html, data) {
  if (data?.title) return String(data.title).trim();
  const m = html.match(/<title>([\s\S]*?)<\/title>/);
  if (!m) return "Sin título";
  let t = decodeEntities(m[1]).trim();
  t = t.replace(/\s*\|\s*Suno.*$/i, "");
  t = t.replace(/\s+by\s+.+$/i, "");
  return t || "Sin título";
}

/**
 * Descarga y parsea la página de una canción de Suno.
 * @param {string} url enlace completo (puede llevar ?sh=...)
 * @returns {Promise<{
 *   id: string, title: string, lyrics: string|null,
 *   audioUrl: string|null, videoUrl: string|null, imageUrl: string|null,
 *   duration: number|null, creator: string|null, handle: string|null,
 *   caption: string|null, tags: string|null, model: string|null
 * }>}
 */
export async function fetchSunoSong(url) {
  const id = extractSongId(url);
  const res = await fetch(url, {
    headers: {
      "User-Agent": UA,
      Accept: "text/html,application/xhtml+xml",
      "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
    },
    redirect: "follow",
  });
  if (!res.ok) {
    throw new Error(`Suno devolvió HTTP ${res.status} para ${id}`);
  }
  const html = await res.text();

  const data = findClipData(rscRows(html));
  if (!data) {
    throw new Error(
      "La página de Suno no contiene datos de la canción. " +
        "¿Es un enlace de compartir incompleto? Copia el enlace completo desde " +
        "Suno (Share → Copy link), incluido el ?sh=... si lo trae."
    );
  }
  const lyrics = extractLyricsFromHtml(html) ?? (data?.metadata?.lyrics ?? null);

  const media = Array.isArray(data?.media_urls) ? data.media_urls : [];
  const audioUrl = media.find((x) => x.url)?.url ?? null;
  const videoUrl = data?.video_url || null;
  const imageUrl =
    data?.image_large_url || data?.image_url || (data?.image_urls?.[0] ?? null);

  return {
    id,
    title: extractTitle(html, data),
    lyrics: lyrics ? String(lyrics).trim() : null,
    audioUrl,
    videoUrl,
    imageUrl,
    duration: data?.metadata?.duration ?? null,
    creator: data?.display_name ?? null,
    handle: data?.handle ?? null,
    caption: data?.caption ?? null,
    tags: data?.metadata?.tags ?? null,
    model: data?.model_name ?? null,
  };
}
