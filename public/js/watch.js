/**
 * Página /watch para viewers: la MISMA letra sincronizada, sin audio.
 * El reloj se calibra contra serverNow del servidor (desfase red incluido).
 */
(() => {
  const params = new URLSearchParams(location.search);
  const token = params.get("t") || "";
  const channel = (params.get("ch") || "").toLowerCase();

  const status = document.getElementById("status");
  const stage = document.getElementById("stage");
  const songtitle = document.getElementById("songtitle");
  const songrequest = document.getElementById("songrequest");
  const coverimg = document.getElementById("coverimg");
  const linePrev = document.getElementById("line-prev");
  const lineCurrent = document.getElementById("line-current");
  const lineNext = document.getElementById("line-next");

  let lrc = [];
  let clockBase = null; // Date.now() del servidor - posicion*1000
  let rafId = 0;
  let features = {};

  const socket = io({ auth: { token, channel } });

  socket.on("connect", () => status.classList.add("hidden"));
  socket.on("connect_error", (err) => {
    status.textContent = "error: " + err.message;
    status.classList.remove("hidden");
  });

  socket.on("state", (snap) => {
    features = snap.features ?? {};
    applyTheme(snap.theme);
    if (snap.current && snap.serverNow) {
      clockBase = snap.serverNow - (snap.current.elapsedSec ?? 0) * 1000;
      showSong(snap.current);
    } else {
      hideSong("no hay nada sonando — pide una con !cancion en el chat");
    }
  });

  socket.on("play", (data) => {
    clockBase = (data.serverNow ?? Date.now());
    showSong(data);
  });
  socket.on("skip", () => {});
  socket.on("stop", () => hideSong("karaoke parado — el streamer lo ha cortado"));
  socket.on("end", () => hideSong("esperando la siguiente canción…"));
  socket.on("theme", (t) => applyTheme(t));

  function applyTheme(t) {
    if (!t) return;
    const r = document.documentElement.style;
    if (t.accent) r.setProperty("--accent", t.accent);
    if (t.fontScale) r.setProperty("--font-scale", String(t.fontScale));
    if (t.bottomPct !== undefined) r.setProperty("--bottom", `${t.bottomPct}%`);
  }

  function hideSong(msg) {
    lrc = [];
    stage.classList.add("hidden");
    if (msg) {
      status.textContent = msg;
      status.classList.remove("hidden");
    }
    cancelAnimationFrame(rafId);
  }

  function showSong(data) {
    lrc = data.lrc || [];
    songtitle.textContent = `#${data.number} ${data.title}`;
    songrequest.textContent = data.requestedBy ? `pedido por ${data.requestedBy}` : "";
    if (features.coverArt !== false && data.coverUrl) {
      coverimg.onerror = () => coverimg.classList.add("hidden");
      coverimg.onload = () => coverimg.classList.remove("hidden");
      coverimg.src = data.coverUrl;
    } else {
      coverimg.classList.add("hidden");
    }
    stage.classList.remove("hidden");
    status.classList.add("hidden");
    cancelAnimationFrame(rafId);
    tick();
  }

  function lineIndexAt(lines, t) {
    let lo = 0, hi = lines.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  function escapeHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function renderLine(el, line, t, isCurrent) {
    if (!line) { el.innerHTML = ""; return; }
    if (!line.words || line.words.length === 0) {
      el.textContent = line.text;
      return;
    }
    let wi = -1;
    if (isCurrent) {
      let lo = 0, hi = line.words.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (line.words[mid].start <= t) { wi = mid; lo = mid + 1; } else hi = mid - 1;
      }
    }
    el.innerHTML = line.words
      .map((w, i) => {
        let cls = "word";
        if (isCurrent) {
          if (i < wi) cls += " sung";
          else if (i === wi) cls += " active sung";
        }
        return `<span class="${cls}">${escapeHtml(w.text)}</span>`;
      })
      .join("");
  }

  function tick() {
    if (clockBase === null) { rafId = requestAnimationFrame(tick); return; }
    const t = (Date.now() - clockBase) / 1000;
    const idx = lineIndexAt(lrc, t);
    if (idx >= 0) {
      renderLine(linePrev, idx > 0 ? lrc[idx - 1] : null, t, false);
      renderLine(lineCurrent, lrc[idx], t, true);
      renderLine(lineNext, idx + 1 < lrc.length ? lrc[idx + 1] : null, t, false);
    } else {
      lineCurrent.innerHTML = "";
      linePrev.innerHTML = "";
      lineNext.innerHTML = lrc.length ? escapeHtml(lrc[0].text) : "";
    }
    rafId = requestAnimationFrame(tick);
  }
})();
