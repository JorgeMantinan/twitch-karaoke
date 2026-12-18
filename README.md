# 🎤 Karaoke Twitch — letra sincronizada en OBS por comandos de chat

> 🇬🇧 [English](README.en.md) · 🇪🇸 Español

[![Node.js >=20](https://img.shields.io/badge/Node.js-%3E%3D20-339933)](https://nodejs.org)
[![Vitest](https://img.shields.io/badge/Vitest-5-729517)](https://vitest.dev)
[![Repositorio](https://img.shields.io/badge/GitHub-JorgeMantinan%2Ftwitch--karaoke-181717)](https://github.com/JorgeMantinan/twitch-karaoke)

Karaoke en directo para Twitch: la gente escribe `!cancion1` en el chat y la canción
suena en pantalla con la letra estilo karaoke (palabra a palabra) en el overlay de OBS.

- **Corre en tu PC** (el moderador); el streamer solo pega una URL en su OBS.
- **Sin Nightbot/StreamElements**: bot propio con tmi.js en **modo anónimo de solo lectura**
  (no necesita OAuth ni privilegios del streamer).
- **Canciones de Suno**: pegas el enlace y el servidor raspa la letra, descifra el audio
  (esquema "mango" AES de Suno), lo convierte a MP3 y sincroniza la letra con **Whisper local**
  (gratis, sin APIs de pago).

## Requisitos

- Node.js 20+ (tienes 24)
- Windows (probado); OBS Studio en el PC del streamer (o en el tuyo para probar)
- `cloudflared` para acceso remoto (opcional): `winget install --id Cloudflare.cloudflared`

## Puesta en marcha

```powershell
cd karaoke
.\iniciar_karaoke.bat
```

La primera vez: crea `.env` (desde `.env.example`) y genera los tokens:

```powershell
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
```

Consola al arrancar:

```
Panel:   http://localhost:7777/panel?token=TU_ADMIN_TOKEN
Overlay: http://localhost:7777/overlay?t=TU_OVERLAY_TOKEN
```

1. Abre el **Panel** en tu navegador.
2. **Añadir canción de Suno**: pega el enlace → Importar → **Sincronizar** (la primera
   vez Whisper descarga el modelo, ~250 MB, después va offline).
3. El panel muestra la **URL para el OBS del streamer** (la del túnel público si está
   cloudflared instalado; si no, la local).

## Monta tu propio karaoke (otros streamers, otro canal)

Este repositorio es **solo el código**: no trae canciones, tokens ni configuración de
ningún canal. Para llevarlo a tus propios streamers:

1. **Clona y arranca**: `git clone …`, `npm install` y copia `.env.example` a `.env`
   (o ejecuta `iniciar_karaoke.bat`, que lo hace solo la primera vez).
2. **Genera tus tokens** (nunca uses los de nadie; son dos):
   `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"` — uno
   para el **Panel** (`ADMIN_TOKEN`) y otro para el **OBS** (`OVERLAY_TOKEN`).
3. **Tu canal en Twitch**: en `.env`, `TWITCH_CHANNEL=tu_canal` — o varios a la vez
   con `TWITCH_CHANNELS=canal1,canal2`.
4. **Tu catálogo**: `songs/` empieza vacío; importa tus canciones desde el panel
   (enlaces de Suno, MP3 propios o YouTube).
5. **Túnel público** (opcional, para que el OBS del streamer no esté en tu LAN):
   `winget install --id Cloudflare.cloudflared` — el servidor habla con Cloudflare
   tú por tu cuenta; no necesita cuenta ni configuración de Cloudflare (Quick Tunnel
   saliente y anónimo).
6. **Bot que responda en chat** (opcional): crea tu propia credencial de Twitch
   (scopes `chat:edit chat:read`) y rellena `BOT_USERNAME`/`BOT_OAUTH`. Sin ellas el
   bot solo **lee** el chat en anónimo y los comandos funcionan igual.
7. **OBS de cada streamer**: Fuente de navegador → URL del overlay de su canal
   (`…/overlay?t=TOKEN&ch=su_canal`), 1920×1080, «Control audio via OBS».
8. **URL fija** (opcional, ver más abajo): tu propio backend con
   `KARAOKE_PUBLISH_SECRET` compartido — así el streamer pega la URL una sola vez.

Nada de esto depende de terceros: cada instalación usa sus canciones, sus tokens, su
canal y su túnel.

## Prueba la sincronía (vista previa)

1. Arranca el servidor y abre el **Panel** (enlace con `?token=` de la consola —
   se recuerda en ese navegador, después basta `http://localhost:7777/panel`).
2. Arriba del todo hay una **vista previa del overlay** (el mismo que verá OBS).
   Clic dentro del recuadro la primera vez para activar el audio (política de
   autoplay del navegador; en OBS no hace falta).
3. En **Catálogo** pulsa **▶** en una canción → suena en la vista previa.
4. Si la letra va adelante/atrás: **Ajuste de letra ±0.1s** — se aplica en vivo.
   También puedes verlo con el enlace del overlay en otra pestaña.

## Configuración de OBS (lo único que hace el streamer)

1. OBS → **Fuentes** → **+** → **Fuente de navegador**
2. Pega la URL del panel (la larga, con el token)
3. Ancho **1920**, Alto **1080**, FPS 30
4. Marca **«Control audio via OBS»** (así la canción entra en el mezclador y la subes
   al volumen que quieras)
5. En *Propiedades avanzadas de audio* del mezclador puedes monitorizarlo en tus cascos

Después ya no toca nada: `!skip` y `!stop` los escribe cualquiera desde el chat.

## Varios streamers (una sola instancia)

En `.env`: `TWITCH_CHANNELS=ceo_dos,otro_streamer` (o déjalo con `TWITCH_CHANNEL`
para uno solo). Cada canal tiene **cola, votos, historial, estado, catálogo de
canciones e overlay independientes**. El panel tiene un **selector de canal** en la
cabecera: al cambiarlo ves el catálogo, la cola y el historial de ese streamer, y
las importaciones van a su catálogo. Las URLs llevan `&ch=canal`:

- Overlay de cada streamer: `.../overlay?t=TOKEN&ch=otro_streamer`
- El bot entra a todos los canales a la vez; `!cancion` en el chat de A solo
  toca la cola de A.
- Las canciones viven en `songs/<canal>/`; el catálogo antiguo de la raíz se
  migra solo al primer arranque.
- **Copiar canciones entre canales**: panel → *Copiar canciones de otro canal* —
  eliges el canal origen, marcas las canciones y se copian al actual (audio,
  letra sincronizada y portada incluidos) sin re-importar de Suno.

### Comportamiento al cerrar/reabrir

- Si el servidor se cae con una canción "sonando", **al arrancar NO se reanuda
  a mitad**: la canción fantasma se limpia y **la cola se conserva**.
- Las canciones MP3/YouTube guardan su duración real (ffmpeg) al importar; si
  alguna quedó sin ella, se mide sola la primera vez que suena.
- La vista previa del panel arranca muteada y se silencia sola al plegarla.

## Comandos de chat

Los nombres son **editables en el panel** (Ajustes → Comandos) — por defecto:

| Comando | Quién | Qué hace |
|---|---|---|
| `!cancion1` / `!cancion humilde` | cualquiera | Pide por número o busca por nombre (cooldown 30 s/usuario) |
| `!votar` | cualquiera | Vota para saltar la canción actual (umbral configurable, defecto 5) |
| `!cola` | cualquiera | La cola se muestra en el overlay y el bot la responde |
| `!canciones` | cualquiera | Lista el catálogo (el bot responde si hay pocas) |
| `!skip` | mods y streamer | Salta la canción actual |
| `!stop` | solo streamer | Para todo y limpia la cola |

**Límites de cola**: por defecto1 canción en cola por usuario normal; subs/VIPs **sin
límite** (pueden pedir todas las que quieran). Todo ajustable en el panel → *Ajustes*.

## Controles del panel

Silenciar (la letra sigue, sin audio) · Pausar/Reanudar · ↻ Reiniciar · Saltar ·
Parar · cola reordenable (↑↓✕) · ajuste de letra ±0.1 s · **Ajustes** (límites, umbral
de votos, color/tamaño/altura de la letra — se aplican en vivo al overlay).

**Importar + sincronizar de un clic**: pegas el enlace de Suno (o de una **playlist**,
o varios enlaces a la vez en el recuadro grande), la casilla de auto-sincronizar viene
activada y el panel muestra el tiempo transcurrido (la 1ª vez Whisper descarga su
modelo, ~250 MB, y tarda un par de minutos). Las portadas de Suno se descargan solas.

### Funciones opcionales (panel → Funciones)

Todo apagable con un clic: aviso en chat «🎤 @user te toca», widget «A continuación»
en el overlay, portada en el overlay, **página `/watch`** para que los viewers vean la
letra en su móvil (el enlace está en el panel), y atajos de teclado del panel
(espacio=pausar, S=saltar, R=reiniciar, M=silenciar).

### Herramientas del panel

- **Editor de letra**: si una línea va descuadrada, nudge ±0.1 s línea a línea y guarda.
  Si una canción **no tiene letra** (p. ej. MP3/YouTube importado sin pegarla), aquí
  puedes pegarla en bruto y luego sincronizar desde el catálogo.
- **Alias por canción**: en cada fila del catálogo hay un campo «alias» (p. ej. `ceo`);
  guardado, la gente pide la canción con `!cancion ceo` (coincidencia exacta, sin
  depender del título).
- **Reparar**: si una letra de Suno quedó corrupta (p. ej. se cerró el panel a mitad
  de sincronización), el botón **🔧 Reparar** vuelve a bajar la letra desde Suno y
  resincroniza. **🗑** elimina la canción del catálogo (carpeta incluida).
- **Historial y stats**: últimas tocadas, top de pedidores, cuántas hoy.
- **Estado del sistema**: uptime, disco, errores recientes — para diagnosticar en 10 s.
- **Backup**: descarga un zip con catálogo + letras + portadas (sin audio) para migrar.
- **Canciones propias**: sube un **MP3** o pega un **enlace de YouTube** — todo
  incluido: `tools/yt-dlp.exe` con **node como runtime JS** y **ffmpeg/ffprobe**
  de las dependencias npm (sin instalar nada). Si pegas la letra se alinea como las de Suno;
  **si no la pegas, la IA (Whisper local) la transcribe del propio audio** con el
  botón «Transcribir» (o automáticamente al importar con auto-sincronizar activado).
  La transcripción automática es buena en voz clara y aproximada en coros rápidos —
  se puede revisar/ajustar en el editor de letra.

### URL fija para el streamer (opcional)

El túnel quick cambia de URL al reiniciar. Si quieres que el streamer pega la URL
**una sola vez en su vida**: configura en `.env` `KARAOKE_PUBLISH_URL` y
`KARAOKE_PUBLISH_SECRET` apuntando a **tu** backend (por ejemplo una instancia propia
de [manti-twitch-backend](https://github.com/JorgeMantinan/manti-twitch-backend), cuya
ruta `/api/public/karaoke` ya está hecha para esto) y allí define la misma variable
`KARAOKE_PUBLISH_SECRET`. Entonces la URL del overlay será fija:
`https://tu-backend/karaoke/overlay?t=...` — ese servidor redirige al túnel del
momento. Sin eso, copias la URL del túnel cada directo.

### Respuestas del bot (identidad)

Con `BOT_USERNAME`/`BOT_OAUTH` rellenos en `.env`, el bot **escribe en el chat**
(anunciando canciones, cola, errores). Se ha reutilizado el token de
`manti_tiri_ri_ti` del proyecto `manti-twitch-backend`. Sin esas variables, el bot
solo lee comandos en anónimo (también funciona). Anti-spam: máx. 1 mensaje/2 s.

## Estructura

```
karaoke/
├── iniciar_karaoke.bat      lanzador
├── .env                     tokens y configuración (no subir a git)
├── .env.example             plantilla de variables (copia a .env)
├── AGENTS.md                notas de mantenimiento y puntos críticos
├── src/
│   ├── server.js            servidor Express + Socket.IO + chat
│   ├── config.js            entorno
│   ├── warnings.js          filtra el aviso DEP0040 de punycode (tmi.js)
│   ├── tunnel.js            Cloudflare Quick Tunnel (URL pública)
│   ├── chat/tmiClient.js    chat anónimo + parseo de comandos
│   ├── karaoke/             catálogo, cola, estado del reproductor
│   ├── sockets/             eventos play/skip/stop/state
│   ├── routes/api.js        API del panel (ADMIN_TOKEN)
│   ├── suno/scraper.js      página Suno → letra + URL audio + metadatos
│   ├── suno/decrypt.js      descifrado AES del audio (esquema mango)
│   ├── media/converter.js   ffmpeg: m4a→mp3, wav 16 kHz para Whisper
│   ├── sync/whisper.js      transcripción con timestamps por palabra
│   ├── sync/aligner.js      alinea letra Suno ↔ transcript → Enhanced LRC
│   ├── sync/lrc.js          parse/genera LRC con palabras
│   └── cli/                 import-suno.js, sync.js
├── public/
│   ├── overlay.html         ESTO va en el OBS (fondo transparente)
│   ├── panel.html           TU mando
│   ├── watch.html           letra para los viewers (móvil, sin audio)
│   └── js/ css/
├── state/                   estado por canal + e2e.mjs y scripts de prueba
├── tools/                   yt-dlp.exe y cloudflared.exe
├── songs/                   catálogo + MP3 + LRC (local, no subir)
└── tests/                   vitest (4 suites, 45 pruebas)
```

## Comandos de desarrollo

| Acción | Comando |
|---|---|
| Arrancar | `npm start` |
| Desarrollo con auto-reload | `npm run dev` (`node --watch src/server.js`) |
| Tests | `npm test` (`vitest run`) · `npm run test:watch` |
| Importar canciones de Suno | `node src/cli/import-suno.js <url-suno> [...urls]` |
| Sincronizar letra | `node src/cli/sync.js <n>` (o `--all` / `npm run sync`) |
| E2E manual (socket + API) | servidor arrancado + `node state/e2e.mjs` |

## Tests

```powershell
npm test
```

**45 pruebas en 4 suites de Vitest** (`lrc`, `queue`, `votes` y
`chat-aligner`). El flujo socket/API de extremo a extremo es manual:
`node state/e2e.mjs` con el servidor levantado.

## Cómo funciona la sincronía

- El overlay reproduce el MP3 y la letra sale de **`audio.currentTime`** (mismo reloj)
  → cero desfase, sin protocolos de reloj.
- El LRC es *Enhanced* (timestamp por palabra) → resaltado karaoke palabra a palabra.
- Si OBS recarga la fuente, el overlay se reconecta y el servidor le manda la canción
  actual con los segundos ya transcurridos (retoma en el punto exacto).
- Si la letra va adelante/atrás: panel → *Ajuste de letra* (±0.1 s).

## Almacenamiento

20-50 canciones ≈ 200-400 MB en disco (MP3 256k). Todo local en `songs/`.

## Seguridad

- Dos tokens: `ADMIN_TOKEN` (panel/API) y `OVERLAY_TOKEN` (OBS/sonido). El streamer
  solo ve el de overlay.
- El servidor escucha solo en `127.0.0.1`; el túnel de Cloudflare es saliente (no abres
  puertos en el router).
- Sin listado de directorios; `/audio/*` y `/overlay` exigen token.

## Limitaciones conocidas

- Los enlaces de Suno privados dependen de que sigan siendo válidos el `?sh=`.
- El túnel Quick Tunnel cambia de URL si se reinicia (vuelve a copiarla desde el panel).
- tmi.js en modo anónimo (sin `BOT_USERNAME`/`BOT_OAUTH`) solo **lee** el chat;
  para que el bot escriba hay que rellenar esas credenciales en `.env`
  (ver *Respuestas del bot*).
