/**
 * Descifrado de audio de Suno (esquema "mango").
 *
 * Flujo del reproductor oficial:
 *  1. POST https://studio-api.prod.suno.com/api/mango/rights
 *     body: { content_params: { content_id, content_type: "clip" } }
 *     → { key, iv, glt }  (key/iv en base64 "envuelto", glt = JWT de invitado)
 *  2. userKey = AES-GCM key de SHA-256(glt)
 *  3. contentKey/IV  = AES-GCM decrypt de key/iv (AAD = content_id)
 *  4. El .m4a de CloudFront se descifra con AES-CTR (counter = IV, length 128)
 */
import crypto from "node:crypto";

const subtle = crypto.webcrypto.subtle;
const te = new TextEncoder();

const API = "https://studio-api.prod.suno.com/api/mango/rights";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

function b64ToBytes(b64) {
  return new Uint8Array(Buffer.from(b64, "base64"));
}

/** Clave de usuario: SHA-256(glt) importada como AES-GCM. */
async function getUserKey(glt) {
  const digest = await subtle.digest("SHA-256", te.encode(glt));
  return subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["decrypt"]);
}

/** Descifra el contenido envuelto (AES-GCM, IV = 12 primeros bytes, AAD = contentId). */
async function decodeWrapped(wrapped, contentId, userKey) {
  return subtle.decrypt(
    { name: "AES-GCM", iv: wrapped.slice(0, 12), additionalData: te.encode(contentId) },
    userKey,
    wrapped.slice(12)
  );
}

/** Descarga la licencia de un clip. */
export async function fetchLicense(contentId) {
  const res = await fetch(API, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": UA,
      Origin: "https://suno.com",
      Referer: "https://suno.com/",
    },
    body: JSON.stringify({ content_params: { content_id: contentId, content_type: "clip" } }),
  });
  if (!res.ok) {
    throw new Error(`License server HTTP ${res.status} para clip ${contentId}`);
  }
  return res.json();
}

/**
 * Obtiene clave y IV de contenido para un clip.
 * @returns {Promise<{ contentKey: CryptoKey, contentIv: Uint8Array, glt: string }>}
 */
export async function getContentKey(contentId) {
  const license = await fetchLicense(contentId);
  const userKey = await getUserKey(license.glt);
  const wrappedKey = b64ToBytes(license.key);
  const wrappedIv = b64ToBytes(license.iv);
  const keyBytes = await decodeWrapped(wrappedKey, contentId, userKey);
  const ivBytes = new Uint8Array(await decodeWrapped(wrappedIv, contentId, userKey));
  const contentKey = await subtle.importKey("raw", keyBytes, { name: "AES-CTR" }, false, ["decrypt"]);
  return { contentKey, contentIv: ivBytes, glt: license.glt };
}

/** Suma un contador de bloques AES al IV de16 bytes. */
function ivWithCounter(iv, blockOffset) {
  const out = new Uint8Array(iv);
  let n = 0n;
  for (let i = 0; i < 16; i++) n = (n << 8n) | BigInt(out[i]);
  n += BigInt(blockOffset);
  for (let i = 15; i >= 0; i--) {
    out[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return out;
}

/**
 * Descifra un buffer completo (AES-CTR, bloques de 16 bytes alineados,
 * igual que createDecryptTransform del reproductor).
 * @param {Uint8Array} encrypted
 * @param {CryptoKey} contentKey
 * @param {Uint8Array} contentIv
 * @returns {Promise<Uint8Array>}
 */
export async function decryptBuffer(encrypted, contentKey, contentIv) {
  const aligned = Math.floor(encrypted.length / 16) * 16;
  const outParts = [];
  if (aligned > 0) {
    const main = encrypted.subarray(0, aligned);
    const counter = ivWithCounter(contentIv, 0);
    const plain = await subtle.decrypt(
      { name: "AES-CTR", counter, length: 128 },
      contentKey,
      main
    );
    outParts.push(new Uint8Array(plain));
  }
  const tail = encrypted.subarray(aligned);
  if (tail.length > 0) {
    // El reproductor también descifra la cola con el siguiente contador.
    const counter = ivWithCounter(contentIv, aligned / 16);
    const plain = await subtle.decrypt(
      { name: "AES-CTR", counter, length: 128 },
      contentKey,
      tail.buffer.slice(tail.byteOffset, tail.byteOffset + tail.byteLength)
    );
    outParts.push(new Uint8Array(plain));
  }
  const total = outParts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of outParts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/**
 * Descarga y descifra el audio de un clip de Suno.
 * @param {string} contentId UUID del clip
 * @param {string} encryptedUrl URL del .m4a cifrado (media_urls[0].url)
 * @returns {Promise<Uint8Array>} audio M4A descifrado
 */
export async function downloadDecryptedAudio(contentId, encryptedUrl) {
  const { contentKey, contentIv } = await getContentKey(contentId);
  const res = await fetch(encryptedUrl, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`CloudFront HTTP ${res.status}`);
  const encrypted = new Uint8Array(await res.arrayBuffer());
  return decryptBuffer(encrypted, contentKey, contentIv);
}
