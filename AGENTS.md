# AGENTS.md — karaoke-twitch

Proyecto: karaoke en directo para Twitch. Comando `!cancionN` en chat → canción con
letra sincronizada (Enhanced LRC, palabra a palabra) en un overlay de OBS.

## Comandos

| Acción | Comando |
|---|---|
| Arrancar | `npm start` o `iniciar_karaoke.bat` |
| Tests | `npm test` (vitest) |
| E2E socket/API | servidor arrancado + `node state/e2e.mjs` |
| Importar canciones | `node src/cli/import-suno.js <url-suno> [...urls]` |
| Sincronizar letra | `node src/cli/sync.js <número>` o `--all` |
| Dev (auto-reload) | `npm run dev` |

## Notas de mantenimiento

- `src/warnings.js` se importa el PRIMERO de `server.js`: filtra solo el
  DEP0040 de `punycode` (viene de tmi.js; sin efecto runtime). No quitarlo
  sin entenderlo, y no ampliarlo a otros avisos.
- El panel guarda el `ADMIN_TOKEN` en `localStorage` (`karaokeAdminToken`)
  tras la primera visita con `?token=`; sin él, `/panel` muestra instrucciones.
- `/api/config` incluye `bot` (estado del token: ok/caducado/anónimo) — se
  rechequea al arrancar y cada 6 h (`refreshBotStatus` en `server.js`).
- Orden en `server.js`: `botStatus` debe declararse ANTES de `createApiRouter`
  (ya lo está; no mover sin revisar TDZ — hubo un crash por esto).

## Stack

- Node 24 ESM (`"type": "module"`), Express 5, Socket.IO, tmi.js (anónimo, solo lectura)
- ffmpeg-static (m4a→mp3 y wav 16 kHz), @huggingface/transformers (Whisper local)
- Tests: Vitest. Frontend: HTML/CSS/JS puro sin build (fiabilidad en directo).

## Arquitectura en una línea

