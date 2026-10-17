/**
 * Panel del streamer/mod. Protegido por ADMIN_TOKEN (?token=... en la URL).
 */
(() => {
  const params = new URLSearchParams(location.search);
  // El token se guarda en localStorage la primera vez (?token=...).
  // Después basta con abrir /panel normal (nuevas pestañas incluidas).
  const tokenFromUrl = params.get("token") || "";
  const token = tokenFromUrl || localStorage.getItem("karaokeAdminToken") || "";
  if (!token) {
    document.body.innerHTML =
      "<div style='padding:2rem;font-family:sans-serif'>" +
      "<h2>Falta el token de administración</h2>" +
      "<p>Ábrelo desde el enlace del servidor, con <code>?token=...</code>.</p>" +
      "<p>Ese enlace lo imprime la consola al arrancar (<code>iniciar_karaoke.bat</code>):</p>" +
      "<pre style='background:#1a1d29;padding:1rem;border-radius:8px'>http://localhost:7777/panel?token=TU_TOKEN</pre>" +
      "</div>";
    return;
  }
  if (tokenFromUrl) {
    localStorage.setItem("karaokeAdminToken", tokenFromUrl);
    history.replaceState(null, "", "/panel");
  }

  const $ = (id) => document.getElementById(id);
  const conn = $("conn");
  const currentEl = $("current");
  const queuelist = $("queuelist");
  const songrows = $("songrows");
  const obsurl = $("obsurl");
  const localurl = $("localurl");
  const watchurl = $("watchurl");
  const tunnelpending = $("tunnelpending");
  const importstatus = $("importstatus");

  // la URL de overlay se calcula con el mismo host que el panel
  const base = location.origin;

  const socket = io({ auth: { token } });
  let currentChannel = localStorage.getItem("karaokeChannel") || "";

  socket.on("connect", () => {
    conn.textContent = "conectado";
    conn.className = "conn ok";
    if (currentChannel) socket.emit("watch", { channel: currentChannel });
  });
  socket.on("disconnect", () => {
    conn.textContent = "desconectado";
    conn.className = "conn bad";
  });

  socket.on("state", (snap) => renderState(snap));
  socket.on("play", () => refreshQueue());
  socket.on("skip", () => refreshQueue());
  socket.on("stop", () => refreshQueue());
  socket.on("votes", (d) => {
    const el = $("votes");
    if (d && d.count > 0) el.textContent = `👍 Votos para saltar: ${d.count}/${d.threshold}`;
  });
  socket.on("offset", (d) => { $("offval").textContent = (d.offsetMs / 1000).toFixed(1) + "s"; });
  socket.on("muted", (d) => updateMuteBtn(Boolean(d?.muted)));

  let isMuted = false;
  function updateMuteBtn(v) {
    isMuted = v;
    const b = $("btnmute");
    b.textContent = v ? "🔊 Desmutear" : "🔇 Silenciar";
    b.classList.toggle("danger", v);
  }

  let currentOffsetMs = 0;
  function renderState(snap) {
    updateMuteBtn(Boolean(snap.muted));
    const isPaused = Boolean(snap.current?.paused);
    if (snap.current) {
      currentEl.classList.remove("vacio");
      currentEl.textContent = `#${snap.current.number} ${snap.current.title}` +
        (snap.current.requestedBy ? ` · pedido por ${snap.current.requestedBy}` : "") +
        (isPaused ? " · ⏸ PAUSADA" : "");
      currentOffsetMs = snap.current.offsetMs ?? 0;
      $("offval").textContent = (currentOffsetMs / 1000).toFixed(1) + "s";
    } else {
      currentEl.classList.add("vacio");
      currentEl.textContent = "— nada —";
    }
    $("btnpause").disabled = !snap.current || isPaused;
    $("btnresume").disabled = !snap.current || !isPaused;
    $("btnrestart").disabled = !snap.current;

    // votos de la canción actual
    const v = snap.votes;
    $("votes").textContent =
      snap.current && v && v.count > 0 ? `👍 Votos para saltar: ${v.count}/${v.threshold}` : "";

    // cola con mover/quitar
    queuelist.innerHTML = "";
    for (const e of snap.queue || []) {
      const li = document.createElement("li");
      const info = document.createElement("span");
      info.className = "qinfo";
      info.innerHTML = `#${e.number} ${escapeHtml(e.title)} <span class="req">${escapeHtml(e.requestedBy ?? "")}</span>`;
      const up = document.createElement("button");
      up.className = "ghost";
      up.textContent = "↑";
      up.title = "Subir";
      up.addEventListener("click", () => api("/queue/move", { method: "POST", body: JSON.stringify({ number: e.number, dir: -1 }) }).then(refreshQueue));
      const down = document.createElement("button");
      down.className = "ghost";
      down.textContent = "↓";
      down.title = "Bajar";
      down.addEventListener("click", () => api("/queue/move", { method: "POST", body: JSON.stringify({ number: e.number, dir: 1 }) }).then(refreshQueue));
      const del = document.createElement("button");
      del.className = "ghost";
      del.textContent = "✕";
      del.title = "Quitar de la cola";
      del.addEventListener("click", () => api("/queue/remove", { method: "POST", body: JSON.stringify({ number: e.number }) }).then(refreshQueue));
      li.append(info, up, down, del);
      queuelist.appendChild(li);
    }
  }

  async function api(path, opts = {}) {
    const sep = path.includes("?") ? "&" : "?";
    const chParam = currentChannel ? `&ch=${encodeURIComponent(currentChannel)}` : "";
    const res = await fetch(`/api${path}${sep}token=${encodeURIComponent(token)}${chParam}`, {
      headers: { "Content-Type": "application/json", "x-admin-token": token },
      ...opts,
    });
    if (!res.ok) {
      // intenta leer el mensaje real del servidor ({error: ...})
      let detail = "";
      try {
        const body = await res.json();
        if (body && body.error) detail = `: ${body.error}`;
      } catch {}
      throw new Error(`HTTP ${res.status}${detail}`);
    }
    return res.json();
  }

  async function refreshQueue() {
    try {
      const q = await api("/queue");
      renderState({ current: q.current, queue: q.queue, muted: q.muted });
    } catch {}
  }

  async function refreshSongs() {
    try {
      const songs = await api("/songs");
      songrows.innerHTML = "";
      for (const s of songs) {
        const tr = document.createElement("tr");
        const mm = s.duration ? Math.floor(s.duration / 60) + ":" + String(Math.round(s.duration % 60)).padStart(2, "0") : "—";
        tr.innerHTML = `
          <td>${s.number}</td>
          <td>${escapeHtml(s.title)}</td>
          <td>${mm}</td>
          <td><span class="badge ${s.synced ? "ok" : "no"}">${s.synced ? "sincronizada" : "pendiente"}</span></td>
          <td class="actions">
            <input class="aliasinput" data-alias="${s.number}" value="${escapeHtml(s.alias ?? "")}"
                   placeholder="alias p.ej. ceo" maxlength="24" title="Palabra clave: !${lastCmds.request} ESTE-ALIAS" />
            <button class="ghost" data-aliassave="${s.number}" title="Guardar alias">💾</button>
            <button class="play" data-play="${s.number}" title="Sonar ya (o encolar)">▶</button>
            ${
              s.synced
                ? `<button class="ghost" data-sync="${s.number}" title="Recalcula los tiempos con la letra actual de lyrics.txt">Re-sinc.</button>`
                : s.hasLyrics
                  ? `<button class="ghost" data-sync="${s.number}">Sincronizar</button>`
                  : `<button class="ghost" data-transcribe="${s.number}" title="La IA genera la letra desde el audio">Transcribir</button>`
            }
            ${
              s.isSuno
                ? `<button class="ghost" data-repair="${s.number}" title="Vuelve a bajar la letra desde Suno y resincroniza (arregla letras corruptas)">🔧 Reparar</button>`
                : ""
            }
            <button class="danger ghost" data-del="${s.number}" title="Eliminar del catálogo">🗑</button>
          </td>`;
        songrows.appendChild(tr);
      }
      songrows.querySelectorAll("button[data-repair]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const n = btn.dataset.repair;
          btn.disabled = true;
          btn.textContent = "Reparando…";
          const row = btn.closest("tr");
          let statusEl = row.querySelector(".syncstatus");
          if (!statusEl) {
            statusEl = document.createElement("div");
            statusEl.className = "hint syncstatus";
            row.querySelector("td.actions").appendChild(statusEl);
          }
          const stopElapsed = startElapsed("Reparando: bajando letra de Suno + resincronizando", statusEl);
          try {
            const r = await api(`/songs/${n}/repair`, { method: "POST" });
            stopElapsed();
            statusEl.textContent = `✓ Reparada «${r.title}» — ${r.lines} líneas (${r.stats.matched}/${r.stats.lyricWords} palabras alineadas).`;
            refreshSongs();
          } catch (err) {
            stopElapsed();
            statusEl.textContent = "✗ " + err.message;
            btn.disabled = false;
            btn.textContent = "🔧 Reparar";
          }
        });
      });
      songrows.querySelectorAll("button[data-del]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const n = btn.dataset.del;
          const title = btn.closest("tr").querySelector("td:nth-child(2)")?.textContent ?? "";
          if (!confirm(`¿Eliminar «${title}» (#${n}) del catálogo? Se borra su carpeta (audio y letras).`)) return;
          try {
            await api(`/songs/${n}`, { method: "DELETE" });
            refreshSongs();
            refreshEditorSelect();
            refreshQueue();
          } catch (err) {
            alert("No se pudo eliminar: " + err.message);
          }
        });
      });
      songrows.querySelectorAll("button[data-transcribe]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const n = btn.dataset.transcribe;
          btn.disabled = true;
          btn.textContent = "IA…";
          const row = btn.closest("tr");
          let statusEl = row.querySelector(".syncstatus");
          if (!statusEl) {
            statusEl = document.createElement("div");
            statusEl.className = "hint syncstatus";
            row.querySelector("td.actions").appendChild(statusEl);
          }
          const ok = await transcribeSong(n, statusEl);
          if (!ok) {
            btn.disabled = false;
            btn.textContent = "Transcribir";
          }
        });
      });
      songrows.querySelectorAll("button[data-aliassave]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const n = btn.dataset.aliassave;
          const input = songrows.querySelector(`input[data-alias="${n}"]`);
          try {
            const r = await api(`/songs/${n}/alias`, {
              method: "POST",
              body: JSON.stringify({ alias: input.value }),
            });
            input.value = r.alias ?? "";
            flash(btn, "✓");
            refreshSongs();
          } catch (err) {
            alert("No se pudo guardar el alias: " + err.message);
          }
        });
      });
      songrows.querySelectorAll("button[data-play]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const n = btn.dataset.play;
          btn.disabled = true;
          try {
            const r = await api("/queue/request", {
              method: "POST",
              body: JSON.stringify({ number: Number(n), by: "panel" }),
            });
            btn.textContent = r.position > 1 ? `#${r.position}` : "♪";
            setTimeout(() => (btn.textContent = "▶"), 1500);
            refreshQueue();
          } catch (err) {
            btn.textContent = "✗";
            setTimeout(() => (btn.textContent = "▶"), 1500);
            alert("No se pudo encolar: " + err.message);
          } finally {
            btn.disabled = false;
          }
        });
      });
      songrows.querySelectorAll("button[data-sync]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const n = btn.dataset.sync;
          btn.disabled = true;
          btn.textContent = "Sincronizando…";
          const row = btn.closest("tr");
          let statusEl = row.querySelector(".syncstatus");
          if (!statusEl) {
            statusEl = document.createElement("div");
            statusEl.className = "hint syncstatus";
            row.querySelector("td.actions").appendChild(statusEl);
          }
          const ok = await syncSong(n, statusEl);
          if (ok) {
            btn.textContent = "OK";
            refreshSongs();
          } else {
            btn.disabled = false;
            btn.textContent = "Reintentar";
          }
        });
      });
    } catch (err) {
      songrows.innerHTML = `<tr><td colspan=5>Error: ${escapeHtml(err.message)}</td></tr>`;
    }
  }

  // URL de OBS: la pública (túnell) si existe; si no, la local
  let overlayTok = "";
  let settingsLoadedOnce = false; // evita que el refresco periódico "popee" los inputs mientras editas
  async function loadConfig() {
    try {
      const cfg = await api("/config");
      overlayTok = cfg.overlayToken;
      whisperReady = Boolean(cfg.whisperCached);
      // solo la PRIMERA vez cargamos el formulario de ajustes; después el form
      // se sincroniza al pulsar «Guardar» (evita pisar lo que estás escribiendo)
      if (cfg.settings && !settingsLoadedOnce) {
        settingsLoadedOnce = true;
        loadSettings(cfg.settings);
      }
      // selector de canal (multi-streamer)
      const sel = $("chansel");
      if (sel.options.length !== (cfg.channels?.length ?? 0)) {
        sel.innerHTML = "";
        for (const c of cfg.channels ?? []) {
          const opt = document.createElement("option");
          opt.value = c;
          opt.textContent = "@" + c;
          sel.appendChild(opt);
        }
      }
      if (!currentChannel || !(cfg.channels ?? []).includes(currentChannel)) {
        currentChannel = cfg.defaultChannel || (cfg.channels ?? [])[0] || "";
        localStorage.setItem("karaokeChannel", currentChannel);
      }
      sel.value = currentChannel;

      // selector de canal origen para copiar canciones (los demás canales)
      // SE RECONSTRUYE SIEMPRE: al cambiar de canal actual debe cambiar qué canales "otros" hay
      const copySel = $("copyFrom");
      const others = (cfg.channels ?? []).filter((c) => c !== currentChannel);
      const keepCopy = copySel.value;
      copySel.innerHTML =
        `<option value="">Elige canal origen…</option>` +
        others.map((c) => `<option value="${c}">@${c}</option>`).join("");
      if (others.includes(keepCopy)) copySel.value = keepCopy;
      $("copyto").textContent = currentChannel;

      const chQ = currentChannel ? `&ch=${encodeURIComponent(currentChannel)}` : "";
      localurl.value = `${base}/overlay?t=${cfg.overlayToken}${chQ}`;
      watchurl.value = (cfg.tunnelUrl || base) + `/watch?t=${cfg.overlayToken}${chQ}`;
      // la vista previa solo carga si el desplegable está abierto (evita doble audio)
      // y arranca MUTEA por defecto (sonido solo en el OBS; botón para desmutear)
      const prev = $("preview");
      const det = prev.closest("details");
      if (det?.open) {
        const want = `/overlay?t=${cfg.overlayToken}${chQ}&mute=1`;
        if (prev.getAttribute("src") !== want) prev.setAttribute("src", want);
      }
      previewMuted = true;
      $("btnpreviewmute").textContent = "🔊 Desmutear vista previa";
      $("btnpreviewmute").classList.add("danger");
      // estado del bot
      if (cfg.bot) {
        const b = $("botstatus");
        if (!cfg.bot.configured) {
          b.textContent = "bot: anónimo (solo lectura)";
          b.className = "botstatus";
        } else if (cfg.bot.ok) {
          b.textContent = `bot: @${cfg.bot.login ?? "?"} ✓`;
          b.className = "botstatus ok";
          b.title = cfg.bot.detail;
        } else {
          b.textContent = "bot: token inválido";
          b.className = "botstatus bad";
          b.title = cfg.bot.detail;
        }
      }
      if (cfg.fixedUrl) {
        obsurl.value = cfg.fixedUrl + (currentChannel ? `&ch=${encodeURIComponent(currentChannel)}` : "");
        tunnelpending.textContent = "URL fija activa (vía manti-twitch-backend) — el streamer la pega una sola vez.";
        tunnelpending.style.color = "#5ad07c";
      } else if (cfg.tunnelUrl) {
        obsurl.value = `${cfg.tunnelUrl}/overlay?t=${cfg.overlayToken}${chQ}`;
        tunnelpending.textContent = "Túnel público activo — esta es la URL para el streamer (cambia si reinicias).";
        tunnelpending.style.color = "#5ad07c";
      } else {
        obsurl.value = localurl.value;
        tunnelpending.textContent = "Sin túnel: solo local. Instala cloudflared (winget install --id Cloudflare.cloudflared) para URL remota.";
        tunnelpending.style.color = "#e0b05a";
      }
    } catch {
      obsurl.value = "(no se pudo cargar config)";
    }
  }
  // el túnel puede tardar unos segundos en aparecer → reintentamos
  setInterval(loadConfig, 8000);

  $("chansel").addEventListener("change", () => {
    currentChannel = $("chansel").value;
    localStorage.setItem("karaokeChannel", currentChannel);
    socket.emit("watch", { channel: currentChannel });
    // la lista de copia era del canal anterior → se limpia
    $("copylist").innerHTML = "";
    $("copystatus").textContent = "";
    $("copyFrom").value = "";
    loadConfig();
    refreshQueue();
    refreshHistory();
    refreshSongs();
    refreshEditorSelect();
  });

  // al abrir la vista previa por primera vez, cargamos el iframe
  const previewDetails = $("preview").closest("details");
  previewDetails.addEventListener("toggle", (e) => {
    if (e.target.open) loadConfig();
    else {
      // al plegar, silenciamos el iframe (sigue cargado; así no suena en segundo plano)
      previewMuted = true;
      try {
        $("preview").contentWindow.postMessage({ type: "previewMute", value: true }, location.origin);
      } catch {}
      $("btnpreviewmute").textContent = "🔊 Desmutear vista previa";
      $("btnpreviewmute").classList.add("danger");
    }
  });

  $("copyurl").addEventListener("click", () => {
    navigator.clipboard.writeText(obsurl.value).then(() => flash($("copyurl"), "¡Copiada!"));
  });

  // silenciar SOLO la vista previa del panel (no toca el overlay del OBS)
  let previewMuted = true; // arranca muteada (el iframe lleva &mute=1)
  $("btnpreviewmute").addEventListener("click", () => {
    previewMuted = !previewMuted;
    const iframe = $("preview");
    try {
      iframe.contentWindow.postMessage({ type: "previewMute", value: previewMuted }, location.origin);
    } catch {}
    $("btnpreviewmute").textContent = previewMuted ? "🔊 Desmutear vista previa" : "🔇 Silenciar vista previa";
    $("btnpreviewmute").classList.toggle("danger", previewMuted);
  });
  $("copylocal").addEventListener("click", () => {
    navigator.clipboard.writeText(localurl.value).then(() => flash($("copylocal"), "¡Copiada!"));
  });

  $("btnskip").addEventListener("click", () => api("/queue/skip", { method: "POST" }).then(refreshQueue));
  $("btnpause").addEventListener("click", () => api("/queue/pause", { method: "POST" }).then(refreshQueue));
  $("btnresume").addEventListener("click", () => api("/queue/resume", { method: "POST" }).then(refreshQueue));
  $("btnrestart").addEventListener("click", () => api("/queue/restart", { method: "POST" }).then(refreshQueue));
  $("btnstopcurrent").addEventListener("click", () => api("/queue/stopcurrent", { method: "POST" }).then(refreshQueue));
  $("btnmute").addEventListener("click", () =>
    api("/queue/muted", { method: "POST", body: JSON.stringify({ muted: !isMuted }) }).then((r) => updateMuteBtn(r.muted))
  );
  $("btnstop").addEventListener("click", () => {
    if (confirm("¿Parar todo y limpiar la cola?")) {
      api("/queue/stop", { method: "POST" }).then(refreshQueue);
    }
  });

  $("off-").addEventListener("click", () => setOffset(currentOffsetMs - 100));
  $("off+").addEventListener("click", () => setOffset(currentOffsetMs + 100));
  $("off0").addEventListener("click", () => setOffset(0));

  async function setOffset(ms) {
    try {
      const r = await api("/queue/offset", { method: "POST", body: JSON.stringify({ offsetMs: ms }) });
      currentOffsetMs = r.offsetMs;
      $("offval").textContent = (currentOffsetMs / 1000).toFixed(1) + "s";
    } catch {}
  }

  // ---- importar + sincronizar (opción de un clic) con temporizador ----
  let whisperReady = true; // se actualiza en loadConfig

  function startElapsed(label, statusEl) {
    const t0 = Date.now();
    const iv = setInterval(() => {
      statusEl.textContent = `${label}… (${Math.round((Date.now() - t0) / 1000)}s)`;
    }, 1000);
    return () => clearInterval(iv);
  }

  async function syncSong(n, statusEl) {
    const stopElapsed = startElapsed("Sincronizando letra", statusEl);
    try {
      const r = await api(`/sync/${n}`, { method: "POST" });
      statusEl.textContent = `✓ Letra sincronizada (${r.lines} líneas, ${r.stats.matched}/${r.stats.lyricWords} palabras).`;
      refreshSongs();
      return true;
    } catch (err) {
      statusEl.textContent = "✗ Error al sincronizar: " + err.message;
      return false;
    } finally {
      stopElapsed();
    }
  }

  /** Transcripción automática con IA cuando la canción no tiene letra. */
  async function transcribeSong(n, statusEl) {
    const stopElapsed = startElapsed("Transcribiendo con IA (Whisper)", statusEl);
    try {
      const r = await api(`/songs/${n}/transcribe`, { method: "POST" });
      statusEl.textContent =
        `✓ Letra generada por IA (${r.lines} líneas). Muestra: «${r.sample.join(" / ")}» — revísala en el editor si algo suena raro.`;
      refreshSongs();
      refreshEditorSelect();
      return true;
    } catch (err) {
      statusEl.textContent = "✗ Error al transcribir: " + err.message;
      return false;
    } finally {
      stopElapsed();
    }
  }

  $("btnimport").addEventListener("click", async () => {
    const url = $("sunoUrl").value.trim();
    if (!url) return;
    const status = importstatus;
    const autosync = $("autosync").checked;
    $("btnimport").disabled = true;
    const stopElapsed = startElapsed("Importando (descarga + conversión)", status);
    try {
      const r = await api("/import", { method: "POST", body: JSON.stringify({ url }) });
      stopElapsed();
      $("sunoUrl").value = "";
      refreshSongs();
      if (autosync) {
        status.textContent = `✓ #${r.song.number} «${r.song.title}» importada. Sincronizando letra…` +
          (whisperReady ? "" : " (1ª vez: descarga del modelo, puede tardar varios minutos)");
        await syncSong(r.song.number, status);
      } else {
        status.textContent = `✓ #${r.song.number} «${r.song.title}» importada — pulsa Sincronizar para la letra.`;
      }
    } catch (err) {
      stopElapsed();
      status.textContent = "✗ " + err.message;
    } finally {
      $("btnimport").disabled = false;
    }
  });

  // ---- ajustes (límites, votos, tema) ----
  let features = {};
  async function loadSettings(s) {
    $("limitUser").value = s.queueLimitUser;
    $("limitSub").value = s.queueLimitSub;
    $("votesToSkip").value = s.votesToSkip;
    $("themeAccent").value = s.theme?.accent ?? "#ffd54a";
    $("themeFont").value = s.theme?.fontScale ?? 1;
    $("themeBottom").value = s.theme?.bottomPct ?? 6;
    $("themePosition").value = s.theme?.position ?? "bottom";
    features = s.features ?? {};
    $("fAnnounce").checked = Boolean(features.announceSong);
    $("fUpNext").checked = features.upNext !== false;
    $("fCover").checked = features.coverArt !== false;
    $("fWatch").checked = features.watchPage !== false;
    $("fKeys").checked = features.keyboardShortcuts !== false;
    const c = s.commands ?? {};
    lastCmds = c;
    $("cmdRequest").value = c.request ?? "cancion";
    $("cmdList").value = c.list ?? "canciones";
    $("cmdQueue").value = c.queue ?? "cola";
    $("cmdVote").value = c.vote ?? "votar";
    $("cmdSkip").value = c.skip ?? "skip";
    $("cmdStop").value = c.stop ?? "stop";
    updateCmdSummary();
  }

  function updateCmdSummary() {
    $("cmdsummary").textContent =
      `En el chat: !${$("cmdRequest").value} <nº|texto> · !${$("cmdList").value} · !${$("cmdQueue").value}` +
      ` · !${$("cmdVote").value} · !${$("cmdSkip").value} (mods) · !${$("cmdStop").value} (streamer)`;
  }
  ["cmdRequest", "cmdList", "cmdQueue", "cmdVote", "cmdSkip", "cmdStop"].forEach((id) => {
    $(id).addEventListener("input", updateCmdSummary);
  });

  $("btnsettings").addEventListener("click", async () => {
    try {
      const r = await api("/limits", {
        method: "POST",
        body: JSON.stringify({
          queueLimitUser: Number($("limitUser").value),
          queueLimitSub: Number($("limitSub").value),
          votesToSkip: Number($("votesToSkip").value),
          theme: {
            accent: $("themeAccent").value,
            fontScale: Number($("themeFont").value),
            bottomPct: Number($("themeBottom").value),
            position: $("themePosition").value,
          },
          commands: {
            request: $("cmdRequest").value,
            list: $("cmdList").value,
            queue: $("cmdQueue").value,
            vote: $("cmdVote").value,
            skip: $("cmdSkip").value,
            stop: $("cmdStop").value,
          },
        }),
      });
      loadSettings(r.settings);
      $("settingsstatus").textContent = "✓ Guardado (aplica ya mismo)";
      setTimeout(() => ($("settingsstatus").textContent = ""), 2500);
    } catch (err) {
      $("settingsstatus").textContent = "✗ " + err.message;
    }
  });

  $("btnfeatures").addEventListener("click", async () => {
    try {
      const r = await api("/limits", {
        method: "POST",
        body: JSON.stringify({
          features: {
            announceSong: $("fAnnounce").checked,
            upNext: $("fUpNext").checked,
            coverArt: $("fCover").checked,
            watchPage: $("fWatch").checked,
            keyboardShortcuts: $("fKeys").checked,
          },
        }),
      });
      loadSettings(r.settings);
      $("featuresstatus").textContent = "✓ Guardado";
      setTimeout(() => ($("featuresstatus").textContent = ""), 2500);
    } catch (err) {
      $("featuresstatus").textContent = "✗ " + err.message;
    }
  });

  // ---- historial y estado ----
  async function refreshHistory() {
    try {
      const h = await api("/history");
      $("histostats").textContent =
        `Total: ${h.stats.total} · Hoy: ${h.stats.today}` +
        (h.stats.topUsers.length
          ? " · Top: " + h.stats.topUsers.map((u) => `${u.user} (${u.plays})`).join(", ")
          : "");
      const list = $("histolist");
      list.innerHTML = "";
      for (const e of h.entries) {
        const li = document.createElement("li");
        const d = new Date(e.playedAt);
        const hh = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
        li.innerHTML = `<span class="qinfo">${hh} · #${e.number} ${escapeHtml(e.title)} <span class="req">${escapeHtml(e.requestedBy ?? "")}</span></span>`;
        list.appendChild(li);
      }
    } catch {}
  }

  async function refreshHealth() {
    try {
      const h = await api("/health");
      const up = Math.floor(h.uptimeSec / 60) + "m " + (h.uptimeSec % 60) + "s";
      const chLines = (h.channels ?? []).map(
        (c) =>
          `@${c.channel}: ${c.songs ?? "?"} canciones · ${c.current ? `sonando #${c.current.number} ${c.current.title}` : "nada"} · cola ${c.queueLen}`
      );
      const lines = [
        `Activo: ${up} · Canciones: ${h.songsMB} MB en total`,
        ...chLines,
        `Bot: ${h.bot ? h.bot.detail : "?"}`,
        h.errors.length
          ? `Errores recientes:\n${h.errors.map((e) => `  [${e.t.slice(11, 19)}] ${e.scope}: ${e.msg}`).join("\n")}`
          : "Errores recientes: ninguno",
      ];
      $("healthbox").textContent = lines.join("\n");
    } catch (err) {
      $("healthbox").textContent = "Error: " + err.message;
    }
  }
  $("btnhealth").addEventListener("click", refreshHealth);

  // ---- editor de letra línea a línea ----
  let editorLines = null;
  let editorSongNumber = null;
  let lastCmds = { request: "cancion" };

  async function refreshEditorSelect() {
    try {
      const songs = await api("/songs");
      const sel = $("editorSong");
      sel.innerHTML = "";
      for (const s of songs) {
        const opt = document.createElement("option");
        opt.value = s.number;
        opt.textContent = `#${s.number} ${s.title}${s.synced ? "" : " (sin sincronizar)"}`;
        sel.appendChild(opt);
      }
    } catch {}
  }

  function fmt(t) {
    const m = Math.floor(t / 60);
    const s = (t - m * 60).toFixed(1).padStart(4, "0");
    return `${String(m).padStart(2, "0")}:${s}`;
  }

  function renderEditor() {
    const box = $("editorlines");
    box.innerHTML = "";
    editorLines.forEach((line, i) => {
      const row = document.createElement("div");
      row.className = "editorline";
      row.innerHTML = `
        <span class="etime">${fmt(line.start)}</span>
        <span class="etext" title="${escapeHtml(line.text)}">${escapeHtml(line.text)}</span>
        <button class="ghost" data-i="${i}" data-d="-0.1">−</button>
        <button class="ghost" data-i="${i}" data-d="0.1">+</button>`;
      box.appendChild(row);
    });
    box.querySelectorAll("button[data-d]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const i = Number(btn.dataset.i);
        const d = Number(btn.dataset.d);
        editorLines[i].start = Math.max(0, editorLines[i].start + d);
        if (editorLines[i].words) {
          for (const w of editorLines[i].words) w.start = Math.max(0, w.start + d);
        }
        renderEditor();
      });
    });
  }

  $("btneditorload").addEventListener("click", async () => {
    const n = $("editorSong").value;
    editorSongNumber = n;
    try {
      const r = await api(`/lyric-lines/${n}`);
      editorLines = r.lines;
      $("editorarea").classList.remove("hidden");
      $("editorlines").innerHTML = "";
      renderEditor();
      $("editorstatus").textContent = `${editorLines.length} líneas cargadas`;
      // el texto original (lyrics.txt) se puede editar aquí mismo;
      // si lo cambias, pulsa «Re-sinc.» en el catálogo para recalcular tiempos
      try {
        const t = await api(`/songs/${n}/lyrics-txt`);
        $("rawlyrics").value = t.text ?? "";
        $("rawlyricsbox").classList.remove("hidden");
      } catch {
        $("rawlyricsbox").classList.add("hidden");
      }
    } catch (err) {
      // sin LRC: ¿hay letra en bruto? → textarea para pegarla/guardarla
      $("editorarea").classList.remove("hidden");
      $("editorlines").innerHTML = "";
      editorLines = null;
      try {
        const t = await api(`/songs/${n}/lyrics-txt`);
        $("rawlyrics").value = t.text ?? "";
        $("rawlyricsbox").classList.remove("hidden");
        $("editorstatus").textContent = t.text
          ? "Hay letra en bruto — guárdala y pulsa Sincronizar"
          : "Sin letra todavía — pégala aquí";
      } catch {
        $("editorstatus").textContent = "✗ " + err.message;
      }
    }
  });

  $("btnrawlyrics").addEventListener("click", async () => {
    try {
      const r = await api(`/songs/${editorSongNumber}/lyrics-txt`, {
        method: "POST",
        body: JSON.stringify({ text: $("rawlyrics").value }),
      });
      $("editorstatus").textContent = `✓ Letra guardada (${r.chars} caracteres) — pulsa Sincronizar en el catálogo`;
    } catch (err) {
      $("editorstatus").textContent = "✗ " + err.message;
    }
  });

  $("btnedsave").addEventListener("click", async () => {
    const n = $("editorSong").value;
    try {
      const r = await api(`/lyrics/${n}`, { method: "POST", body: JSON.stringify({ lines: editorLines }) });
      $("editorstatus").textContent = `✓ Guardado (${r.lines} líneas)`;
    } catch (err) {
      $("editorstatus").textContent = "✗ " + err.message;
    }
  });

  // ---- backup + watch ----
  $("btnbackup").addEventListener("click", () => {
    const chQ = currentChannel ? `&ch=${encodeURIComponent(currentChannel)}` : "";
    window.open(`/api/backup?token=${encodeURIComponent(token)}${chQ}`, "_blank");
  });

  // ---- copiar canciones de otro canal ----
  $("btnloadcopy").addEventListener("click", async () => {
    const from = $("copyFrom").value;
    const status = $("copystatus");
    const list = $("copylist");
    if (!from) {
      status.textContent = "✗ Elige un canal origen";
      return;
    }
    status.textContent = "Cargando…";
    list.innerHTML = "";
    try {
      // pedimos el catálogo del canal origen (ch= explícito)
      const res = await fetch(
        `/api/songs?token=${encodeURIComponent(token)}&ch=${encodeURIComponent(from)}`,
        { headers: { "x-admin-token": token } }
      );
      const songs = await res.json();
      // y el actual, para marcar los duplicados
      const mine = await api("/songs");
      const mineIds = new Set(mine.map((s) => s.id));
      if (songs.length === 0) {
        status.textContent = `@${from} no tiene canciones.`;
        return;
      }
      status.textContent = `${songs.length} canciones en @${from} — marca las que quieras copiar a @${currentChannel}:`;
      for (const s of songs) {
        const dup = mineIds.has(s.id);
        const row = document.createElement("label");
        row.className = "copyrow";
        row.innerHTML = `
          <input type="checkbox" data-copy-id="${s.id}" data-copy-num="${s.number}" ${dup ? "disabled" : ""} />
          <span>#${s.number} ${escapeHtml(s.title)}</span>
          ${dup ? '<span class="dup">ya está aquí</span>' : ""}`;
        list.appendChild(row);
      }
    } catch (err) {
      status.textContent = "✗ " + err.message;
    }
  });

  $("btncopyselected").addEventListener("click", async () => {
    const from = $("copyFrom").value;
    const status = $("copystatus");
    const checks = [...$("copylist").querySelectorAll("input[data-copy-num]:checked")];
    if (!from || checks.length === 0) {
      status.textContent = "✗ Elige el canal y marca canciones";
      return;
    }
    $("btncopyselected").disabled = true;
    let ok = 0;
    let fail = 0;
    for (let i = 0; i < checks.length; i++) {
      const num = checks[i].dataset.copyNum;
      status.textContent = `${i + 1}/${checks.length}: copiando #${num}…`;
      try {
        // la copia va DEL canal origen AL actual: usamos la API del origen
        const res = await fetch(
          `/api/songs/${num}/copy?token=${encodeURIComponent(token)}&ch=${encodeURIComponent(from)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-admin-token": token },
            body: JSON.stringify({ to: currentChannel }),
          }
        );
        if (res.ok) ok++;
        else fail++;
      } catch {
        fail++;
      }
    }
    status.textContent = `✓ Copiadas ${ok}` + (fail ? `, ${fail} fallidas` : "") + ` a @${currentChannel}.`;
    $("btncopyselected").disabled = false;
    refreshSongs();
    refreshEditorSelect();
    $("btnloadcopy").click(); // refrescar la lista (duplicados)
  });
  $("copywatch").addEventListener("click", () => {
    navigator.clipboard.writeText(watchurl.value).then(() => flash($("copywatch"), "¡Copiada!"));
  });

  // ---- import múltiple + playlist ----
  async function importOne(url) {
    const r = await api("/import", { method: "POST", body: JSON.stringify({ url }) });
    if (r.type === "playlist") return r;
    if ($("autosync").checked && r.song) {
      // Suno trae letra → alinear; si faltase → transcripción automática
      const hasLyrics = Boolean(r.song.hasLyrics);
      if (hasLyrics) await syncSong(r.song.number, importstatus);
      else await transcribeSong(r.song.number, importstatus);
    }
    return r;
  }

  $("btnbatch").addEventListener("click", async () => {
    const raw = $("batchUrls").value.trim();
    if (!raw) return;
    let urls = raw.split(/\r?\n/).map((u) => u.trim()).filter(Boolean);
    if (urls.length === 0) return;
    $("btnbatch").disabled = true;
    $("btnimport").disabled = true;
    const autosync = $("autosync").checked;

    // si hay una sola línea y es playlist, la expandimos
    if (urls.length === 1 && /playlist/i.test(urls[0])) {
      importstatus.textContent = "Leyendo playlist…";
      try {
        const r = await api("/import", { method: "POST", body: JSON.stringify({ url: urls[0] }) });
        if (r.type === "playlist") {
          urls = r.ids.map((id) => `https://suno.com/song/${id}`);
          importstatus.textContent = `Playlist con ${urls.length} canciones (${r.already} ya en catálogo). Importando…`;
        }
      } catch (err) {
        importstatus.textContent = "✗ Playlist: " + err.message;
        $("btnbatch").disabled = false;
        $("btnimport").disabled = false;
        return;
      }
    }

    let okCount = 0;
    let failCount = 0;
    for (let i = 0; i < urls.length; i++) {
      importstatus.textContent = `${i + 1}/${urls.length}: importando… (tarda ~10s cada una${autosync ? " + sincronización" : ""})`;
      try {
        await importOne(urls[i]);
        okCount++;
      } catch (err) {
        failCount++;
        console.warn("import falló", urls[i], err.message);
      }
      refreshSongs();
    }
    importstatus.textContent =
      `✓ Lista: ${okCount} importadas` + (failCount ? `, ${failCount} fallidas (¿ya estaban o enlace malo?)` : "") + ".";
    $("batchUrls").value = "";
    $("btnbatch").disabled = false;
    $("btnimport").disabled = false;
    refreshSongs();
    refreshEditorSelect();
  });

  // ---- canciones propias (MP3 o YouTube + letra) ----
  $("btnownimport").addEventListener("click", async () => {
    const title = $("ownTitle").value.trim();
    const lyrics = $("ownLyrics").value;
    const file = $("ownFile").files[0];
    const yt = $("ownYoutube").value.trim();
    const status = $("ownstatus");
    if (!title) {
      status.textContent = "✗ Escribe un título";
      return;
    }
    if (!file && !yt) {
      status.textContent = "✗ Sube un MP3 o pega un enlace de YouTube";
      return;
    }
    $("btnownimport").disabled = true;
    const stopElapsed = startElapsed(
      yt ? "Descargando de YouTube (~30s)" : "Importando audio",
      status
    );
    try {
      let r;
      if (file) {
        const fd = new FormData();
        fd.append("audio", file);
        fd.append("title", title);
        fd.append("lyrics", lyrics);
        const res = await fetch(`/api/import-local?token=${encodeURIComponent(token)}`, {
          method: "POST",
          headers: { "x-admin-token": token },
          body: fd,
        });
        if (!res.ok) {
          const b = await res.json().catch(() => ({}));
          throw new Error(b.error || `HTTP ${res.status}`);
        }
        r = await res.json();
      } else {
        r = await api("/import-youtube", {
          method: "POST",
          body: JSON.stringify({ url: yt, title, lyrics }),
        });
      }
      stopElapsed();
      status.textContent = `✓ #${r.song.number} «${r.song.title}» importada.`;
      $("ownTitle").value = "";
      $("ownYoutube").value = "";
      $("ownLyrics").value = "";
      $("ownFile").value = "";
      refreshSongs();
      refreshEditorSelect();
      if ($("autosync").checked) {
        // con letra pegada → alineamos; sin letra → la IA la transcribe del audio
        if (r.song.hasLyrics) {
          status.textContent += " Sincronizando letra…";
          await syncSong(r.song.number, status);
        } else {
          status.textContent += " Sin letra — la IA la transcribe del audio…";
          await transcribeSong(r.song.number, status);
        }
      }
    } catch (err) {
      stopElapsed();
      status.textContent = "✗ " + err.message;
    } finally {
      $("btnownimport").disabled = false;
    }
  });

  // ---- atajos de teclado ----
  document.addEventListener("keydown", (e) => {
    if (features.keyboardShortcuts === false) return;
    if (e.target.matches("input, textarea, select")) return;
    if (e.key === " ") {
      e.preventDefault();
      if (!$("btnpause").disabled) $("btnpause").click();
      else if (!$("btnresume").disabled) $("btnresume").click();
    } else if (e.key === "s" || e.key === "S") {
      $("btnskip").click();
    } else if (e.key === "r" || e.key === "R") {
      if (!$("btnrestart").disabled) $("btnrestart").click();
    } else if (e.key === "m" || e.key === "M") {
      $("btnmute").click();
    }
  });

  setInterval(refreshHistory, 30000);
  setInterval(refreshHealth, 60000);

  function escapeHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function flash(btn, text) {
    const old = btn.textContent;
    btn.textContent = text;
    setTimeout(() => (btn.textContent = old), 1200);
  }

  loadConfig();
  refreshSongs();
  refreshQueue();
  refreshHistory();
  refreshHealth();
  refreshEditorSelect();
})();
