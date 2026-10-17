/**
 * Comprobación de salud del token OAuth de Twitch (sin gastar el token).
 * GET https://id.twitch.tv/oauth2/validate con header "OAuth <token>".
 */

/**
 * @param {string} token sin prefijo oauth:
 * @returns {Promise<{
 *   ok: boolean,
 *   error?: string,
 *   login?: string,
 *   userId?: string,
 *   scopes?: string[],
 *   expiresInSeconds?: number|null,
 *   neverExpires?: boolean
 * }>}
 */
export async function checkTwitchToken(token) {
  if (!token) return { ok: false, error: "sin token configurado" };
  try {
    const res = await fetch("https://id.twitch.tv/oauth2/validate", {
      headers: { Authorization: `OAuth ${token.trim()}` },
    });
    if (res.status === 401) {
      return { ok: false, error: "caducado o revocado (Twitch devolvió 401)" };
    }
    if (!res.ok) {
      return { ok: false, error: `Twitch devolvió HTTP ${res.status}` };
    }
    const data = await res.json();
    const expires = typeof data.expires_in === "number" ? data.expires_in : null;
    return {
      ok: true,
      login: data.login,
      userId: data.user_id,
      scopes: data.scopes ?? [],
      expiresInSeconds: expires,
      // expires_in === 0 (o ausente) → sin caducación aparente (tokens antiguos)
      neverExpires: expires === null || expires === 0,
    };
  } catch (err) {
    return { ok: false, error: `sin conexión a Twitch (${err?.message ?? err})` };
  }
}

/**
 * Formatea el resultado para el log de consola.
 * @param {ReturnType<typeof checkTwitchToken> extends Promise<infer T> ? T : never} r
 */
export function describeTokenCheck(r) {
  if (r.ok && r.neverExpires) {
    return `token de @${r.login} OK (sin caducacion aparente)`;
  }
  if (r.ok) {
    const h = (r.expiresInSeconds ?? 0) / 3600;
    return `token de @${r.login} OK, caduca en ~${h.toFixed(1)} h`;
  }
  return `token INVALIDO: ${r.error}`;
}