`tmi.js (lee chat) → KaraokeQueue → Socket.IO sala "karaoke" → overlay (reproduce MP3
y pinta letra desde audio.currentTime)`. **Multi-streamer**: un servidor, N canales
(`TWITCH_CHANNELS`); cada canal es una instancia (`src/karaoke/instances.js`) con su
cola/estado/votos/historial/**catálogo (`ChannelCatalog` en `songs/<canal>/`)** y sala
`karaoke:{canal}`; el overlay declara su canal con `?ch=` (socket auth `{token,
channel}`); API usa `?ch=` (obligatorio si hay varios canales; opcional si solo hay
uno). **OJO**: `tmi.js` MUTA el array `channels` que recibe (añade `#`) — siempre
pasarle una copia (`[...opts.channels]`), si no se contamina `config.channels` y las
URLs `&ch=#x` rompen (el `#` es el fragment de la URL). Estado persistido en
`state/karaoke-state-<canal>.json`. Panel admin en `/panel` protegido por
`ADMIN_TOKEN` con selector de canal.

## Comportamiento al arrancar (no romper)

- `PlayerState._load()` **NO restaura `current`** (solo queue+muted): si el server
  murió con una canción "sonando", startedAt sería viejo y el overlay reanudaría a
  mitad de tema y la cola se bloquearía. Ver test manual: inyectar current en el
  state.json → arrancar → debe verse null.
- Duración de canciones propias: medida con `probeDurationSec` (ffmpeg) al importar;
  en `playNext` hay reparación perezosa para metas antiguas con duration null (sin
  duración, isExpired/isStale nunca saltan y la cola se queda pillada).
- El catálogo antiguo de la raíz `songs/` se migra a `songs/<primer-canal>/` una vez
  (`ChannelCatalog._migrateLegacy`).

## Puntos críticos (no romper)

- **Suno descifra audio con AES** (`src/suno/decrypt.js`): `POST
  studio-api.prod.suno.com/api/mango/rights` con `content_type:"clip"` → `{key,iv,glt}`;
  userKey = SHA-256(glt) AES-GCM; contenido = AES-CTR. Si Suno cambia el esquema, aquí.
- **La letra sincronizada** sale de `src/sync/aligner.js` (Needleman-Wunsch entre
  palabras de la letra y del transcript). Caso límite testado: línea ausente del
  transcript → interpolada (ver `tests/chat-aligner.test.js`).
- **Duplicados**: `queue.request()` acepta `currentNumber` para rechazar la que suena
  (`reason: "playing"`) además de la de cola (`"duplicate"`).
- **Tokens**: siempre por `config.js`; nunca hardcodear. El overlay autentica el socket
  con `handshake.auth.token`.
- **Servidor solo `127.0.0.1`**: la exposición pública es exclusivamente vía cloudflared
  (`src/tunnel.js`). No abrir el puerto al exterior.
- Los `.bat` deben ser ASCII puro + CRLF.
- Overlay y panel son estáticos sin bundler: no introducir frameworks de build.

## Convenciones

- ESM en todo (`import`), sin `require`.
- Tests unitarios para lógica pura (lrc, cola, aligner, parsing de comandos);
  `state/e2e.mjs` para el flujo socket/API de extremo a extremo.
- Errores de red/parseo: capturar y devolver `{ error: string }` con status apropiado.
- Idioma de UI y comentarios de usuario: español.

## Flujo de canciones

1. Enlace Suno → `import-suno.js` (raspa letra/metadatos, descifra audio, mp3 256k)
2. `sync.js N` → Whisper (`WHISPER_MODEL`, descarga la primera vez) → aligner →
   `songs/<dir>/lyrics.lrc` → `meta.synced = true`
3. Chat `!cancionN` → cola → play por Socket.IO → overlay.

## Datos

- `songs/catalog.json` — índice (number, id, dir, synced, offsetMs…)
- `state/karaoke-state-<canal>.json` — canción actual + cola por canal (legacy
  `karaoke-state.json` se migra al primer canal)
- `state/history-<canal>.json` — historial por canal
- `state/tunnel-url.txt` — última URL del túnel
- `TWITCH_CHANNEL` por defecto: `ceo_dos`; multi: `TWITCH_CHANNELS=a,b`
- Eventos socket reservados: NO emitir `connect_error` desde el servidor (Socket.IO
  lanza); usar `channelError` para canal desconocido.

## Chat: identidad y respuestas

- Sin `BOT_USERNAME`/`BOT_OAUTH`: conexión anónima (`justinfan*`), **solo lectura** — los
  comandos funcionan igual, pero el bot no escribe nada.
- Con credenciales: entra como ese usuario y responde (aceptadas, errores, `!cola`,
  `!canciones`, `!votar`). Credenciales reutilizadas del `TWITCH_ACCESS_TOKEN` de
  `proyectos/manti-twitch-backend/.env` (scopes `chat:edit chat:read`; el `client_id`
  de ese `.env` NO coincide con el emisor del token — **no sirve para Helix**, pero a
  IRC (tmi.js) no le importa el client_id).
- Anti-spam: `createChatThrottle(2000)` (cola FIFO, máx. 1 msg/2s) + avisos de cooldown
  como mucho 1/min por usuario (`shouldWarnCooldown`). No quitar.
- El token vive en `.env` del karaoke; si el otro backend refresca el suyo, copiar de
  nuevo el nuevo valor.

## Ajustes en vivo (panel)

- `src/karaoke/settings.js` persiste `state/settings.json` (límites de cola, umbral de
  votos, tema del overlay, ** interruptores de funciones**). Pisa los valores de `.env`
  al arrancar.
- Límites: `QUEUE_LIMIT_USER` (defecto 1), `QUEUE_LIMIT_SUB` (defecto **0 = sin límite**
  — decisión del dueño: subs/VIPs no se limitan por defecto). `noLimit` en
  `queue.request()` salta el límite (panel/mod).
- Votos: `src/karaoke/votes.js` (`VoteBox`, se resetea por número de canción);
  umbral `votesToSkip`; chat `!votar`, API `POST /api/queue/vote`, socket `vote` (admin).
- Tema del overlay: CSS vars `--accent/--font-scale/--bottom` aplicadas desde el evento
  `state` (incluye `theme`); editable en el panel.
- Fade-in/out de 2.5 s en el `tick()` del overlay (volumen según `audio.currentTime`).

## Funciones opcionales (`settings.features`, toggles en el panel)

- `announceSong` (defecto OFF): el bot anuncia «🎤 @user te toca» al empezar su canción
  (hook `onSongStart` en `server.js`).
- `upNext`: widget «A continuación» en el overlay (3 próximas de la cola).
- `coverArt`: portada de Suno junto al título (se descarga al importar;
  `POST /api/songs/:n/cover` re-descarga las antiguas; servida con token overlay en
  `/cover/:n`).
- `watchPage`: `/watch?t=TOKEN` — página para viewers con la letra sincronizada SIN
  audio (reloj calibrado con `serverNow` del evento state/play). `watch.html/js`.
- `keyboardShortcuts`: atajos en el panel (espacio, S, R, M — ignorados al escribir en
  inputs).

## Otras piezas

- Historial: `src/karaoke/history.js` (state/history.json, últimas 50) — se registra al
  empezar cada canción; API `GET /api/history` con stats (top pedidores, hoy).
- Estado del sistema: `GET /api/health` (uptime, peso de canciones, errores recientes
  del anillo `recordError` en `server.js`).
- Backup: `GET /api/backup` → zip (jszip) con catálogo + letras + metadatos + portadas,
  **sin MP3**.
- Editor de letra: `GET /api/lyric-lines/:n` + `POST /api/lyrics/:n` (nudge ±0.1 s por
  línea con sus palabras; reescribe el LRC).
- Import: acepta enlace de **playlist** de Suno (devuelve ids; el panel importa una a
  una); descarga `cover.jpg` al importar. El panel tiene textarea de import múltiple.
- Canciones propias: `POST /api/import-local` (multer, mp3/m4a/wav) y
  `POST /api/import-youtube` (yt-dlp en `tools/yt-dlp.exe`) → mismo pipeline Whisper.
- `stopCurrent` (panel «Parar canción») para la actual SIN limpiar cola — no confundir
  con `stopAll`.
- URL fija: karaoke publica la URL del túnel en `KARAOKE_PUBLISH_URL` cada 10 min;
  `manti-twitch-backend/src/routes/publicKaraoke.js` la guarda y redirige en
  `GET /karaoke/overlay`. Requiere `KARAOKE_PUBLISH_SECRET` igual en ambos lados.
- Tema: `theme.position` = bottom|top (clase `.ontop` en el stage del overlay);
  fontScale mínimo 0.5.

## Comandos de chat (actualizados)

- Nombres configurables en `settings.commands` (panel → Ajustes); el ruteo en
  `server.js` usa `getSettings().commands` en `switch`/`songQuery`, y
  `parseSongRequest(name, arg, cmds)` en `tmiClient.js` (prefijo MÁS largo primero:
  si no, "canciones12" casaba con "cancion" y el sufijo salía "ones12").
- `!cancion<N>` o `!cancion <texto>` (búsqueda por título, umbral 0.5)
- `!cola`, `!canciones`, `!votar` (skip por votos), `!skip` (mods), `!stop` (broadcaster)
