/**
 * Overlay de karaoke para OBS (Browser Source).
 * Reproduce el audio y sincroniza la letra con audio.currentTime (el reloj maestro).
 * Se conecta por Socket.IO con el token de overlay (?t=...).
 */
(() => {
  const params = new URLSearchParams(location.search);
  const token = params.get("t") || "";
  const channel = (params.get("ch") || "").toLowerCase();

  const audio = document.getElementById("player");
  const stage = document.getElementById("stage");
  const status = document.getElementById("status");
  const clickgate = document.getElementById("clickgate");
  const toast = document.getElementById("toast");
  const mutebadge = document.getElementById("mutebadge");
  const songtitle = document.getElementById("songtitle");
  const songrequest = document.getElementById("songrequest");
  const coverimg = document.getElementById("coverimg");
  const upnext = document.getElementById("upnext");
  const linePrev = document.getElementById("line-prev");
  const lineCurrent = document.getElementById("line-current");
  const lineNext = document.getElementById("line-next");

  /** @type {{ start:number, text:string, words?:{start:number,text:string}[] }[]} */
  let lrc = [];
  let offsetSec = 0;
  let currentLine = -1;
  let playing = false;
  let muted = false;
  let features = {};
  let rafId = 0;
  // la vista previa del panel puede silenciarse SOLO en el iframe (sin tocar el OBS)
  let localMute = params.get("mute") === "1";

  window.addEventListener("message", (e) => {
    if (e.data && e.data.type === "previewMute") {
      localMute = Boolean(e.data.value);
      audio.muted = muted || localMute;
    }
  });

  function applyFeatures(f) {
    features = f ?? {};
    if (features.upNext === false) upnext.classList.add("hidden");
    if (features.coverArt === false) {
      coverimg.classList.add("hidden");
      coverimg.removeAttribute("src");
    }
  }

  function renderUpNext(queue) {
    if (features.upNext === false) return;
    const next = (queue ?? []).slice(0, 3);
    if (next.length === 0) {
      upnext.classList.add("hidden");
      return;
    }
    upnext.innerHTML =
      `<div class="un-title">A continuación</div>` +
      next
        .map(
          (e) =>
            `<div class="un-item"><span class="un-num">#${e.number}</span> ${escapeHtml(e.title)}` +
            (e.requestedBy ? ` <span style="opacity:.55">· ${escapeHtml(e.requestedBy)}</span>` : "") +
            `</div>`
        )
        .join("");
    upnext.classList.remove("hidden");
  }

  function applyCover(url) {
    if (features.coverArt === false || !url) {
      coverimg.classList.add("hidden");
      coverimg.removeAttribute("src");
      return;
    }
    coverimg.onerror = () => coverimg.classList.add("hidden");
    coverimg.onload = () => coverimg.classList.remove("hidden");
    coverimg.src = url;
  }

  function applyMuted(v) {
    muted = Boolean(v);
    audio.muted = muted || localMute;
    const badge = document.getElementById("mutebadge");
    // el badge global solo refleja el estado global, no el mute local de la preview
    if (badge) badge.classList.toggle("hidden", !muted);
  }

  function applyTheme(t) {
    if (!t) return;
    const r = document.documentElement.style;
    if (t.accent) r.setProperty("--accent", t.accent);
    if (t.fontScale) r.setProperty("--font-scale", String(t.fontScale));
    if (t.bottomPct !== undefined) r.setProperty("--bottom", `${t.bottomPct}%`);
    stage.classList.toggle("ontop", t.position === "top");
  }

  const socket = io({ auth: { token, channel } });

  socket.on("connect_error", (err) => {
    status.textContent = "error de conexión: " + err.message;
    status.classList.add("error");
    status.classList.remove("hidden");
  });

  socket.on("channelError", (d) => {
    status.textContent = d?.message ?? "canal desconocido";
    status.classList.add("error");
    status.classList.remove("hidden");
  });

  socket.on("connect", () => {
    status.classList.add("hidden");
    status.classList.remove("error");
  });

  socket.on("state", (snap) => {
    applyMuted(snap.muted);
    applyTheme(snap.theme);
    applyFeatures(snap.features);
    renderUpNext(snap.queue);
    // resync si acabamos de conectarnos o nos recargaron
    if (snap.current && snap.current.number && audio.dataset.song !== String(snap.current.number)) {
      startSong({ ...snap.current, coverUrl: snap.current.coverUrl }, { autoplay: true, seekTo: snap.current.elapsedSec ?? 0, paused: snap.current.paused });
    } else if (snap.current && audio.dataset.song === String(snap.current.number)) {
      // misma canción: sincronizar estado de pausa
      if (snap.current.paused && !audio.paused) {
        audio.pause();
        playing = false;
        cancelAnimationFrame(rafId);
      } else if (!snap.current.paused && audio.paused && audio.src) {
        audio.play().then(() => { playing = true; tick(); }).catch(() => {});
      }
    } else if (!snap.current) {
      stopSong();
    }
  });

  socket.on("play", (data) => startSong(data, { autoplay: true, seekTo: 0 }));
  socket.on("skip", () => stopSong());
  socket.on("stop", () => stopSong());
  socket.on("end", () => stopSong());
  socket.on("pause", () => {
    audio.pause();
    playing = false;
    cancelAnimationFrame(rafId);
  });
  socket.on("resume", () => {
    if (audio.src) {
      audio.play().then(() => {
        playing = true;
        tick();
      }).catch(() => {});
    }
  });
  socket.on("muted", (d) => applyMuted(d?.muted));
  socket.on("restart", () => {
    if (!audio.src) return;
    try { audio.currentTime = 0; } catch {}
    if (audio.paused) {
      audio.play().then(() => { playing = true; tick(); }).catch(() => {});
    } else {
      playing = true;
      tick();
    }
  });
  socket.on("votes", (d) => {
    if (!d) return;
    showToast(`👍 ${d.count}/${d.threshold} votos para saltar`);
  });
  socket.on("theme", (d) => applyTheme(d));
  socket.on("offset", (d) => {
    offsetSec = (d.offsetMs ?? 0) / 1000;
  });

  socket.on("queue", (entries) => {
    if (!entries || entries.length === 0) return;
    const next = entries[0];
    showToast(`Siguiente: #${next.number} ${next.title}${next.requestedBy ? " · " + next.requestedBy : ""}`);
  });

  let toastTimer = 0;
  function showToast(text) {
    toast.textContent = text;
    toast.classList.remove("hidden", "faded");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.add("faded"), 5000);
  }

  function startSong(data, opts = {}) {
    stopSong();
    lrc = data.lrc || [];
    offsetSec = (data.offsetMs ?? 0) / 1000;
    currentLine = -1;
    audio.dataset.song = String(data.number);
    songtitle.textContent = `#${data.number} ${data.title}`;
    songrequest.textContent = data.requestedBy ? `pedido por ${data.requestedBy}` : "";
    applyCover(data.coverUrl);
    stage.classList.remove("hidden");

    audio.src = data.audioUrl;
    audio.volume = 1;

    const begin = () => {
      if (opts.seekTo && opts.seekTo > 0.5) {
        try { audio.currentTime = opts.seekTo; } catch {}
      }
      // si llegamos de un resync en pausado: renderizar la letra en ese punto sin reproducir
      if (opts.paused) {
        playing = false;
        clickgate.classList.add("hidden");
        currentLine = -2; // fuerza re-render
        const t = audio.currentTime + offsetSec;
        const idx = lineIndexAt(lrc, t);
        if (idx >= 0) {
          renderLine(linePrev, idx > 0 ? lrc[idx - 1] : null, t, false);
          renderLine(lineNext, idx + 1 < lrc.length ? lrc[idx + 1] : null, t, false);
          renderLine(lineCurrent, lrc[idx], t, true);
        }
        return;
      }
      audio.play().then(() => {
        playing = true;
        clickgate.classList.add("hidden");
        tick();
      }).catch(() => {
        // autoplay bloqueado (navegador normal; OBS no hace esto): pantallón de clic
        clickgate.classList.remove("hidden");
        const start = () => {
          audio.play().then(() => {
            playing = true;
            clickgate.classList.add("hidden");
            tick();
          }).catch(() => {});
        };
        clickgate.onclick = start;
        // cualquier clic en la página también sirve
        window.addEventListener("click", start, { once: true });
      });
    };

    if (audio.readyState >= 3) begin();
    else {
      audio.addEventListener("canplay", begin, { once: true });
      audio.load();
    }

    audio.addEventListener("ended", onEnded, { once: true });
  }

  function onEnded() {
    // avisamos al server para pasar a la siguiente (el server también corta por tiempo)
    playing = false;
    cancelAnimationFrame(rafId);
    socket.emit("ended");
  }

  function stopSong() {
    playing = false;
    cancelAnimationFrame(rafId);
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    delete audio.dataset.song;
    stage.classList.add("hidden");
    coverimg.classList.add("hidden");
    coverimg.removeAttribute("src");
    lrc = [];
    currentLine = -1;
  }

  function lineIndexAt(lines, t) {
    let lo = 0, hi = lines.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  function wordIndexAt(words, t) {
    if (!words) return -1;
    let lo = 0, hi = words.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (words[mid].start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  function renderLine(el, line, t, isCurrent) {
    if (!line) { el.innerHTML = ""; return; }
    if (!line.words || line.words.length === 0) {
      el.textContent = line.text;
      return;
    }
    const wi = isCurrent ? wordIndexAt(line.words, t) : -1;
    const html = line.words
      .map((w, i) => {
        let cls = "word";
        if (isCurrent) {
          if (i < wi) cls += " sung";
          else if (i === wi) cls += " active sung";
        } else if (!isCurrent && line.start <= t) {
          cls += " sung";
        }
        return `<span class="${cls}">${escapeHtml(w.text)}</span>`;
      })
      .join("");
    el.innerHTML = html;
  }

  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function tick() {
    if (!playing) return;
    const t = audio.currentTime + offsetSec;

    // fade-in / fade-out de audio (suaviza entradas y salidas en el stream)
    const FADE = 2.5;
    if (audio.duration && Number.isFinite(audio.duration) && audio.duration > FADE * 2) {
      let vol = 1;
      if (t < FADE) vol = Math.max(0, t / FADE);
      else if (t > audio.duration - FADE) vol = Math.max(0, (audio.duration - t) / FADE);
      audio.volume = Math.min(1, Math.max(0, vol));
    }

    const idx = lineIndexAt(lrc, t);
    if (idx !== currentLine) {
      currentLine = idx;
      const prev = idx > 0 ? lrc[idx - 1] : null;
      const cur = idx >= 0 ? lrc[idx] : null;
      const next = idx + 1 < lrc.length ? lrc[idx + 1] : null;
      renderLine(linePrev, prev, t, false);
      renderLine(lineNext, next, t, false);
      // current se re-renderiza cada frame para el highlight de palabra
    }
    if (idx >= 0) {
      renderLine(lineCurrent, lrc[idx], t, true);
    } else {
      lineCurrent.innerHTML = "";
    }
    rafId = requestAnimationFrame(tick);
  }
})();
