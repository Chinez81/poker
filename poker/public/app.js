"use strict";
(() => {
  // ---------- utilitare ----------
  const $app = document.getElementById("app");
  const $toast = document.getElementById("toast");
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = n => Number(n || 0).toLocaleString("ro-RO");
  const mmss = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (_) {} },
    del(k) { try { localStorage.removeItem(k); } catch (_) {} },
  };
  let toastTimer = null;
  function toast(msg) { $toast.textContent = msg; $toast.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => $toast.hidden = true, 3500); }
  // codul acestui telefon (pentru Poker Friends: linkul merge doar pe telefonul aprobat de gazdă)
  let DEV = store.get("poker:dev");
  if (!DEV || !/^[a-z0-9]{8,40}$/.test(DEV)) { DEV = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => (b % 36).toString(36)).join("") + Date.now().toString(36); store.set("poker:dev", DEV); }
  async function post(route, body) {
    const r = await fetch("/api/" + route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(Object.assign({ code, token, dev: DEV }, body || {})) });
    let data = {}; try { data = await r.json(); } catch (_) {}
    if (!r.ok) { const e = new Error(data.error || "Ceva nu a mers. Încearcă din nou."); e.data = data; throw e; }
    return data;
  }
  // înlocuiește conținutul doar dacă s-a schimbat și nimeni nu scrie în el
  function patch(id, html, root) {
    const el = (root || document).querySelector("#" + id);
    if (!el) return;
    if (el._html === html) return;
    const a = document.activeElement;
    if (a && el.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) return;
    el._html = html; el.innerHTML = html;
  }
  const COLOR_NAMES = { verde: "Verde", albastru: "Albastru", rosu: "Roșu", mov: "Mov", negru: "Negru" };

  // ---------- stare ----------
  let code = null, token = null, S = null, prevS = null, es = null, screen = null;
  let draft = null, draftDirty = false;
  let raiseOpen = false, raiseVal = 0, lastHandId = null, wasMyTurn = false, emojiOpen = false;
  let drawer = null, drawerTab = "chat", seenChat = 0;
  let evType = store.get("poker:evType") || "turneu", evGames = Number(store.get("poker:evGames") || 5), evScoring = store.get("poker:evScoring") !== "0", chooserOpen = false;
  let avatarSent = false;
  const confirmUntil = {};
  const firstSeen = new Map();
  const m = location.pathname.match(/^\/masa\/([A-Za-z0-9]{4,8})(?:\/(s\.[A-Za-z0-9_-]+\.[a-f0-9]{20}))?/);
  const urlCode = m ? m[1].toUpperCase() : null;
  const isPracticeCode = c => /^M[A-Z0-9]{5}$/.test(c || "");
  // linkul personal (de pe WhatsApp) = identitatea ta în aplicație; deschide ecranul principal (Home)
  const IDK = "poker:id";
  const isIdCode = c => c === "POKER8" || c === "FRIENDS";
  const idLinkUrl = m && m[2] && isIdCode(urlCode);
  if (m && m[2]) {
    if (idLinkUrl) { store.set(IDK, m[2]); store.set("poker:idCode", urlCode); }
    else store.set("poker:" + urlCode, m[2]);
  }
  if (!store.get(IDK)) { // versiunile vechi țineau linkul în „lastLink”
    const ll = store.get("poker:lastLink"), mm = ll && ll.match(/^\/masa\/(POKER8|FRIENDS)\/(s\.[A-Za-z0-9_-]+\.[a-f0-9]{20})$/);
    if (mm) { store.set(IDK, mm[2]); store.set("poker:idCode", mm[1]); }
  }
  function goHome() { if ((window.Official && window.Official.hasUnsaved && window.Official.hasUnsaved()) || (window.Mini && window.Mini.hasUnsaved && window.Mini.hasUnsaved())) return toast("Ai modificări nesalvate. Salvează-le întâi."); location.href = "/"; }
  let restored = false;

  // ---------- sunete ----------
  let audioCtx = null, master = null;
  let volume = Number(store.get("poker:vol") ?? 0.6); if (!(volume >= 0 && volume <= 1)) volume = 0.6;
  let muted = store.get("poker:mute") === "1";
  function audio() {
    if (!audioCtx) {
      try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); master = audioCtx.createGain(); master.connect(audioCtx.destination); } catch (_) { return null; }
    }
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
    master.gain.value = muted ? 0 : volume * 1.8;
    return audioCtx;
  }
  document.addEventListener("pointerdown", () => audio(), { once: true });
  function tone(freq, dur, type, vol, delay, slide) {
    const ac = audioCtx; if (!ac || muted || volume === 0) return;
    const t0 = ac.currentTime + (delay || 0);
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = type || "sine"; o.frequency.setValueAtTime(freq, t0);
    if (slide) o.frequency.exponentialRampToValueAtTime(slide, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(vol || 0.3, t0 + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(master); o.start(t0); o.stop(t0 + dur + 0.02);
  }
  function noise(dur, vol, delay, hp) {
    const ac = audioCtx; if (!ac || muted || volume === 0) return;
    const t0 = ac.currentTime + (delay || 0);
    const buf = ac.createBuffer(1, Math.floor(ac.sampleRate * dur), ac.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
    const src = ac.createBufferSource(); src.buffer = buf;
    const f = ac.createBiquadFilter(); f.type = "highpass"; f.frequency.value = hp || 2000;
    const g = ac.createGain(); g.gain.value = vol || 0.3;
    src.connect(f); f.connect(g); g.connect(master); src.start(t0);
  }
  // ---------- sunete noi: fise reale pe postav, check, fold, raise ----------
  function nbuf(dur, shape) {
    const ac = audioCtx, n = Math.max(1, Math.floor(ac.sampleRate * dur));
    const buf = ac.createBuffer(1, n, ac.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, shape || 2);
    return buf;
  }
  // un clinchet de fisă: lovitura ceramică (două rezonanțe) + un „click” scurt
  function clack(delay, vol, pitch) {
    const ac = audioCtx; if (!ac || muted || volume === 0) return;
    const t0 = ac.currentTime + delay, p = pitch || 1;
    const src = ac.createBufferSource(); src.buffer = nbuf(0.03, 4);
    const f1 = ac.createBiquadFilter(); f1.type = "bandpass"; f1.frequency.value = (3800 + Math.random() * 1600) * p; f1.Q.value = 6;
    const f2 = ac.createBiquadFilter(); f2.type = "bandpass"; f2.frequency.value = (1700 + Math.random() * 500) * p; f2.Q.value = 4;
    const g1 = ac.createGain(); g1.gain.value = vol; const g2 = ac.createGain(); g2.gain.value = vol * 0.55;
    src.connect(f1); f1.connect(g1); g1.connect(master); src.connect(f2); f2.connect(g2); g2.connect(master);
    src.start(t0);
    const o = ac.createOscillator(), og = ac.createGain();
    o.type = "sine"; o.frequency.setValueAtTime((5200 + Math.random() * 1400) * p, t0);
    og.gain.setValueAtTime(vol * 0.18, t0); og.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.035);
    o.connect(og); og.connect(master); o.start(t0); o.stop(t0 + 0.05);
  }
  function clatter(n, span, vol, pitch) { let t = 0; for (let i = 0; i < n; i++) { clack(t, vol * (0.65 + Math.random() * 0.5), pitch); t += (span / n) * (0.4 + Math.random() * 1.1); } }
  // alunecare pe postav (fise împinse / cărți aruncate)
  function slide(dur, vol, f0, f1, delay) {
    const ac = audioCtx; if (!ac || muted || volume === 0) return;
    const t0 = ac.currentTime + (delay || 0);
    const src = ac.createBufferSource(); src.buffer = nbuf(dur, 0.6);
    const f = ac.createBiquadFilter(); f.type = "bandpass"; f.Q.value = 0.9;
    f.frequency.setValueAtTime(f0, t0); f.frequency.exponentialRampToValueAtTime(f1, t0 + dur);
    const g = ac.createGain(); g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(vol, t0 + dur * 0.25); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f); f.connect(g); g.connect(master); src.start(t0);
  }
  // bătaie în masă (check): impuls grav + lemn
  function knock(delay, vol) {
    const ac = audioCtx; if (!ac || muted || volume === 0) return;
    const t0 = ac.currentTime + delay;
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = "sine"; o.frequency.setValueAtTime(190, t0); o.frequency.exponentialRampToValueAtTime(80, t0 + 0.09);
    g.gain.setValueAtTime(vol, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.12);
    o.connect(g); g.connect(master); o.start(t0); o.stop(t0 + 0.14);
    const src = ac.createBufferSource(); src.buffer = nbuf(0.04, 3);
    const f = ac.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = 900;
    const g2 = ac.createGain(); g2.gain.value = vol * 0.9;
    src.connect(f); f.connect(g2); g2.connect(master); src.start(t0);
  }
  function chime(freqs, vol, delay, gap) { freqs.forEach((fq, i) => { tone(fq, 0.22, "sine", vol, (delay || 0) + i * (gap || 0.07)); tone(fq * 2, 0.12, "sine", vol * 0.25, (delay || 0) + i * (gap || 0.07)); }); }
  const SND = {
    bet(big) { slide(0.12, 0.12, 1800, 900); clatter(big ? 7 : 4, big ? 0.22 : 0.13, 0.55); },
    call() { slide(0.1, 0.1, 1600, 900); clatter(3, 0.1, 0.5); },
    raise() { slide(0.22, 0.2, 2600, 700); clatter(8, 0.26, 0.6, 1.05); chime([784, 1175], 0.16, 0.2); },
    allin() { slide(0.35, 0.26, 2400, 500); clatter(14, 0.5, 0.6); tone(98, 0.35, "sine", 0.35, 0.05); chime([659, 988, 1319], 0.18, 0.3); },
    gather() { slide(0.3, 0.14, 1400, 600); clatter(6, 0.3, 0.35, 0.95); },
    collect() { slide(0.45, 0.18, 1200, 500); clatter(14, 0.7, 0.45, 0.95); },
    deal() { slide(0.07, 0.2, 5000, 2500); slide(0.07, 0.18, 5000, 2500, 0.1); },
    card() { slide(0.08, 0.2, 4500, 2200); },
    chips() { clatter(4, 0.15, 0.5); },
    check() { knock(0, 0.55); knock(0.13, 0.45); },
    fold() { slide(0.2, 0.16, 3200, 700); },
    turn() { chime([880, 1320], 0.2); },
    win() { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.2, "triangle", 0.22, i * 0.09)); },
    pot() { clatter(3, 0.1, 0.4); },
    emoji() { tone(1000, 0.08, "sine", 0.15, 0, 1400); },
    tick() { tone(1400, 0.06, "square", 0.12); },
    alarm() { [0, 0.18, 0.36, 0.54].forEach((d, i) => tone(i % 2 ? 988 : 1319, 0.16, "square", 0.22, d)); },
  };
  function playDiff(prev, cur) {
    if (!audioCtx || !cur || !cur.started || cur.finished) return;
    const h = cur.hand, ph = prev && prev.hand;
    if (h && (!ph || ph.id !== h.id)) { SND.deal(); return; }
    if (!h || !ph) return;
    if (h.board.length > ph.board.length) { SND.card(); if (ph.currentBet > 0 || prev.players.some(p => p.bet > 0)) SND.gather(); }
    const lastOf = s => Object.fromEntries(s.players.map(p => [p.id, p.last]));
    const a = lastOf(prev), b = lastOf(cur);
    let played = false;
    for (const id in b) {
      if (b[id] && b[id] !== a[id] && !played) {
        const l = b[id];
        if (l === "Pas") SND.fold(); else if (l === "Check") SND.check();
        else if (/^All-in/.test(l)) SND.allin();
        else if (/^Raise/.test(l)) SND.raise();
        else if (/^Call/.test(l)) SND.call();
        else if (/^Bet/.test(l)) { const pl = cur.players.find(x => x.id === id); SND.bet(pl && pl.bet >= 5 * (cur.blinds ? cur.blinds.bb : 1)); }
        played = true;
      }
    }
    if (h.done && !ph.done) {
      const me = cur.players.find(p => p.me);
      SND.collect();
      if (me && me.winner) setTimeout(() => SND.win(), 450);
    }
    const pe = Object.fromEntries(prev.players.map(p => [p.id, p.emoji && p.emoji.e]));
    if (cur.players.some(p => p.emoji && p.emoji.e && p.emoji.leftMs > 3000 && !pe[p.id])) SND.emoji();
  }

  // ---------- cărți ----------
  const SUIT = { s: "♠", h: "♥", d: "♦", c: "♣" };
  const RANK = r => r === "T" ? "10" : r;
  function card(c, cls, winSet, key) {
    if (!c) return "";
    let anim = "";
    if (key) { if (!firstSeen.has(key)) firstSeen.set(key, Date.now()); if (Date.now() - firstSeen.get(key) < 450) anim = " new"; }
    if (c === "??") return `<span class="card back ${cls || ""}${anim}"></span>`;
    const red = c[1] === "h" || c[1] === "d";
    const win = winSet && winSet.has(c) ? " win" : "";
    return `<span class="card ${red ? "red" : ""} ${cls || ""}${win}${anim}" aria-label="${RANK(c[0])}${SUIT[c[1]]}"><span class="ix"><span class="r">${RANK(c[0])}</span><span class="s">${SUIT[c[1]]}</span></span><span class="pip">${SUIT[c[1]]}</span></span>`;
  }

  // ---------- poze de profil ----------
  const avatarUrl = p => `/api/avatar?code=${encodeURIComponent(code)}&id=${p.id}&v=${p.avatarV}`;
  function initials(n) { return String(n || "?").split(/\s+/).map(w => w[0] || "").join("").slice(0, 2).toUpperCase(); }
  function hue(n) { let h = 0; for (const ch of String(n)) h = (h * 31 + ch.charCodeAt(0)) % 360; return h; }
  function avatar(p, cls) {
    if (p.avatarV) return `<span class="av ${cls || ""}"><img src="${avatarUrl(p)}" alt=""></span>`;
    return `<span class="av ${cls || ""}" style="background:hsl(${hue(p.name)} 45% 32%)">${esc(initials(p.name))}</span>`;
  }
  function pickAvatar() {
    const inp = document.createElement("input"); inp.type = "file"; inp.accept = "image/*";
    inp.onchange = () => {
      const f = inp.files && inp.files[0]; if (!f) return;
      const img = new Image(), url = URL.createObjectURL(f);
      img.onload = async () => {
        const size = 160, cv = document.createElement("canvas"); cv.width = cv.height = size;
        const ctx = cv.getContext("2d"), m = Math.min(img.width, img.height);
        ctx.drawImage(img, (img.width - m) / 2, (img.height - m) / 2, m, m, 0, 0, size, size);
        URL.revokeObjectURL(url);
        const data = cv.toDataURL("image/jpeg", 0.82);
        try { await post(S ? "avatar" : "hubAvatar", { data }); store.set("poker:avatar", data); toast("Poza a fost pusă."); if (window._afterAvatar) window._afterAvatar(); } catch (err) { toast(err.message); }
      };
      img.onerror = () => toast("Imaginea nu a putut fi citită. Alege altă poză.");
      img.src = url;
    };
    inp.click();
  }
  async function removeAvatar() { try { await post(S ? "avatar" : "hubAvatar", { data: "" }); store.del("poker:avatar"); if (window._afterAvatar) window._afterAvatar(); } catch (err) { toast(err.message); } }
  function maybeSendAvatar() {
    if (avatarSent || !S) return;
    avatarSent = true;
    const me = S.players.find(p => p.me), saved = store.get("poker:avatar");
    if (me && !me.avatarV && saved) post("avatar", { data: saved }).catch(() => {});
  }

  // ---------- aplicația pe ecranul principal + actualizări ----------
  let installEvt = null, loadedVersion = null, updateShown = false;
  window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installEvt = e; refreshAppPanels(); });
  window.addEventListener("appinstalled", () => { installEvt = null; toast("Aplicația a fost adăugată pe ecranul principal."); refreshAppPanels(); });
  function refreshAppPanels() { if (screen === "lobby") patch("appArea", appHtml()); if (drawer && drawerTab === "me") updateDrawer(true); }
  function appHtml() {
    const isStandalone = window.matchMedia && window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
    let h = "";
    if (isStandalone) h += `<p class="hint">✅ Folosești aplicația de pe ecranul principal.</p>`;
    else if (installEvt) h += `<button class="btn primary" data-act="install">📲 Instalează aplicația pe ecranul principal</button><p class="hint">Apare iconița „POKER KY” lângă celelalte aplicații și intri direct la masa ta.</p>`;
    else h += `<button class="btn primary" data-act="installHelp">📲 Pune aplicația pe ecranul principal</button><p class="hint">Iconița „POKER KY” te duce direct la masa ta, ca o aplicație.</p>`;
    h += `<button class="btn" data-act="reload">🔄 Actualizează (încarcă ultima versiune)</button>`;
    return h;
  }
  async function doInstall() {
    if (installEvt) { installEvt.prompt(); try { await installEvt.userChoice; } catch (_) {} installEvt = null; refreshAppPanels(); return; }
    showInstallHelp();
  }
  function showInstallHelp() {
    const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const m = document.createElement("div"); m.className = "modal";
    m.innerHTML = `<div class="modal-box left"><h3>📲 Pe ecranul principal</h3>${ios ? `
      <ol class="steps"><li>Deschide linkul tău în <b>Safari</b> (nu din WhatsApp sau alt browser).</li>
      <li>Apasă <b>Partajează</b> – pătratul cu săgeata în sus, jos pe ecran.</li>
      <li>Derulează și alege <b>Adaugă pe ecranul principal</b>, apoi <b>Adaugă</b>.</li>
      <li>De acum intri la masă din iconița <b>POKER KY</b>.</li></ol>` : `
      <ol class="steps"><li>Deschide linkul tău în <b>Chrome</b>.</li>
      <li>Apasă cele <b>3 puncte</b> din dreapta sus.</li>
      <li>Alege <b>Adaugă pe ecranul de pornire</b> (sau <b>Instalează aplicația</b>), apoi <b>Adaugă</b>.</li>
      <li>De acum intri la masă din iconița <b>POKER KY</b>.</li></ol>`}<button class="btn wide">Am înțeles</button></div>`;
    m.onclick = e => { if (e.target === m || e.target.closest("button")) m.remove(); };
    document.body.appendChild(m);
  }
  function hardReload() {
    try { if (navigator.serviceWorker) navigator.serviceWorker.getRegistrations().then(rs => rs.forEach(r => r.update())); } catch (_) {}
    location.reload();
  }
  function checkVersion() {
    if (!S || !S.appVersion) return;
    if (!loadedVersion) { loadedVersion = S.appVersion; return; }
    if (S.appVersion !== loadedVersion && !updateShown) {
      updateShown = true;
      const b = document.createElement("div"); b.className = "updbar";
      b.innerHTML = `<span>✨ Există o versiune nouă a jocului.</span><button class="btn small primary">🔄 Actualizează</button>`;
      b.querySelector("button").onclick = hardReload;
      document.body.appendChild(b);
    }
  }

  // ---------- notificări pe telefon, vibrații, ecran aprins ----------
  const canPush = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia && window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  let swReg = null, pushSent = false;
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").then(r => { swReg = r; }).catch(() => {});
  function vib(pattern) { try { navigator.vibrate && navigator.vibrate(pattern); } catch (_) {} }
  function notifState() {
    if (!canPush) return isIOS && !standalone ? "ios-home" : "unsupported";
    return Notification.permission; // "granted" | "denied" | "default"
  }
  function urlB64ToUint8(b64) { const pad = "=".repeat((4 - b64.length % 4) % 4); const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from([...raw].map(c => c.charCodeAt(0))); }
  async function subscribePush(ask) {
    if (!canPush || !code || !token) return false;
    try {
      if (Notification.permission !== "granted") {
        if (!ask) return false;
        const perm = await Notification.requestPermission();
        if (perm !== "granted") { toast("Notificările nu au fost permise. Le poți porni din setările browserului."); return false; }
      }
      const reg = swReg || await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        const { key } = await (await fetch("/api/vapid")).json();
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(key) });
      }
      await post(S ? "push" : "hubPush", { sub: sub.toJSON() });
      pushSent = true;
      if (ask) toast("Gata! Primești notificare când e rândul tău.");
      return true;
    } catch (err) { if (ask) toast("Notificările nu au putut fi pornite pe acest telefon."); return false; }
  }
  function sendVisibility() { if (code && token && S) post("visible", { visible: document.visibilityState === "visible" }).catch(() => {}); }
  document.addEventListener("visibilitychange", () => { sendVisibility(); if (document.visibilityState === "visible") keepAwake(); });
  // ecranul rămâne aprins cât ești la masă
  let wakeLock = null;
  async function keepAwake() {
    if (screen !== "table" || !("wakeLock" in navigator) || document.visibilityState !== "visible") return;
    try { if (!wakeLock) { wakeLock = await navigator.wakeLock.request("screen"); wakeLock.addEventListener("release", () => { wakeLock = null; }); } } catch (_) {}
  }
  function notifHtml() {
    const st = notifState();
    if (st === "granted") return `<p class="hint">🔔 Notificările sunt pornite pe acest telefon: primești „E rândul tău” și „Mai ai 10 secunde” chiar dacă ai ieșit din browser.</p>`;
    if (st === "ios-home") return `<p class="hint">🔔 Pe iPhone, notificările merg doar din aplicația de pe ecranul principal: în Safari apasă <b>Partajează</b> (pătratul cu săgeată) → <b>Adaugă pe ecranul principal</b>, apoi deschide masa de acolo și pornește notificările.</p>`;
    if (st === "unsupported") return `<p class="hint">Browserul acesta nu permite notificări. Încearcă Chrome (Android) sau aplicația de pe ecranul principal (iPhone).</p>`;
    if (st === "denied") return `<p class="hint">Notificările sunt blocate pentru acest site. Le poți permite din setările browserului (Setări site → Notificări).</p>`;
    return `<button class="btn primary" data-act="enablePush">🔔 Pornește notificările pe acest telefon</button><p class="hint">Primești „E rândul tău” și „Mai ai 10 secunde”, cu sunet și vibrație, chiar dacă telefonul e blocat.</p>`;
  }

  // gazda își ține minte lista de jucători și setările (masa se poate reface după o repornire)
  function hostMemory() {
    if (!S || !S.isHost || S.practice) return;
    const key = "poker:room:" + S.code;
    let saved = null; try { saved = JSON.parse(store.get(key) || "null"); } catch (_) {}
    // masa a fost refăcută (server repornit): punem la loc lista și setările gazdei
    if (saved && saved.roomId && saved.roomId !== S.roomId && !S.started) {
      if (restored === S.roomId) return;
      restored = S.roomId;
      post("restore", { roster: saved.roster, settings: saved.v === S.settingsVersion ? saved.settings : null, v: saved.v }).catch(() => {});
      return;
    }
    store.set(key, JSON.stringify({ roster: S.players.filter(p => !p.bot).map(p => p.name), settings: S.settings, roomId: S.roomId, v: S.settingsVersion }));
  }

  // ---------- punctajul oficial ----------
  // ⏱ timerul (unul singur, pentru turneu și mini turneu)
  const myName = () => (HS && HS.name) || (S && (S.players.find(p => p.me) || {}).name) || "";
  window.PokerTimer.init({
    me: myName,
    api: (op, extra) => fetch("/api/timer", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(Object.assign({ token: store.get(IDK) || token, dev: DEV, op }, extra || {})) }).then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || "Nu a mers."); return j; }),
    toast: m => toast(m),
    notif: { state: () => notifState(), ask: () => subscribePush(true) },
    home: () => goHome(),
  });
  // 🎲 MINI TURNEU LIVE
  async function openMini() {
    let p;
    try {
      const r = await fetch("/api/mini?token=" + encodeURIComponent(store.get(IDK) || token || "") + "&dev=" + encodeURIComponent(DEV), { cache: "no-store" });
      p = await r.json();
      if (!r.ok) return toast(p.error || "Nu ai acces la MINI TURNEU LIVE.");
    } catch (_) { return toast("MINI TURNEU LIVE nu s-a putut încărca. Verifică internetul."); }
    const idTok = store.get(IDK) || token;
    const postId = (route, body) => fetch("/api/" + route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(Object.assign({ token: idTok, dev: DEV }, body)) }).then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || "Nu a mers."); return j; });
    window.Mini.open(p, { toast, confirm: confirmBox, typed: (t, x, n, ok) => window.PokerAdmin.confirmName(t, x, n, ok),
      save: data => postId("mini", { data }), admin: (cmd, body) => postId("adm_" + cmd, body || {}),
      reload: async () => { const r = await fetch("/api/mini?token=" + encodeURIComponent(idTok) + "&dev=" + encodeURIComponent(DEV), { cache: "no-store" }); return r.json(); },
      home: () => goHome() });
  }
  const liveUrl = () => "/api/official?token=" + encodeURIComponent(store.get(IDK) || token || "") + "&dev=" + encodeURIComponent(DEV);
  async function openOfficial() {
    let p;
    try {
      const r = await fetch(liveUrl(), { cache: "no-store" });
      p = await r.json();
      if (!r.ok) return toast(p.error || "Nu ai acces la POKER LIVE.");
    } catch (_) { return toast("POKER LIVE nu s-a putut încărca. Verifică internetul."); }
    const idTok = store.get(IDK) || token;
    const postId = (route, body) => fetch("/api/" + route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(Object.assign({ token: idTok, dev: DEV }, body)) }).then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || "Nu a mers."); return j; });
    window.Official.open(p, { canWrite: !!p.canEdit, toast,
      save: (data, extra) => postId("official", Object.assign({ data }, extra || {})),
      admin: (cmd, body) => postId("adm_" + cmd, body || {}),
      confirm: confirmBox, typed: (t, x, n, ok) => window.PokerAdmin.confirmName(t, x, n, ok),
      print: blank => window.PokerAdmin.printSheet(ctx(), blank) });
  }
  // ---------- numele meselor și legătura cu meniul gazdei ----------
  const roomTitle = () => !S ? "POKER KY" : S.practice ? "🎯 Poker Training" : S.mainRoom ? "🟢 POKER TOURNAMENT" : S.simpleRoom ? "🔵 POKER SIMPLE GAME" : S.friendsRoom ? "🔴 POKER FRIENDS" : "POKER KY";
  function ctx() {
    return { S: () => S, post, toast, esc, fmt, openOfficial, liveUrl, openDrawer, closeDrawer, goMyTable, goFriends, goMainTable, goHome, hardReload, showInstallHelp,
      subscribePush, notifHtml, appHtml, origin: location.origin, screen: () => screen, inviteAction, eventAction, invitePanelHtml, confirmBox,
      isAdmin: () => S ? !!S.admin : !!(HS && HS.admin) };
  }
  async function goFriends() { const r = await post("friendsEnter"); location.href = r.url; }
  function navHtml() {
    if (!S) return "";
    let h = "";
    if (S.friendsRoom) h += `<button class="btn wide" data-act="fscore">📊 Punctaj Poker Friends</button>`;
    if (S.otherRunning) h += `<p class="hint">ℹ️ La ${esc(S.otherRunning)} se joacă acum. Aici poți porni un joc după ce se termină acolo.</p>`;
    return h;
  }
  const homeBar = () => `<div class="homebar"><button class="btn homebtn" data-act="home">🏠 Home</button></div>`;
  // ---------- „Poker Training”: masa de antrenament cu boți ----------
  async function goMyTable() {
    const r = await post("practice");
    store.set("poker:practiceLink", r.url); store.set("poker:" + r.code, r.token);
    location.href = r.url;
  }
  function goMainTable() { goHome(); }
  async function practiceAction(a, b) {
    if (a === "myTable") { await goMyTable(); return true; }
    if (a === "backMain") { goMainTable(); return true; }
    if (a === "practiceStart") {
      if (S.started && !S.finished && !confirmed("practiceStart", b, "Jocul curent se oprește. Apasă din nou")) return true;
      await post("practiceStart"); if (drawer) closeDrawer(); return true;
    }
    if (a === "practiceClose") { if (confirmed("practiceClose", b, "Sigur? Apasă din nou")) { await post("abort"); if (drawer) closeDrawer(); } return true; }
    return false;
  }
  const PRACTICE_INFO_ = "Joc simplu, fără punctaj. Fiecare începe cu 50.000 de fise, blind-uri și timp ca la masa mare. Dacă rămâi fără fise, reintri cu 50.000 de câte ori vrei.";
  const PRACTICE_INFO = PRACTICE_INFO_;
  window.addEventListener("beforeunload", e => { if (window.Official && window.Official.hasUnsaved()) { e.preventDefault(); e.returnValue = ""; } });

  // ---------- voce live (WebRTC): fiecare microfon pornit trimite sunetul direct celorlalți ----------
  let voiceOn = false, micStream = null, iceCfg = null;
  const vOut = {}, vIn = {}; // id jucător -> legătură (eu vorbesc / eu ascult)
  let voiceVol = Number(store.get("poker:vvol") ?? 1); if (!(voiceVol >= 0 && voiceVol <= 1)) voiceVol = 1;
  let voiceMuted = store.get("poker:vmute") === "1", needTapAudio = false;
  const audioBox = document.createElement("div"); audioBox.style.display = "none"; document.body.appendChild(audioBox);
  async function iceServers() { if (!iceCfg) { try { iceCfg = (await (await fetch("/api/ice")).json()).iceServers; } catch (_) { iceCfg = [{ urls: "stun:stun.l.google.com:19302" }]; } } return iceCfg; }
  function sig(to, data) { post("rtc", { to, data }).catch(() => {}); }
  function queueIce(conn, c) { if (conn.pc.remoteDescription) conn.pc.addIceCandidate(c).catch(() => {}); else conn.q.push(c); }
  function flushIce(conn) { conn.q.splice(0).forEach(c => conn.pc.addIceCandidate(c).catch(() => {})); }
  async function micToggle() {
    if (voiceOn) return micOff();
    if (!navigator.mediaDevices || !window.RTCPeerConnection) return toast("Telefonul acesta nu permite vorbirea din browser.");
    try { micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
    catch (_) { return toast("Nu am primit voie la microfon. Permite microfonul pentru acest site din setările browserului."); }
    voiceOn = true; audio();
    post("talk", { on: true }).catch(() => {});
    connectListeners();
    refreshMic();
  }
  function micOff() {
    voiceOn = false;
    if (micStream) micStream.getTracks().forEach(t => t.stop()); micStream = null;
    Object.keys(vOut).forEach(id => { sig(id, { t: "bye" }); try { vOut[id].pc.close(); } catch (_) {} delete vOut[id]; });
    post("talk", { on: false }).catch(() => {});
    refreshMic();
  }
  function refreshMic() { document.querySelectorAll("[data-act=mic]").forEach(b => { b.classList.toggle("on", voiceOn); b.innerHTML = micLabel(); }); }
  function micLabel() { return voiceOn ? "🎤<span>Vorbești</span>" : "🎤"; }
  function micBtn() { return `<button class="micbtn ${voiceOn ? "on" : ""}" data-act="mic" aria-label="Microfon">${micLabel()}</button>`; }
  async function connectListeners() {
    if (!voiceOn || !S || !micStream) return;
    const live = S.players.filter(p => !p.me && p.connected && !p.bot);
    Object.keys(vOut).forEach(id => { if (!live.some(p => p.id === id)) { try { vOut[id].pc.close(); } catch (_) {} delete vOut[id]; } });
    const ice = await iceServers();
    for (const p of live) {
      if (vOut[p.id] || !voiceOn || !micStream) continue;
      const pc = new RTCPeerConnection({ iceServers: ice });
      const conn = vOut[p.id] = { pc, q: [] };
      micStream.getTracks().forEach(t => pc.addTrack(t, micStream));
      pc.onicecandidate = e => { if (e.candidate) sig(p.id, { t: "ice", dir: "out", c: e.candidate }); };
      pc.onconnectionstatechange = () => { if (["failed", "closed"].includes(pc.connectionState) && vOut[p.id] === conn) delete vOut[p.id]; };
      const offer = await pc.createOffer(); await pc.setLocalDescription(offer);
      sig(p.id, { t: "offer", sdp: pc.localDescription });
    }
  }
  function closeIn(id) { const c = vIn[id]; if (!c) return; try { c.pc.close(); } catch (_) {} if (c.audio) { c.audio.srcObject = null; c.audio.remove(); } delete vIn[id]; }
  const rtcChain = {};
  function onRtc(from, d) { rtcChain[from] = (rtcChain[from] || Promise.resolve()).then(() => handleRtc(from, d)); }
  async function handleRtc(from, d) {
    try {
      if (d.t === "offer") {
        closeIn(from);
        const pc = new RTCPeerConnection({ iceServers: await iceServers() });
        const el = document.createElement("audio"); el.autoplay = true; el.playsInline = true; audioBox.appendChild(el);
        const conn = vIn[from] = { pc, q: [], audio: el };
        pc.ontrack = e => { el.srcObject = e.streams[0]; el.volume = voiceVol; el.muted = voiceMuted; el.play().catch(() => { needTapAudio = true; toast("Atinge ecranul ca să auzi vocile."); }); };
        pc.onicecandidate = e => { if (e.candidate) sig(from, { t: "ice", dir: "in", c: e.candidate }); };
        await pc.setRemoteDescription(d.sdp); flushIce(conn);
        const ans = await pc.createAnswer(); await pc.setLocalDescription(ans);
        sig(from, { t: "answer", sdp: pc.localDescription });
      } else if (d.t === "answer") { const c = vOut[from]; if (c) { await c.pc.setRemoteDescription(d.sdp); flushIce(c); } }
      else if (d.t === "ice") { const c = d.dir === "out" ? vIn[from] : vOut[from]; if (c) queueIce(c, d.c); }
      else if (d.t === "bye") closeIn(from);
    } catch (_) {}
  }
  document.addEventListener("pointerdown", () => { if (needTapAudio) { needTapAudio = false; Object.values(vIn).forEach(c => c.audio && c.audio.play().catch(() => {})); } });
  function applyVoiceVolume() { Object.values(vIn).forEach(c => { if (c.audio) { c.audio.volume = voiceVol; c.audio.muted = voiceMuted; } }); }

  // ---------- fise: 500 mov · 1.000 galben · 2.000 gri · 5.000 roz · 10.000 maro (ca fisele voastre reale) ----------
  const CHIP_VALS = [10000, 5000, 2000, 1000, 500];
  const CHIP_COL = {
    500: { base: "#7a1d6c", edge: "#4f0f45", holo: "#ff4fc1", holo2: "#ffb3e6" },
    1000: { base: "#e9c11b", edge: "#a88308", holo: "#ffd84a", holo2: "#fff3b0" },
    2000: { base: "#8e949c", edge: "#5d636b", holo: "#d9dee5", holo2: "#ffffff" },
    5000: { base: "#e0559a", edge: "#a02a68", holo: "#c13ab0", holo2: "#ffc2ef" },
    10000: { base: "#9a3b2c", edge: "#5e1f16", holo: "#a8322a", holo2: "#ffb8a3" },
  };
  function chipSvg(v, withLabel) {
    const c = CHIP_COL[v], id = "g" + v + (withLabel ? "L" : "");
    let rays = "";
    for (let i = 0; i < 24; i++) { const a1 = i * 15 * Math.PI / 180, a2 = (i * 15 + 7) * Math.PI / 180; rays += `<path d="M50 50L${(50 + 34 * Math.cos(a1)).toFixed(1)} ${(50 + 34 * Math.sin(a1)).toFixed(1)}L${(50 + 34 * Math.cos(a2)).toFixed(1)} ${(50 + 34 * Math.sin(a2)).toFixed(1)}Z" fill="${i % 3 ? c.holo : c.holo2}" opacity="${i % 2 ? .12 : .25}"/>`; }
    let ins = ""; for (let i = 0; i < 8; i++) ins += `<rect x="44" y="2" width="12" height="11" rx="1.5" fill="#f4f1ea" transform="rotate(${i * 45 + 22.5} 50 50)"/>`;
    const label = withLabel ? `<text x="50" y="51" text-anchor="middle" dominant-baseline="central" font-family="Arial,sans-serif" font-weight="800" font-size="${String(v).length >= 4 ? 13 : 15}" fill="#fff" stroke="#000" stroke-width=".7" paint-order="stroke">${v}</text>` : `<text x="50" y="40" text-anchor="middle" dominant-baseline="central" font-size="16" fill="${c.holo2}">♠</text><text x="50" y="62" text-anchor="middle" dominant-baseline="central" font-size="16" fill="#e8323c">♥</text>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><radialGradient id="${id}b" cx="40%" cy="35%" r="70%"><stop offset="0" stop-color="${c.base}"/><stop offset="1" stop-color="${c.edge}"/></radialGradient><radialGradient id="${id}h" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="${c.holo2}" stop-opacity=".9"/><stop offset=".4" stop-color="${c.holo}" stop-opacity=".75"/><stop offset="1" stop-color="#0d0d10"/></radialGradient><linearGradient id="${id}s" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".35"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".25"/></linearGradient></defs><circle cx="50" cy="50" r="48" fill="url(#${id}b)"/>${ins}<circle cx="50" cy="50" r="37.5" fill="#f4f1ea"/><circle cx="50" cy="50" r="35" fill="#0d0d10"/><circle cx="50" cy="50" r="34" fill="url(#${id}h)"/>${rays}<circle cx="50" cy="50" r="22" fill="#0d0d10" opacity=".35"/>${label}<circle cx="50" cy="50" r="48" fill="url(#${id}s)"/><circle cx="50" cy="50" r="47.6" fill="none" stroke="#000" stroke-opacity=".35" stroke-width=".8"/></svg>`;
  }
  (() => {
    let css = "";
    CHIP_VALS.forEach(v => { css += `.pc.d${v}{background-image:url("data:image/svg+xml,${encodeURIComponent(chipSvg(v))}");--edge:${CHIP_COL[v].edge}}`; });
    const st = document.createElement("style"); st.textContent = css; document.head.appendChild(st);
  })();
  window.PokerChipSvg = chipSvg;
  function chipsFor(amount) {
    let left = Math.max(0, Math.round(amount || 0)); const out = {};
    CHIP_VALS.forEach(v => { const n = Math.floor(left / v); if (n) { out[v] = n; left -= n * v; } });
    if (left > 0 || !Object.keys(out).length) out[500] = (out[500] || 0) + 1;
    return out;
  }
  // teancuri: fiecare valoare în teancul ei; sumele mari = mai multe teancuri (înălțime limitată)
  function chipStack(amount, per, maxCols) {
    per = per || 8; maxCols = maxCols || 3;
    const cnt = chipsFor(amount), cols = [];
    CHIP_VALS.forEach(v => { let n = cnt[v] || 0; while (n > 0 && cols.length < maxCols) { const k = Math.min(per, n); cols.push({ v, k }); n -= k; } });
    return `<span class="cstk">${cols.map(c => `<span class="ccol" style="--n:${c.k}">${Array.from({ length: c.k }, (_, i) => `<i class="pc d${c.v}" style="--i:${i}"></i>`).join("")}</span>`).join("")}</span>`;
  }
  function potStacks(amount) { return `<span class="potstacks">${chipStack(amount, 10, 5)}</span>`; }
  let seatPos = {}; // id -> {x,y,bx,by} (procente din masă), pentru animații
  function flyChips(from, to, n, delay) {
    const ta = document.getElementById("tablearea"); if (!ta) return;
    for (let i = 0; i < n; i++) {
      const el = document.createElement("i");
      el.className = "pc fly d" + CHIP_VALS[i % 4];
      el.style.left = from.x + "%"; el.style.top = from.y + "%";
      ta.appendChild(el);
      const d = (delay || 0) + i * 40;
      setTimeout(() => { el.style.left = to.x + "%"; el.style.top = to.y + "%"; el.style.opacity = "0.2"; }, 30 + d);
      setTimeout(() => el.remove(), 700 + d);
    }
  }
  const POT_POS = { x: 50, y: 58 };
  function animateChips(prev, cur) {
    if (!prev || !cur || !cur.hand || !prev.hand || cur.hand.id !== prev.hand.id) return;
    const ph = prev.hand, h = cur.hand;
    // runda de pariuri s-a încheiat: fisele din fața jucătorilor merg în pot
    const streetEnded = (h.board.length > ph.board.length) || (h.done && !ph.done);
    if (streetEnded) prev.players.forEach(p => { if (p.bet > 0 && seatPos[p.id]) flyChips({ x: seatPos[p.id].bx, y: seatPos[p.id].by }, POT_POS, 3); });
    // mâna s-a terminat: potul merge la câștigător
    if (h.done && !ph.done) cur.players.forEach(p => { if (p.winner && seatPos[p.id]) flyChips(POT_POS, { x: seatPos[p.id].x, y: seatPos[p.id].y }, 8, 450); });
  }

  // ---------- conexiune ----------
  function connect() {
    if (es) es.close();
    es = new EventSource(`/api/stream?code=${encodeURIComponent(code)}&token=${encodeURIComponent(token)}&dev=${encodeURIComponent(DEV)}`);
    es.addEventListener("official", ev => { try { window.Official && window.Official.update(JSON.parse(ev.data)); } catch (_) {} });
    es.addEventListener("closed", ev => { let msg = ""; try { msg = JSON.parse(ev.data).msg; } catch (_) {} if (es) es.close(); es = null; toast(msg || "Masa s-a închis."); setTimeout(goHome, 1500); });
    es.addEventListener("blocked", ev => { let msg = ""; try { msg = JSON.parse(ev.data).msg; } catch (_) {} blockedOut(msg); });
    es.addEventListener("admin", () => { if (S && S.admin && window.PokerAdmin) window.PokerAdmin.refresh(); });
    es.addEventListener("fscore", ev => { try { window.PokerAdmin && window.PokerAdmin.fscoreUpdate(JSON.parse(ev.data)); } catch (_) {} });
    es.addEventListener("mini", ev => { try { window.Mini && window.Mini.update(JSON.parse(ev.data)); } catch (_) {} });
    es.addEventListener("timer", ev => { try { window.PokerTimer.update(JSON.parse(ev.data)); } catch (_) {} });
    es.addEventListener("mute", () => { if (voiceOn) micOff(); toast("🔇 Gazda ți-a oprit microfonul."); });
    es.addEventListener("rtc", ev => { try { const m = JSON.parse(ev.data); onRtc(m.from, m.data); } catch (_) {} });
    es.onmessage = ev => {
      try {
        const next = JSON.parse(ev.data); next._at = Date.now();
        prevS = S; S = next; maybeSendAvatar(); hostMemory(); checkVersion();
        if (!pushSent) { pushSent = true; subscribePush(false).then(ok => { if (!ok) pushSent = false; }); sendVisibility(); }
        try { playDiff(prevS, S); } catch (_) {}
        try { if (screen === "table") animateChips(prevS, S); } catch (_) {}
        if (voiceOn) connectListeners();
        render();
      } catch (_) {}
    };
    es.onerror = async () => {
      if (es.readyState === EventSource.CLOSED) {
        try {
          const r = await post("join", { code, token });
          if (r && r.token) { token = r.token; return connect(); }
        } catch (err) { return joinFailed(err); }
      }
    };
  }
  // linkul nu mai merge (blocat / șters) sau telefonul așteaptă aprobarea gazdei
  function joinFailed(err) {
    const d = (err && err.data) || {};
    if (d.needApproval) return waitApproval();
    if (d.blocked) return blockedOut(err.message);
    if (d.notInvited) { toast(err.message); return setTimeout(goHome, 1500); }
    return lost();
  }
  function blockedOut(msg) {
    if (voiceOn) micOff();
    if (es) { es.close(); es = null; }
    if (drawer) closeDrawer(true);
    S = null; screen = "home";
    $app.onclick = null;
    $app.innerHTML = `<div class="wrap"><div class="hero"><div class="suits">♠<span class="r">♥</span><span class="r">♦</span>♣</div><h1>POKER KY</h1></div>
      <section class="panel"><h2>🔒 Fără acces</h2><p>${esc(msg || "Accesul tău a fost oprit de gazdă.")}</p><p class="hint">Dacă e o greșeală, scrie-i organizatorului. Când îți redă accesul, deschide din nou linkul tău.</p></section></div>`;
  }
  let approvalTimer = null;
  function waitApproval(retry) {
    if (es) { es.close(); es = null; }
    screen = "wait";
    $app.onclick = null;
    $app.innerHTML = `<div class="wrap"><div class="hero"><div class="suits">♠<span class="r">♥</span><span class="r">♦</span>♣</div><h1>Poker Friends</h1></div>
      <section class="panel"><h2>⏳ Așteaptă aprobarea</h2><p>Am trimis gazdei cererea ta. Imediat ce o acceptă, intri automat la masă.</p><p class="hint">Lasă pagina deschisă. Linkul tău merge doar pe telefonul aprobat de gazdă.</p></section></div>`;
    clearTimeout(approvalTimer);
    approvalTimer = setTimeout(async () => {
      try { if (retry) await retry(); else { const r = await post("join", { code, token }); enter(r.code, r.token); } }
      catch (err) { const d = (err && err.data) || {}; if (d.needApproval) waitApproval(retry); else if (d.blocked) blockedOut(err.message); else waitApproval(retry); }
    }, 5000);
  }
  function lost(msg) {
    if (voiceOn) micOff();
    if (es) es.close();
    if (code) store.del("poker:" + code);
    if (drawer) closeDrawer(true);
    S = null; code = null; token = null;
    history.replaceState(null, "", "/");
    if (store.get(IDK)) { renderHub(); if (msg) toast(msg); return; }
    renderHome(msg);
  }
  function enter(c, t) {
    code = c; token = t; avatarSent = false; pushSent = false;
    store.set("poker:" + c, t);
    if (!location.pathname.startsWith("/masa/" + c)) history.replaceState(null, "", "/masa/" + c);
    screen = null;
    $app.innerHTML = `<div class="boot">♠ ♥ ♦ ♣</div>`;
    connect();
  }

  // ======================= 🏠 HOME: ecranul principal POKER KY =======================
  let HS = null, hubEs = null, hubSeenInv = new Set(), hubVer = null;
  const TARGET = { POKER8: "tournament", SIMPLE: "simple", FRIENDS: "friends" };
  function renderHub() {
    screen = "hub"; S = null;
    code = store.get("poker:idCode") || "POKER8"; token = store.get(IDK);
    $app.onclick = hubClick; $app.oninput = null; $app.onchange = null; $app.onsubmit = null;
    $app.innerHTML = `<div class="wrap hub">
      <div class="hero"><div class="suits">♠<span class="r">♥</span><span class="r">♦</span>♣</div><h1>POKER KY</h1><p id="hubHello">&nbsp;</p></div>
      <div id="hubAlerts" class="navarea"></div><div id="hubLive"></div><div id="hubInv" class="navarea"></div>
      <div class="hubgrid" id="hubGrid"><div class="boot" style="height:auto">♠ ♥ ♦ ♣</div></div></div>`;
    connectHub();
  }
  function connectHub() {
    if (hubEs) hubEs.close();
    hubEs = new EventSource(`/api/hubstream?token=${encodeURIComponent(token)}&dev=${encodeURIComponent(DEV)}`);
    hubEs.onmessage = ev => {
      try { HS = JSON.parse(ev.data); } catch (_) { return; }
      if (!hubVer) hubVer = HS.appVersion; else if (HS.appVersion !== hubVer) showUpdateBar();
      if (!pushSent) { pushSent = true; subscribePush(false).then(ok => { if (!ok) pushSent = false; }); }
      if (screen === "hub") drawHub();
      if (HS.admin && window.PokerAdmin && HS.adminReqs !== drawHub._reqs) { drawHub._reqs = HS.adminReqs; window.PokerAdmin.refresh(); }
      hubInviteModal();
    };
    hubEs.addEventListener("mini", ev => { try { window.Mini && window.Mini.update(JSON.parse(ev.data)); } catch (_) {} });
    hubEs.addEventListener("timer", ev => { try { window.PokerTimer.update(JSON.parse(ev.data)); } catch (_) {} });
    hubEs.addEventListener("official", ev => { try { window.Official && window.Official.update(JSON.parse(ev.data)); } catch (_) {} });
    hubEs.addEventListener("blocked", ev => { let msg = ""; try { msg = JSON.parse(ev.data).msg; } catch (_) {} hubEs.close(); blockedOut(msg); });
    hubEs.onerror = async () => {
      if (hubEs.readyState !== EventSource.CLOSED) return;
      try { await post("hubState"); setTimeout(connectHub, 2000); }
      catch (err) { const d = (err && err.data) || {}; if (d.needApproval) return waitApproval(() => post("hubState").then(renderHub)); if (d.blocked) return blockedOut(err.message); setTimeout(connectHub, 4000); }
    };
  }
  function showUpdateBar() {
    if (updateShown) return; updateShown = true;
    const b = document.createElement("div"); b.className = "updbar";
    b.innerHTML = `<span>✨ Există o versiune nouă a aplicației.</span><button class="btn small primary">🔄 Actualizează</button>`;
    b.querySelector("button").onclick = hardReload; document.body.appendChild(b);
  }
  function hubBtn(act, icon, title, sub, cls, extra) {
    return `<button class="hubbtn ${cls || ""}" data-act="${act}" ${extra || ""}><span class="hi">${icon}</span><span class="ht">${title}${sub ? `<small>${sub}</small>` : ""}</span><span class="ha">›</span></button>`;
  }
  function drawHub() {
    if (!HS) return;
    const run = HS.running;
    patch("hubHello", `Salut, <b>${esc(HS.name)}</b>!`);
    patch("hubAlerts", HS.admin && window.PokerAdmin ? window.PokerAdmin.alertsHtml(ctx()) : "");
    patch("hubLive", run && run.canEnter ? `<button class="livebar" data-act="hubGo" data-t="${TARGET[run.code]}"><span class="dotlive"></span><span>Se joacă acum la <b>${esc(run.label)}</b></span><b class="go">Intră ›</b></button>` : "");
    patch("hubInv", HS.invites.map(iv => `<div class="invcard"><div>🃏 <b>${esc(iv.by)}</b>: hai la joc la <b>${esc(iv.label)}</b>!</div><div class="share"><button class="btn primary" data-act="hubAnswer" data-code="${iv.code}" data-ok="1" style="flex:1">✅ Particip</button><button class="btn" data-act="hubAnswer" data-code="${iv.code}" data-ok="0" style="flex:1">❌ Nu pot</button></div></div>`).join(""));
    const live = c => run && run.code === c ? "● se joacă acum" : "";
    const ac = HS.access || {};
    let g = "";
    if (HS.admin) g += hubBtn("adminMenu", "👑", "Meniu gazdă", HS.adminReqs ? `${HS.adminReqs} ${HS.adminReqs === 1 ? "cerere așteaptă" : "cereri așteaptă"}` : "jucători, acces, linkuri, copie", "gold");
    if (ac.live) g += hubBtn("official", "🏆", "POKER LIVE", "clasamentul turneului live", "t-live");
    if (ac.mini) g += hubBtn("mini", "🎲", "MINI TURNEU LIVE", "jocuri, clasament și conturi", "t-mini");
    if (ac.timer) g += hubBtn("timer", "⏱", "TIMER", "ceasul pentru jocul live", "t-timer");
    if (ac.tournament) g += hubBtn("hubGo", "🟢", "POKER TOURNAMENT", live("POKER8") || "turneul online, cu punctaj", "t-green", 'data-t="tournament"');
    if (ac.simple) g += hubBtn("hubGo", "🔵", "POKER SIMPLE GAME", live("SIMPLE") || "joc simplu, cu sau fără rebuy", "t-blue", 'data-t="simple"');
    if (ac.friends) g += hubBtn("hubGo", "🔴", "POKER FRIENDS", live("FRIENDS") || "masa cu prietenii", "t-red", 'data-t="friends"');
    g += hubBtn("hubGo", "🎯", "Poker Training", "joci singur cu boții", "", 'data-t="training"');
    g += hubBtn("mySettings", "⚙️", "Setările mele", "poza, sunet, notificări, aplicația");
    patch("hubGrid", g);
  }
  // invitație nouă: fereastră mare, cu sunet și vibrație
  function hubInviteModal() {
    if (!HS || screen !== "hub") return;
    const fresh = HS.invites.filter(iv => !hubSeenInv.has(iv.code + (iv.at || "")));
    HS.invites.forEach(iv => hubSeenInv.add(iv.code + (iv.at || "")));
    if (!fresh.length) return;
    const iv = fresh[0];
    try { audio(); SND.win(); } catch (_) {}
    vib([300, 120, 300]);
    const md = document.createElement("div"); md.className = "modal";
    md.innerHTML = `<div class="modal-box"><div style="font-size:52px">🃏</div><h3>Hai la joc!</h3><p class="hint"><b>${esc(iv.by)}</b> te invită la <b>${esc(iv.label)}</b>.</p>
      <button class="btn primary wide" data-a="yes">✅ Particip</button><button class="btn wide" data-a="no">❌ Nu pot acum</button><button class="btn small" data-a="x">Mai târziu</button></div>`;
    md.onclick = async e => {
      const b = e.target.closest("[data-a]"); if (!b) return;
      md.remove();
      try {
        if (b.dataset.a === "yes" || b.dataset.a === "no") { await post("hubAnswer", { code: iv.code, ok: b.dataset.a === "yes" }); if (b.dataset.a === "yes") return hubGo(TARGET[iv.code]); toast("Am anunțat gazda că nu poți acum."); }
      } catch (err) { toast(err.message); }
    };
    document.body.appendChild(md);
  }
  async function hubGo(target) {
    try {
      const r = await post("hubGo", { target });
      if (r.notInvited) return toast(`Nu ai acces la ${r.label || "această masă"}. Cere-i gazdei acces.`);
      store.set("poker:" + r.code, r.token);
      location.href = "/masa/" + r.code;
    } catch (err) { toast(err.message); }
  }
  async function hubClick(e) {
    const b = e.target.closest("[data-act]"); if (!b || b.disabled) return;
    const a = b.dataset.act; audio();
    try {
      if (a === "hubGo") return await hubGo(b.dataset.t);
      if (a === "hubAnswer") { await post("hubAnswer", { code: b.dataset.code, ok: b.dataset.ok === "1" }); if (b.dataset.ok === "1") return hubGo(TARGET[b.dataset.code]); return toast("Am anunțat gazda că nu poți acum."); }
      if (a === "official") return openOfficial();
      if (a === "mini") return openMini();
      if (a === "timer") return window.PokerTimer.open();
      if (a === "mySettings") return openMySettings();
      if (a === "home") return goHome();
      if (await adminActions(a, b)) return;
    } catch (err) { toast(err.message); }
  }
  // Poker Friends fără invitație: o masă goală
  function renderFriendsEmpty() {
    screen = "fempty";
    $app.onclick = hubClick;
    $app.innerHTML = `<div class="wrap">${homeBar()}
      <div class="hero"><h1>🃏 Poker Friends</h1></div>
      <div class="emptytable"><div class="felt"><div class="rail"></div><div class="wood"></div><div class="cloth"></div></div><div class="emsg">🔒<br>Masa e închisă pentru tine</div></div>
      <section class="panel"><p>La Poker Friends se intră doar cu <b>invitația gazdei</b>. Când te invită, intri automat aici.</p><p class="hint">Lasă pagina deschisă sau revino când primești notificarea.</p></section></div>`;
    if (!hubEs) connectHub();
  }
  // ⚙️ Setările mele: poza, sunet, notificări, aplicația
  let mySet = null;
  function openMySettings() {
    if (!mySet) {
      mySet = document.createElement("div"); mySet.className = "ofc myset";
      mySet.innerHTML = `<div class="ofc-head"><div class="ofc-title">⚙️ Setările mele<div class="ofc-status">valabile pe acest telefon și la toate mesele</div></div><button class="iconbtn ofc-home" data-mhome aria-label="Home">🏠</button><button class="iconbtn ofc-x" data-mclose aria-label="Închide">✕</button></div><div class="ofc-body" id="msBody"></div>`;
      mySet.onclick = async e => {
        if (e.target.closest("[data-mclose]")) return closeMySettings();
        if (e.target.closest("[data-mhome]")) { closeMySettings(); return goHome(); }
        const b = e.target.closest("[data-act]"); if (!b) return;
        const a = b.dataset.act;
        try {
          if (a === "avatar") return pickAvatar();
          if (a === "avatarDel") return removeAvatar();
          if (a === "mute") { muted = !muted; store.set("poker:mute", muted ? "1" : "0"); audio(); if (!muted) SND.chips(); return drawMySettings(); }
          if (a === "vmute") { voiceMuted = !voiceMuted; store.set("poker:vmute", voiceMuted ? "1" : "0"); applyVoiceVolume(); return drawMySettings(); }
          if (a === "testSound") { audio(); SND.bet(true); setTimeout(() => SND.check(), 700); setTimeout(() => SND.raise(), 1300); setTimeout(() => SND.fold(), 2200); return setTimeout(() => SND.collect(), 2800); }
          if (a === "enablePush") { await subscribePush(true); return drawMySettings(); }
          if (a === "install") return doInstall();
          if (a === "installHelp") return showInstallHelp();
          if (a === "reload") return hardReload();
        } catch (err) { toast(err.message); }
      };
      mySet.oninput = e => {
        if (e.target.id === "msVol") { volume = Number(e.target.value) / 100; store.set("poker:vol", String(volume)); audio(); mySet.querySelector("#msVolL").textContent = Math.round(volume * 100) + "%"; }
        if (e.target.id === "msVVol") { voiceVol = Number(e.target.value) / 100; store.set("poker:vvol", String(voiceVol)); applyVoiceVolume(); mySet.querySelector("#msVVolL").textContent = Math.round(voiceVol * 100) + "%"; }
      };
      mySet.onchange = e => { if (e.target.id === "msVol") SND.chips(); };
      document.body.appendChild(mySet);
      window._afterAvatar = drawMySettings;
    }
    drawMySettings();
  }
  function closeMySettings() { if (mySet) { mySet.remove(); mySet = null; window._afterAvatar = null; } }
  function drawMySettings() {
    if (!mySet) return;
    const pic = store.get("poker:avatar"), nm = HS ? HS.name : (S && S.players.find(p => p.me) || {}).name || "";
    mySet.querySelector("#msBody").innerHTML = `
      <section class="panel"><h2>📷 Poza ta</h2><div class="share">${pic ? `<span class="av lg"><img src="${pic}" alt=""></span>` : `<span class="av lg" style="background:hsl(${hue(nm)} 45% 32%)">${esc(initials(nm))}</span>`}<button class="btn" data-act="avatar">Alege o poză</button>${pic ? `<button class="btn small" data-act="avatarDel">Șterge poza</button>` : ""}</div><p class="hint">Apare lângă numele tău la toate mesele.</p></section>
      <section class="panel"><h2>🔊 Sunet</h2>
        <label class="f">Volumul jocului <span id="msVolL">${Math.round(volume * 100)}%</span><input type="range" id="msVol" min="0" max="100" value="${Math.round(volume * 100)}"></label>
        <div class="share"><button class="btn" data-act="mute">${muted ? "🔇 Sunetul e oprit · Pornește" : "🔊 Sunetul e pornit · Oprește"}</button><button class="btn" data-act="testSound">▶ Ascultă sunetele</button></div>
        <label class="f">Volumul vocilor (microfon) <span id="msVVolL">${Math.round(voiceVol * 100)}%</span><input type="range" id="msVVol" min="0" max="100" value="${Math.round(voiceVol * 100)}"></label>
        <div class="share"><button class="btn" data-act="vmute">${voiceMuted ? "🔇 Vocile sunt oprite · Pornește" : "🗣 Vocile se aud · Oprește"}</button></div></section>
      <section class="panel"><h2>🔔 Notificări</h2>${notifHtml()}</section>
      <section class="panel"><h2>📲 Aplicația pe telefon</h2>${appHtml()}</section>`;
  }

  // ---------- pagina de start (fără link personal) ----------
  function renderHome(error) {
    screen = "home";
    $app.onclick = null; $app.oninput = null; $app.onchange = null;
    $app.innerHTML = `<div class="wrap">
      <div class="hero"><div class="suits">♠<span class="r">♥</span><span class="r">♦</span>♣</div><h1>POKER KY</h1><p>Texas Hold'em pe fise, la masa voastră privată.</p></div>
      ${error ? `<p class="err">${esc(error)}</p>` : ""}
      <section class="panel"><h2>🔗 Intră cu linkul tău</h2><p class="hint">În aplicație intri cu linkul personal primit de la organizator pe WhatsApp. Deschide-l o dată și apoi aplicația te ține minte.</p></section>
      <section class="panel"><h2>🔑 Nu mai găsești linkul?</h2><p class="hint">Dacă ești în grupul POKER KY și ai pierdut linkul (sau ai șters datele browserului), cere acces gazdei. Când acceptă, intri imediat.</p>
        <button class="btn primary" id="homeAccess">🔑 Cere acces gazdei</button></section>
      <div class="share" style="justify-content:center"><button class="btn small" id="homeReload">🔄 Actualizează</button></div></div>`;
    document.getElementById("homeReload").onclick = hardReload;
    document.getElementById("homeAccess").onclick = () => window.PokerAdmin.askAccess({ toast });
  }


  // ---------- dispecer ----------
  function render() {
    if (!S) return;
    if (!S.players.some(p => p.me)) return lost("Nu mai ești la masa aceasta. Poți intra din nou cu linkul mesei.");
    const want = S.started && !S.finished ? "table" : "lobby";
    if (screen !== want) { screen = want; want === "table" ? buildTable() : buildLobby(); }
    want === "table" ? updateTable() : updateLobby();
    if (drawer) updateDrawer();
    checkInvite();
  }

  // ---------- invitația la turneu ----------
  let invShownAt = 0, invModal = null;
  const invWhat = () => S.event && !S.event.done && S.event.type === "simplu" ? "joc" : "turneu";
  function invitePanelHtml() {
    if (!S || S.practice) return "";
    const inv = S.invite, me = S.players.find(p => p.me);
    if (!S.isHost) {
      if (!inv || !(inv.to || []).includes(me.id)) return "";
      const a = inv.answers[me.id];
      return `<section class="panel invpanel"><h2>🏆 Invitație</h2><p class="hint">${esc(inv.by)} te invită să joci. ${a === "da" ? "<b>Ai spus: ✅ Particip.</b>" : a === "nu" ? "<b>Ai spus: ❌ Nu pot.</b>" : "Răspunde acum:"}</p>
        <div class="share"><button class="btn ${a === "da" ? "" : "primary"}" data-act="inviteYes" style="flex:1" ${a === "da" ? "disabled" : ""}>✅ Particip</button><button class="btn" data-act="inviteNo" style="flex:1" ${a === "nu" ? "disabled" : ""}>❌ Nu pot</button></div></section>`;
    }
    if (!inv) return "";
    const others = S.players.filter(p => !p.bot && !p.me);
    const cnt = k => others.filter(p => (inv.answers[p.id] || "") === k).length;
    const wait = others.filter(p => (inv.to || []).includes(p.id) && !inv.answers[p.id]).length;
    return `<section class="panel invpanel"><h2>📨 Invitația</h2><p class="hint"><b>✅ ${cnt("da")} participă · ❌ ${cnt("nu")} nu pot · ⏳ ${wait} n-au răspuns</b></p>
      <div class="share"><button class="btn" data-act="sendInvite">🔔 Trimite din nou</button><button class="btn" data-act="copyInviteGroup">📋 Mesaj pentru grup</button><button class="btn small" data-act="cancelInvite" data-label="Anulează invitația">Anulează</button></div>
      <p class="hint">La „Începe jocul” primesc cărți tu, cei cu ✅ și cei care sunt deja la masă. Cine acceptă mai târziu intră direct, de la mâna următoare.</p></section>`;
  }

  function closeInviteModal() { if (invModal) { invModal.remove(); invModal = null; } }
  function checkInvite() {
    if (!S || !S.myInvite) return closeInviteModal();
    if (S.invite.at === invShownAt) return;
    invShownAt = S.invite.at;
    closeInviteModal();
    invModal = document.createElement("div"); invModal.className = "modal";
    invModal.innerHTML = `<div class="modal-box"><div style="font-size:52px">🏆</div><h3>Invitație la ${invWhat()}</h3>
      <p class="hint">${esc(S.invite.by)} te invită să intri acum în ${invWhat() === "turneu" ? "turneu" : "joc"}.</p>
      <button class="btn primary wide" data-act="inviteYes">✅ Particip</button><button class="btn wide" data-act="inviteNo">❌ Nu pot acum</button></div>`;
    invModal.onclick = async e => { const b = e.target.closest("[data-act]"); if (b) { try { await inviteAction(b.dataset.act, b); } catch (err) { toast(err.message); } } };
    document.body.appendChild(invModal);
    try { audio(); SND.win(); } catch (_) {}
    vib([300, 120, 300]);
  }
  async function inviteAction(a, b) {
    if (a === "sendInvite") { await post("invite"); toast("Invitația a fost trimisă."); return true; }
    if (a === "cancelInvite") { if (confirmed("cancelInvite", b, "Sigur? Apasă din nou")) await post("invite", { cancel: true }); return true; }
    if (a === "copyInviteGroup") {
      const t = `🏆 Începem ${invWhat() === "turneu" ? "turneul" : "jocul"}! Intrați în aplicație cu linkul vostru și apăsați „Particip”. ${location.origin}`;
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(() => toast("Mesaj copiat. Lipește-l pe grupul de WhatsApp."), () => toast(t)); else toast(t);
      return true;
    }
    if (a === "inviteYes" || a === "inviteNo") {
      await post("inviteReply", { ok: a === "inviteYes" });
      closeInviteModal();
      toast(a === "inviteYes" ? "Super! Ești în joc. ✅" : "Am anunțat gazda că nu poți acum.");
      return true;
    }
    return false;
  }

  // fereastră „Sigur? Da / Nu”
  function confirmBox(title, text, okLabel) {
    return new Promise(resolve => {
      const md = document.createElement("div"); md.className = "modal";
      md.innerHTML = `<div class="modal-box"><h3>${esc(title)}</h3><p>${text}</p><button class="btn red wide" data-y>${esc(okLabel || "Da")}</button><button class="btn wide" data-n>Nu, renunță</button></div>`;
      md.onclick = e => { if (e.target.closest("[data-y]")) { md.remove(); resolve(true); } else if (e.target.closest("[data-n]") || e.target === md) { md.remove(); resolve(false); } };
      document.body.appendChild(md);
    });
  }
  // ---------- confirmare în doi pași ----------
  function confirmed(key, btn, label) {
    const now = Date.now();
    if (confirmUntil[key] && now < confirmUntil[key]) { delete confirmUntil[key]; return true; }
    confirmUntil[key] = now + 4000;
    if (btn) { btn.textContent = label || "Sigur? Apasă din nou"; setTimeout(() => { if (drawer) { const b = drawer.querySelector(`[data-act="${key}"]`); if (b) b.textContent = b.dataset.label; } }, 4100); }
    return false;
  }

  // ---------- lobby ----------
  function buildLobby() {
    raiseOpen = false; emojiOpen = false;
    if (S.practice) {
      $app.innerHTML = `<div class="wrap">${homeBar()}
        <div class="hero"><h1>🎯 Poker Training</h1><p>Masa ta de antrenament: joci singur cu boții, oricând.</p></div>
        <section class="panel"><h2>La masă <span class="aside" id="pcount"></span></h2><div class="plist" id="plist"></div><div id="botArea"></div></section>
        <div id="results"></div>
        <div id="startArea"></div>
        <section class="panel"><h2>Reguli fixe</h2><p class="hint">${PRACTICE_INFO}</p></section>
        <div class="share"><button class="btn" data-act="home" style="flex:1">🏠 Home</button><button class="btn" data-act="drawer" style="flex:1">💬 Chat și sunet</button></div>
      </div>`;
      $app.onclick = lobbyClick; $app.oninput = null; $app.onchange = null; $app.onsubmit = null;
      return;
    }
    draft = JSON.parse(JSON.stringify(S.settings)); draftDirty = false;
    if (S.tableRoom) return buildTableLobby();
    const named = S.mainRoom || S.simpleRoom || S.friendsRoom;
    const sub = S.mainRoom ? "Turneul online: mai multe jocuri, cu punctaj" : S.simpleRoom ? "Joc simplu, cu reintrare (rebuy)" : S.friendsRoom ? "Cu prietenii, după regulile turneului · doar cu invitația gazdei" : "";
    $app.innerHTML = `<div class="wrap">${homeBar()}
      <div class="hero"><h1>${esc(roomTitle())}</h1>${sub ? `<p>${sub}</p>` : ""}</div>
      <div id="adminAlerts"></div>
      <div id="navArea" class="navarea"></div>
      ${named ? "" : `<section class="panel"><h2>Masa <span class="bigcode">${esc(S.code)}</span></h2>
        <div class="share"><div class="link" id="shareLink">${esc(location.origin + "/masa/" + S.code)}</div><button class="btn" data-act="copy">Copiază linkul</button></div></section>`}
      <section class="panel"><h2>${S.mainRoom ? "Turneul" : (S.simpleRoom || S.friendsRoom) ? "Jocul" : "Ce jucăm"}</h2><div id="eventArea"></div></section>
      <div id="invArea"></div>
      <div id="results"></div>
      <section class="panel"><h2>Jucători <span class="aside" id="pcount"></span></h2><div class="plist" id="plist"></div><div id="friendsTools"></div><div id="mySit"></div></section>
      <div id="botArea"></div>
      <section class="panel"><h2>Locurile la masă</h2><p class="hint">Atinge un loc liber ca să te muți acolo.</p><div class="seatmap" id="seatmap"></div><div id="shuffleArea"></div></section>
      <section class="panel"><h2>Setările mesei</h2><div id="settings"></div></section>
      <div id="startArea"></div>
      <div class="share"><button class="btn" data-act="${S.friendsRoom ? "fscore" : "score"}" style="flex:1">🏆 Punctaj</button><button class="btn" data-act="drawer" style="flex:1">💬 Chat și sunet</button></div>
      ${homeBar()}
    </div>`;
    $app.onclick = lobbyClick; $app.oninput = settingsInput; $app.onchange = settingsInput;
    $app.onsubmit = async e => {
      if (e.target.id !== "addForm") return;
      e.preventDefault();
      const inp = document.getElementById("addName"), n = inp.value.trim();
      if (!n) return;
      try { await post("addplayer", { name: n }); inp.value = ""; toast(`${n} a fost adăugat. Trimite-i linkul.`); } catch (err) { toast(err.message); }
    };
  }
  // ======== mesele grupului: 🎮 Joc · 👥 Jucători · 💰 Conturi · ⚙️ Setări ========
  let lobbyTab = "joc";
  const LTABS = [["joc", "🎮 Joc"], ["jucatori", "👥 Jucători"], ["conturi", "💰 Conturi"], ["setari", "⚙️ Setări"]];
  const roomSub = () => S.mainRoom ? "Turneul online: mai multe jocuri, cu punctaj" : S.simpleRoom ? "Joc simplu, cu sau fără rebuy" : "Masa cu prietenii: cu sau fără rebuy";
  function buildTableLobby() {
    $app.innerHTML = `<div class="wrap tlobby tc-${esc(S.settings.tableColor || "verde")}" id="tlobby">${homeBar()}
      <div class="hero"><h1>${esc(roomTitle())}</h1><p>${roomSub()}</p></div>
      <div id="adminAlerts"></div><div id="navArea" class="navarea"></div>
      <div class="ltabs" id="ltabs"></div>
      <div class="pane" data-pane="joc">
        <section class="panel"><h2>${S.mainRoom ? "Turneul" : "Jocul"}</h2><div id="eventArea"></div></section>
        <div id="invArea"></div><div id="startArea"></div><div id="moneyArea"></div><div id="results"></div>
        <section class="panel"><div id="mySit"></div></section>
        <div class="share"><button class="btn" data-act="${S.friendsRoom ? "fscore" : "score"}" style="flex:1">🏆 Punctaj</button><button class="btn" data-act="drawer" style="flex:1">💬 Chat și sunet</button></div></div>
      <div class="pane" data-pane="jucatori" hidden>
        <section class="panel"><h2>La masă <span class="aside" id="pcount"></span></h2><div id="plistTools"></div><div class="plist" id="plist"></div></section>
        <div id="peopleArea"></div><div id="botArea"></div>
        <section class="panel"><h2>Locurile la masă</h2><p class="hint">Atinge un loc liber ca să te muți acolo.</p><div class="seatmap" id="seatmap"></div><div id="shuffleArea"></div></section></div>
      <div class="pane" data-pane="conturi" hidden><div id="acctArea"><p class="hint">Se încarcă…</p></div></div>
      <div class="pane" data-pane="setari" hidden><div id="feeArea"></div><section class="panel"><h2>Setările mesei</h2><div id="settings"></div><div id="setSave"></div></section></div>
      ${homeBar()}</div>`;
    $app.onclick = lobbyClick; $app.oninput = settingsInput; $app.onchange = settingsInput; $app.onsubmit = e => e.preventDefault();
  }
  function updateTableLobby() {
    const lb = document.getElementById("tlobby"); if (lb) lb.className = `wrap tlobby tc-${S.settings.tableColor || "verde"}`;
    patch("ltabs", LTABS.map(([k, l]) => `<button class="${k === lobbyTab ? "on" : ""}" data-act="ltab" data-t="${k}">${l}</button>`).join(""));
    document.querySelectorAll("[data-pane]").forEach(el => el.hidden = el.dataset.pane !== lobbyTab);
    patch("navArea", navHtml());
    patch("adminAlerts", window.PokerAdmin.alertsHtml(ctx()));
    // 🎮 Joc
    patch("eventArea", eventHtml());
    patch("invArea", invitePanelHtml());
    patch("moneyArea", moneyHtml());
    patch("results", resultsHtml());
    const mine = S.players.find(p => p.me);
    patch("mySit", `<label class="switch"><input type="checkbox" data-act="sitToggle" ${mine.sitOut ? "checked" : ""}> Nu joc jocul următor (stau deoparte)</label>`);
    // 👥 Jucători
    patch("pcount", `${S.players.filter(p => !p.bot).length}${S.players.some(p => p.bot) ? " + boți" : ""}`);
    patch("plistTools", S.isHost ? `<div class="share"><button class="btn primary" data-act="sendInvite">📨 Invită toți („Hai la joc”)</button></div><p class="hint">📨 trimite o notificare pe telefon; cine apasă „Particip” intră la masă.</p>` : "");
    patch("plist", playersHtml(false));
    patch("peopleArea", peopleHtml());
    const bots = S.players.filter(p => p.bot).length, fee = S.money ? S.money.fee : 0;
    patch("botArea", S.isHost ? `<section class="panel"><h2>🤖 Boți</h2>${fee ? `<p class="hint">Boții se pot adăuga doar când Taxa Participare este 0 (acum: ${fee} lei). Boții nu intră niciodată la bani.</p>` : `<p class="hint">Completează masa cu boți care joacă singuri. Boții nu intră la bani.${bots ? ` La masă sunt ${bots} boți.` : ""}</p>
      <div class="share"><button class="btn" data-act="addbot">+ Adaugă un bot</button>${bots ? `<button class="btn" data-act="removebots">Scoate boții</button>` : ""}</div>`}</section>` : "");
    let sm = "";
    for (let i = 0; i < S.settings.maxPlayers; i++) {
      const p = S.players.find(x => x.seat === i);
      sm += `<button class="seatbtn ${p ? "taken" : ""} ${p && p.me ? "mine" : ""}" data-act="seat" data-seat="${i}" ${p ? "disabled" : ""}><span class="n">Locul ${i + 1}</span><span class="who">${p ? esc(p.name) : "liber"}</span></button>`;
    }
    patch("seatmap", sm);
    patch("shuffleArea", S.isHost ? `<button class="btn small" data-act="shuffle">Amestecă locurile la întâmplare</button>` : "");
    // 💰 Conturi
    if (lobbyTab === "conturi") loadLedger();
    // ⚙️ Setări
    patch("feeArea", feeHtml());
    if (!draftDirty) draft = JSON.parse(JSON.stringify(S.settings));
    patch("settings", S.isHost ? settingsForm(false) : settingsRead());
    updateStartArea();
  }
  // 💰 Taxa Participare și tabelul câștigurilor
  const lei = n => fmt(n) + " lei";
  function moneyHtml() {
    const m = S.money; if (!m) return "";
    if (!m.fee) return `<section class="panel"><h2>💰 Taxa Participare</h2><p class="hint">Fără taxă: se joacă fără bani.${S.isHost ? " Taxa o pui în ⚙️ Setări, înainte de joc." : ""}</p></section>`;
    return `<section class="panel"><h2>💰 Taxa: ${lei(m.fee)}</h2><p class="hint">Taxa Participare, de jucător, la fiecare joc.</p>${payoutTable(m)}</section>`;
  }
  function payoutTable(m) {
    const rows = (m.preview || []).filter(x => x.pot);
    return `<h3 class="sub">📊 Tabel câștiguri</h3><div class="tw"><table class="res"><thead><tr><th>Jucători</th><th>Pot</th><th>Locul 1</th><th>Locul 2</th></tr></thead><tbody>${rows.map(x => `<tr><td>${x.n}</td><td>${lei(x.pot)}</td><td class="pts">${lei(x.w1)}</td><td>${lei(x.w2)}</td></tr>`).join("")}</tbody></table></div>
      <p class="hint">Sub 5 jucători nu se pune taxă. Fiecare rebuy mai pune o taxă în pot; atunci câștigurile cresc în aceleași proporții (rotunjite la leu). Boții nu intră la bani.</p>`;
  }
  function liveMoneyHtml() {
    const m = S.money; if (!m || !m.game) return "";
    const g = m.game;
    if (!g.po) return `<p class="hint">💰 Jocul acesta: ${esc(g.why || "fără bani")}.</p>`;
    return `<div class="livemoney"><div><span>Locul 1</span><b>${lei(g.po.w1)}</b></div><div><span>Locul 2</span><b>${lei(g.po.w2)}</b></div><div><span>Pot</span><b>${lei(g.po.pot)}</b><small>${g.n} jucători${g.rebuys ? ` + ${g.rebuys} rebuy` : ""}</small></div></div>`;
  }
  function feeHtml() {
    const m = S.money; if (!m) return "";
    if (!S.isHost) return `<section class="panel"><h2>💰 Taxa Participare</h2><p>${m.fee ? `<b>${lei(m.fee)}</b> de jucător, la fiecare joc.` : "Fără taxă (0 lei)."}</p></section>`;
    return `<section class="panel"><h2>💰 Taxa Participare</h2><div class="share"><input class="t num" id="feeIn" type="number" inputmode="numeric" min="0" step="5" value="${m.fee}" style="width:120px"><span>lei de jucător, la fiecare joc</span><button class="btn primary" data-act="saveFee">Salvează taxa</button></div>
      <p class="hint">0 = fără bani (doar atunci poți adăuga boți). Taxa nu se poate schimba în timpul jocului. Sub 5 jucători reali nu se pune taxă.</p></section>`;
  }
  // 👥 cine are acces la masă, cine e blocat aici, cine nu are acces (doar gazda)
  function peopleHtml() {
    if (!S.isHost || !S.people) return "";
    const blk = S.people.filter(x => x.tblock), no = S.people.filter(x => !x.access && !x.tblock);
    let h = "";
    if (blk.length) h += `<section class="panel"><h2>🔒 Blocați la această masă</h2><div class="plist">${blk.map(x => `<div class="pl"><span class="dot ${isOn(x.name) ? "on" : ""}"></span><span class="nm">${esc(x.name)}</span><button class="btn small primary" data-act="tUnblock" data-name="${esc(x.name)}">🔓 Deblochează</button></div>`).join("")}</div><p class="hint">După deblocare intră cu același link.</p></section>`;
    if (no.length) h += `<details class="panel admsec"><summary><span>➕ Fără acces la masa asta</span><span class="aside">${no.length}</span></summary><div class="plist">${no.map(x => `<div class="pl"><span class="dot ${isOn(x.name) ? "on" : ""}"></span><span class="nm">${esc(x.name)}</span>${x.guest ? '<span class="tag muted">invitat</span>' : ""}<button class="btn small" data-act="tGive" data-name="${esc(x.name)}">✅ Dă acces</button></div>`).join("")}</div></details>`;
    return h;
  }
  // 💰 Conturi: Contul meu, ceilalți jucători, istoric
  let ledgerCache = null, ledgerBusy = false, acctSel = null;
  async function loadLedger(force) {
    if (!S || !S.money || ledgerBusy) return;
    if (!force && ledgerCache && ledgerCache.code === S.code && ledgerCache.v === S.money.ledgerV) { patch("acctArea", acctHtml()); return; }
    ledgerBusy = true;
    try {
      const r = await fetch(`/api/ledger?code=${encodeURIComponent(S.code)}&token=${encodeURIComponent(token)}&dev=${encodeURIComponent(DEV)}`, { cache: "no-store" });
      const j = await r.json(); if (r.ok) { ledgerCache = j; ledgerCache.v = S.money.ledgerV; }
    } catch (_) {}
    ledgerBusy = false;
    patch("acctArea", acctHtml());
  }
  function acctStats(games) {
    const st = {};
    const one = n => st[n] = st[n] || { name: n, bal: 0, games: 0, w1: 0, w2: 0, list: [] };
    games.forEach(g => {
      Object.entries(g.paid || {}).forEach(([n, amt]) => { const x = one(n); x.games++; x.bal -= amt; x.list.push({ g, d: -amt }); });
      [["w1", g.w1], ["w2", g.w2]].forEach(([k, w]) => { if (!w) return; const x = one(w.name); x.bal += w.amt; x[k]++; const it = x.list.find(i => i.g === g); if (it) it.d += w.amt; else x.list.push({ g, d: w.amt }); });
    });
    return st;
  }
  const signed = n => `<b class="${n > 0 ? "pos" : n < 0 ? "neg" : ""}">${n > 0 ? "+" : ""}${lei(n)}</b>`;
  const fdate = t => { const d = new Date(t); return d.toLocaleDateString("ro-RO") + " " + d.toLocaleTimeString("ro-RO", { hour: "2-digit", minute: "2-digit" }); };
  function acctHtml() {
    const L = ledgerCache; if (!L || L.code !== S.code) return `<p class="hint">Se încarcă…</p>`;
    const st = acctStats(L.games), meName = (S.players.find(p => p.me) || {}).name, mine = st[meName] || { bal: 0, games: 0, w1: 0, w2: 0, list: [] };
    let h = `<section class="panel me-acct ${mine.bal > 0 ? "plus" : mine.bal < 0 ? "minus" : ""}"><h2>👤 Contul meu<span class="aside">din ${fdate(L.since)}</span></h2>
      <div class="bigbal">${signed(mine.bal)}</div><p class="hint">${mine.games} ${mine.games === 1 ? "joc jucat" : "jocuri jucate"} cu taxă · locul 1 de ${mine.w1} ori · locul 2 de ${mine.w2} ori</p>
      <p class="hint">Taxa acum: ${L.fee ? lei(L.fee) + " / joc" : "fără taxă"}.</p></section>`;
    const list = Object.values(st).sort((a, b) => b.bal - a.bal);
    h += `<section class="panel"><h2>👥 Toți jucătorii</h2>${list.length ? `<div class="plist">${list.map(x => `<button class="acctrow ${x.name === acctSel ? "on" : ""}" data-act="acctSel" data-name="${esc(x.name)}"><span class="nm">${esc(x.name)}${x.name === meName ? " (tu)" : ""}</span><span class="muted">${x.games} ${x.games === 1 ? "joc" : "jocuri"} · 🥇${x.w1} · 🥈${x.w2}</span>${signed(x.bal)}</button>${x.name === acctSel ? acctDetail(x) : ""}`).join("")}</div><p class="hint">Atinge un nume ca să vezi fiecare joc.</p>` : `<p class="hint">Încă nu s-a jucat niciun joc cu taxă de la ultimul reset.</p>`}</section>`;
    if (L.canEdit) h += `<section class="panel"><h2>🔄 Reset conturi</h2><button class="btn red" data-act="ledgerReset">🔄 Reset conturi ${esc(roomTitle().replace(/^\S+\s/, ""))}</button><p class="hint">Toate balanțele de la această masă pornesc de la zero. Perioada de acum se păstrează la „Istoric”.</p></section>`;
    if (L.history && L.history.length) h += `<section class="panel"><h2>📜 Istoric</h2>${L.history.slice().reverse().map(p => { const s2 = Object.values(acctStats(p.games || [])).sort((a, b) => b.bal - a.bal); return `<details class="evbox"><summary><b>${fdate(p.from)} – ${fdate(p.to)}</b> <span class="muted">· ${(p.games || []).length} jocuri</span></summary><div class="tw"><table class="res"><tbody>${s2.map(x => `<tr><td class="nm">${esc(x.name)}</td><td>${x.games} jocuri</td><td>${signed(x.bal)}</td></tr>`).join("")}</tbody></table></div></details>`; }).join("")}</section>`;
    return h;
  }
  function acctDetail(x) {
    return `<div class="acctdet">${x.list.slice().reverse().map(i => `<div class="ad"><span>${fdate(i.g.at)} · ${esc(i.g.label || "Joc")}<small>${i.g.n} jucători · pot ${lei(i.g.pot)}${i.g.w1 && i.g.w1.name === x.name ? " · 🥇 locul 1" : i.g.w2 && i.g.w2.name === x.name ? " · 🥈 locul 2" : ""}</small></span>${signed(i.d)}</div>`).join("")}</div>`;
  }
  async function tableLobbyAction(a, b) {
    if (a === "ltab") { lobbyTab = b.dataset.t; updateTableLobby(); window.scrollTo(0, 0); return true; }
    if (a === "saveFee") { const v = Number((document.getElementById("feeIn") || {}).value); await post("fee", { fee: v }); toast(v ? `Taxa Participare: ${v} lei / joc.` : "Fără taxă."); return true; }
    if (a === "acctSel") { acctSel = acctSel === b.dataset.name ? null : b.dataset.name; patch("acctArea", acctHtml()); return true; }
    if (a === "ledgerReset") { if (await confirmBox("🔄 Reset conturi", `Toate balanțele de la ${esc(roomTitle())} pornesc de la zero. Perioada de acum se păstrează în Istoric.`, "🔄 Da, resetează")) { await post("ledgerReset"); toast("Conturile au fost resetate."); loadLedger(true); } return true; }
    if (a === "tBlock") { if (await confirmBox("🔒 Blochează la această masă", `<b>${esc(b.dataset.name)}</b> nu mai poate intra la ${esc(roomTitle())}. La celelalte mese și în POKER LIVE rămâne cum e.`, "🔒 Da, blochează")) { await post("adm_pTBlock", { name: b.dataset.name, code: S.code, on: true }); toast(`${b.dataset.name} a fost blocat la această masă.`); } return true; }
    if (a === "tUnblock") { await post("adm_pTBlock", { name: b.dataset.name, code: S.code, on: false }); toast(`${b.dataset.name} poate intra din nou, cu același link.`); return true; }
    if (a === "tGive") { await post("adm_pAccess", { name: b.dataset.name, key: TARGET[S.code], on: true }); toast(`${b.dataset.name} are acum acces la această masă.`); return true; }
    if (a === "evRebuy") { store.set("poker:rebuy:" + S.code, b.dataset.v); rerenderChooser(); return true; }
    if (a === "blindStep") { await post("blindStep", { step: Number(b.dataset.v) }); toast(b.dataset.v === "1000" ? "Blinduri 1.000/2.000 · 100.000 fise" : "Blinduri 500/1.000 · 50.000 fise"); return true; }
    return false;
  }
  const rebuyChoice = () => (store.get("poker:rebuy:" + (S && S.code)) ?? (S && S.friendsRoom ? "0" : "1")) === "1";
  function copy(text) {
    const done = () => toast("Link copiat. Trimite-l pe WhatsApp sau SMS.");
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, selectLink);
    else selectLink();
  }
  function selectLink() { const el = document.getElementById("shareLink"); if (!el) return; const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); toast("Linkul e selectat: copiază-l."); }

  function personalLink(p) { return p.link ? `${location.origin}/masa/${S.code}/${p.link}` : null; }
  function inviteHtml() {
    if (!S.isHost) return "";
    const me = S.players.find(p => p.me);
    let h = `<section class="panel"><h2>Linkuri personale</h2>
      <p class="hint">Fiecare jucător are linkul lui: îl deschide și e direct la masă, cu numele lui. Linkurile rămân valabile și pentru serile următoare.</p>`;
    S.players.forEach(p => {
      const l = personalLink(p); if (!l) return;
      const msg = encodeURIComponent(`Salut ${p.name}! Linkul tău pentru masa de poker: ${l}`);
      h += `<div class="pl"><span class="dot ${p.connected ? "on" : ""}"></span><span class="nm">${esc(p.name)}${p.me ? " (tu, gazda)" : ""}</span>
        <button class="btn small" data-act="copyLink" data-l="${esc(l)}">Copiază</button>${p.me ? "" : `<a class="btn small" href="https://wa.me/?text=${msg}" target="_blank" rel="noopener">WhatsApp</a>`}</div>`;
    });
    h += S.mainRoom || S.friendsRoom ? (S.admin ? `<button class="btn" data-act="adminMenu">👑 Adaugă sau elimină jucători (Meniu gazdă)</button>` : "")
      : `<form class="share" id="addForm"><input class="t" id="addName" maxlength="18" placeholder="Numele jucătorului nou" style="flex:1;min-width:0"><button class="btn">Adaugă</button></form>`;
    h += `
${me && me.link ? `<p class="hint">Păstrează linkul tău de gazdă (butonul Copiază de lângă numele tău): cu el intri oricând ca gazdă, de pe orice telefon.</p>` : ""}</section>`;
    return h;
  }
  function lastGame() {
    for (let i = (S.events || []).length - 1; i >= 0; i--) { const e = S.events[i]; if (e.games.length) return { ev: e, g: e.games[e.games.length - 1] }; }
    return null;
  }
  function resultsHtml() {
    const lg = lastGame(); if (!lg) return "";
    const { ev, g } = lg, pts = ev.scoring;
    const title = ev.type === "turneu" ? `${esc(ev.name)} · jocul ${g.gameNo} din ${ev.totalGames}` : esc(ev.name);
    let res = `<section class="panel"><h2>Rezultat · ${title}${g.byChips ? '<span class="aside">încheiat de gazdă, după fise</span>' : ""}</h2><div class="tw"><table class="res"><thead><tr><th>Locul</th><th class="nm">Jucător</th>${g.byChips ? "<th>Fise</th>" : ""}${pts ? "<th>Puncte</th>" : ""}</tr></thead><tbody>`;
    g.places.forEach(p => res += `<tr class="${p.place === 1 ? "first" : ""}"><td>${p.place}</td><td class="nm">${p.place === 1 ? "🏆 " : ""}${esc(p.name)}</td>${g.byChips ? `<td>${fmt(p.chips)}</td>` : ""}${pts ? `<td class="pts">${p.points}</td>` : ""}</tr>`);
    res += `</tbody></table></div>`;
    if (pts && ev.type === "turneu") res += `<button class="btn" data-act="score">Vezi punctajul turneului</button>`;
    return res + `</section>`;
  }
  // tabelul de punctaj al unui eveniment (joc simplu sau turneu)
  function eventTable(ev) {
    if (!ev.games.length) return `<p class="hint">Încă nu s-a terminat niciun joc.</p>`;
    const rows = {};
    ev.games.forEach(g => g.places.forEach(p => { const r = rows[p.name] = rows[p.name] || { name: p.name, g: {}, tot: 0, best: 99 }; r.g[g.gameNo] = ev.scoring ? p.points : p.place; if (ev.scoring) r.tot += p.points; r.best = Math.min(r.best, p.place); }));
    const list = Object.values(rows).sort((a, b) => ev.scoring ? (b.tot - a.tot || a.best - b.best) : (a.best - b.best));
    let pos = 0, prev = null;
    let h = `<div class="tw"><table class="res"><thead><tr>${ev.scoring ? "<th>Loc</th>" : ""}<th class="nm">Jucător</th>${ev.games.map(g => `<th>J${g.gameNo}</th>`).join("")}${ev.scoring ? "<th>Total</th>" : ""}</tr></thead><tbody>`;
    list.forEach((r, i) => { if (r.tot !== prev) pos = i + 1; prev = r.tot;
      h += `<tr class="${ev.scoring && pos === 1 ? "first" : ""}">${ev.scoring ? `<td>${pos}</td>` : ""}<td class="nm">${esc(r.name)}</td>${ev.games.map(g => `<td>${r.g[g.gameNo] ?? "–"}</td>`).join("")}${ev.scoring ? `<td class="pts">${r.tot}</td>` : ""}</tr>`; });
    h += `</tbody></table></div>`;
    h += `<p class="hint">${ev.scoring ? "Puncte pe joc: locul 1 = 8 p, locul 2 = 7 p … locul 8 = 1 p." : "Fără punctaj: în tabel apare locul ocupat la fiecare joc."}</p>`;
    return h;
  }
  function scoreHtml() {
    const evs = (S.events || []).slice().reverse();
    if (!evs.length) return `<p class="hint">Punctajul apare după ce gazda pornește un joc sau un turneu.</p>`;
    let h = "";
    evs.forEach((ev, i) => {
      const status = ev.type === "turneu" ? `${ev.games.length} din ${ev.totalGames} jocuri${ev.done ? " · încheiat" : ""}` : (ev.done ? "încheiat" : "în desfășurare");
      h += `<details class="evbox" ${i === 0 ? "open" : ""}><summary><b>${esc(ev.name)}</b> <span class="muted">· ${status}${ev.scoring ? " · cu punctaj" : " · fără punctaj"}</span></summary>${eventTable(ev)}</details>`;
    });
    return h;
  }
  function eventHtml() {
    const ev = S.event;
    const fixed = S.mainRoom ? "turneu" : (S.simpleRoom || S.friendsRoom) ? "simplu" : null;
    const t = fixed || evType;
    const cur = ev && !ev.done ? `<p class="evnow">${ev.type === "turneu" ? `🏆 <b>${esc(ev.name)}</b> · urmează jocul ${ev.gamesDone + 1} din ${ev.totalGames}` : `♠ <b>${esc(ev.name)}</b>${S.simpleRoom || S.friendsRoom ? (ev.rebuy ? " · cu rebuy" : " · fără rebuy") : ""}`}${ev.scoring ? " · cu punctaj" : ""}</p>` : "";
    if (!S.isHost) return cur || `<p class="hint">Gazda pornește jocul. Primești invitație pe ecranul Home.</p>`;
    if (ev && !ev.done && !chooserOpen) return cur + `<button class="btn small" data-act="chooser">${fixed === "turneu" ? "Turneu nou" : fixed === "simplu" ? "Joc nou" : "Schimbă: joc sau turneu nou"}</button>`;
    return cur + `<div class="chooser">
      ${fixed ? "" : `<div class="seg2"><button class="${t === "simplu" ? "on" : ""}" data-act="evType" data-v="simplu">Joc simplu</button><button class="${t === "turneu" ? "on" : ""}" data-act="evType" data-v="turneu">Turneu</button></div>`}
      ${t === "turneu" ? `<label class="f">Câte jocuri are turneul<input class="t num" type="number" id="evGames" min="1" max="50" value="${evGames}"></label><label class="switch"><input type="checkbox" id="evScoring" ${evScoring ? "checked" : ""}> Cu punctaj (locul 1 = 8 p … locul 8 = 1 p)</label>` : rebuySeg()}
      ${S.tableRoom ? blindSeg() : ""}
      <button class="btn primary wide" data-act="newEventInvite">📨 Invită toți și așteaptă răspunsurile</button>
      <button class="btn wide" data-act="newEvent">${t === "turneu" ? "Pornește turneul acum" : "Pornește jocul acum"} (fără invitație)</button>
      ${ev && !ev.done ? `<button class="btn small" data-act="chooserClose">Înapoi</button>` : ""}</div>`;
  }

  // blindurile și fisele, alese la începutul jocului
  function blindSeg() {
    const st = S.settings.blindStep === 1000 ? 1000 : 500;
    return `<h3 class="sub">Blinduri și fise</h3><div class="seg2 blindseg"><button class="${st === 500 ? "on" : ""}" data-act="blindStep" data-v="500"><b>500 / 1.000</b><small>50.000 fise</small></button><button class="${st === 1000 ? "on" : ""}" data-act="blindStep" data-v="1000"><b>1.000 / 2.000</b><small>100.000 fise</small></button></div>
      <p class="hint">Blindurile cresc cu ${fmt(st)} la fiecare nivel până la nivelul 30 (${fmt(st * 30)} / ${fmt(st * 60)}), apoi cu ${fmt(st * 10)} până la nivelul 40 (${fmt(st * 130)} / ${fmt(st * 260)}). Un nivel durează ${S.settings.levelMin} minute.</p>`;
  }
  function rebuySeg() {
    if (!(S.simpleRoom || S.friendsRoom)) return `<p class="hint">Un singur joc. Reintrarea (rebuy) se setează mai jos, în Setările mesei.</p>`;
    const on = rebuyChoice(), s2 = S.settings;
    return `<div class="seg2"><button class="${on ? "on" : ""}" data-act="evRebuy" data-v="1">Cu rebuy</button><button class="${on ? "" : "on"}" data-act="evRebuy" data-v="0">Fără rebuy</button></div>
      <p class="hint">${on ? `Cine iese poate reintra până la nivelul ${s2.rebuyUntilLevel}, de cel mult ${s2.rebuyMax} ori (se schimbă în ⚙️ Setări).${S.money && S.money.fee ? ` Fiecare rebuy pune încă ${S.money.fee} lei în pot.` : ""}` : "Fără reintrare: cine iese a terminat jocul."} ${S.friendsRoom ? "Cine vine după start intră doar dacă îl accepți." : ""}</p>`;
  }
  const isOn = n => !!(S && S.online && S.online.includes(String(n).toLowerCase()));
  function linkBtns(name, link, guest) {
    if (!link) return "";
    const full = location.origin + link;
    const msg = guest ? `Salut ${name}! Te invit la POKER KY. Acesta e linkul tău personal: ${full} (merge doar pe telefonul tău, după ce te accept).` : `Salut ${name}! Linkul tău pentru POKER KY: ${full}`;
    return `<button class="btn small" data-act="copyLink" data-l="${esc(full)}">📋 Link</button><a class="btn small wa" href="https://wa.me/?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">📲 WhatsApp</a>`;
  }
  function playersHtml(inGame) {
    const inv = S.invite, named = S.mainRoom || S.simpleRoom || S.friendsRoom;
    return S.players.map(p => {
      let tags = "";
      if (p.host) tags += '<span class="tag">Gazdă</span>';
      if (p.me) tags += '<span class="tag">Tu</span>';
      if (inGame && p.waiting) tags += '<span class="tag muted">intră la mâna următoare</span>';
      if (inGame && p.leaving) tags += '<span class="tag muted">pleacă</span>';
      if (inGame && p.out) tags += `<span class="tag muted">eliminat</span>`;
      if (p.bot) tags += `<span class="tag muted">bot</span>`;
      if (p.sitOut) tags += `<span class="tag muted">stă deoparte</span>`;
      if (inv && !p.bot && !p.host) { const an = inv.answers[p.id]; if (an === "da") tags += '<span class="tag">✅ participă</span>'; else if (an === "nu") tags += '<span class="tag muted">❌ nu poate</span>'; else if ((inv.to || []).includes(p.id)) tags += '<span class="tag muted">⏳ invitat</span>'; }
      let ctrl = "";
      if (S.isHost && named && !p.me && !p.bot) {
        const an = inv && inv.answers[p.id];
        const pp = (S.people || []).find(x => x.name.toLowerCase() === p.name.toLowerCase());
        ctrl = `<div class="share">${pp ? linkBtns(p.name, pp.link, pp.guest) : ""}${an === "da" ? "" : `<button class="btn small primary" data-act="invOne" data-name="${esc(p.name)}">📨 Invită</button>`}${pp ? `<button class="btn small" data-act="tBlock" data-name="${esc(p.name)}">🔒 Blochează aici</button>` : ""}</div>`;
      } else if (S.isHost && !p.me && (p.bot || !named) && !S.practice) ctrl = `<button class="btn small" data-act="kick" data-id="${p.id}" data-label="Scoate">Scoate</button>`;
      const on = p.bot || (named ? isOn(p.name) : p.connected);
      return `<div class="pl"><span class="dot ${on ? "on" : ""}" title="${on ? "online" : "offline"}"></span><span class="nm">${esc(p.name)}</span>${tags}${ctrl}</div>`;
    }).join("");
  }

  function updateLobby() {
    if (S.practice) {
      const bots = S.players.filter(p => p.bot).length;
      patch("pcount", `${bots} / 7 boți`);
      patch("plist", S.players.map(p => `<div class="pl"><span class="dot ${p.bot || p.connected ? "on" : ""}"></span>${avatar(p)}<span class="nm">${esc(p.name)}${p.me ? " (tu)" : ""}</span>${p.bot ? `<button class="btn small" data-act="kick" data-id="${p.id}" data-label="Scoate">Scoate</button>` : ""}</div>`).join(""));
      patch("botArea", `<div class="share"><button class="btn" data-act="addbot" ${bots >= 7 ? "disabled" : ""}>+ Adaugă un bot</button>${bots ? `<button class="btn" data-act="removebots">Scoate toți boții</button>` : ""}</div>${bots ? "" : `<p class="hint">Adaugă între 1 și 7 boți.</p>`}`);
      patch("results", resultsHtml());
      patch("startArea", `<button class="btn primary wide" data-act="practiceStart">▶ ${S.event ? "Joc nou" : "Începe jocul"}</button>`);
      return;
    }
    if (S.tableRoom) return updateTableLobby();
    patch("navArea", navHtml());
    patch("adminAlerts", window.PokerAdmin.alertsHtml(ctx()));
    patch("eventArea", eventHtml());
    patch("invArea", invitePanelHtml());
    const bots = S.players.filter(p => p.bot).length;
    const botsOk = !(S.mainRoom || S.simpleRoom);
    patch("botArea", S.isHost && botsOk ? `<section class="panel"><h2>🤖 Boți</h2><p class="hint">Completează masa cu boți care joacă singuri.${bots ? ` La masă sunt ${bots} boți.` : ""}</p>
      <div class="share"><button class="btn" data-act="addbot">+ Adaugă un bot</button>${bots ? `<button class="btn" data-act="removebots">Scoate boții</button>` : ""}</div></section>` : "");
    const mine = S.players.find(p => p.me);
    patch("mySit", `<label class="switch"><input type="checkbox" data-act="sitToggle" ${mine.sitOut ? "checked" : ""}> Nu joc jocul următor (stau deoparte)</label>`);
    patch("results", resultsHtml());
    patch("pcount", S.friendsRoom && S.admin && S.people ? `${S.people.filter(x => x.invited).length} invitați` : `${S.players.filter(p => !p.bot).length}${S.players.some(p => p.bot) ? " + boți" : ""}`);
    patch("plist", playersHtml(false));
    let sm = "";
    for (let i = 0; i < S.settings.maxPlayers; i++) {
      const p = S.players.find(x => x.seat === i);
      sm += `<button class="seatbtn ${p ? "taken" : ""} ${p && p.me ? "mine" : ""}" data-act="seat" data-seat="${i}" ${p ? "disabled" : ""}><span class="n">Locul ${i + 1}</span><span class="who">${p ? esc(p.name) : "liber"}</span></button>`;
    }
    patch("seatmap", sm);
    patch("shuffleArea", S.isHost ? `<button class="btn small" data-act="shuffle">Amestecă locurile la întâmplare</button>` : "");
    if (!draftDirty) draft = JSON.parse(JSON.stringify(S.settings));
    patch("settings", S.isHost ? settingsForm(false) : settingsRead());
    updateStartArea();
  }
  function updateStartArea() {
    const n = S.players.length;
    patch("setSave", S.isHost && draftDirty ? `<button class="btn primary wide" data-act="saveSettings">💾 Salvează setările</button>` : "");
    patch("startArea", S.isHost
      ? `${draftDirty ? `<button class="btn wide" data-act="saveSettings" style="margin-bottom:10px">Salvează setările</button>` : ""}${S.event && !S.event.done ? `<button class="btn primary wide" data-act="start" ${n < 2 ? "disabled" : ""}>${S.event.type === "turneu" ? `Începe jocul ${S.event.gamesDone + 1} din ${S.event.totalGames}` : "Începe jocul"}${S.invite ? ` (${S.players.filter(p => p.bot || p.me || S.invite.answers[p.id] === "da").length} participă)` : ""}</button>` : `<p class="hint" style="text-align:center">${S.mainRoom ? "Pornește turneul de mai sus." : (S.simpleRoom || S.friendsRoom) ? "Pornește jocul de mai sus." : "Alege mai sus: joc simplu sau turneu."}</p>`}${n < 2 ? `<p class="hint" style="text-align:center">Este nevoie de cel puțin 2 jucători.</p>` : ""}`
      : `<div class="panel"><p class="hint" style="text-align:center">Așteptăm ca gazda să pornească jocul…</p><button class="btn small" data-act="leave" data-label="Ieși de la masă">Ieși de la masă</button></div>`);
  }
  function settingsRead() {
    const s = S.settings;
    return `<div class="ro-set">
      <span>Blinduri</span><b>${s.blindStep === 1000 ? "din 1.000 în 1.000 (1.000/2.000)" : "din 500 în 500 (500/1.000)"}</b>
      <span>Fise la început</span><b>${fmt(s.stack)}</b>
      <span>Durata unui nivel</span><b>${s.levelMin} min</b>
      <span>Timp de gândire</span><b>${s.turnSec} sec${s.timeBankSec ? ` + buton de ${s.timeBankSec} sec extra` : ""}</b>
      <span>Dublare blind-uri</span><b>${s.doubleAt3 ? `când rămân ${s.doubleFrom} jucători` : "nu"}</b>
      <span>Blind-urile cresc și la eliminare</span><b>${s.bustLevelUp ? "da, la fiecare jucător ieșit" : "nu"}</b>
      <span>Reintrare (rebuy)</span><b>${S.mainRoom ? "nu, la turneu" : s.rebuyUntilLevel ? `dacă gazda alege „cu rebuy”: până la nivelul ${s.rebuyUntilLevel}, de ${s.rebuyMax} ori` : "nu"}</b>
      <span>Intrare în timpul jocului</span><b>joc simplu: direct · turneu: cu acordul gazdei</b>
      <span>Pauze</span><b>${s.breakEveryMin ? `${s.breakMin} min la fiecare ${s.breakEveryMin} min` : "nu"}</b>
      <span>Culoarea mesei</span><b>${COLOR_NAMES[s.tableColor] || s.tableColor}</b></div>
      <p class="hint">Niveluri: ${s.structure.map(l => fmt(l[0]) + "/" + fmt(l[1])).join(" → ")}</p>`;
  }
  const num = (k, label, min, step, extra) => `<label class="f">${label}<input class="t num" type="number" inputmode="decimal" data-k="${k}" value="${draft[k]}" min="${min}" step="${step || 1}" ${extra || ""}></label>`;
  function settingsForm(inGame) {
    const d = draft;
    let h = `${inGame ? `<p class="hint">Modificările se aplică de la mâna sau nivelul următor. Fisele de început contează pentru cine intră sau reintră.</p>` : ""}
    <h3 class="sub">Jocul</h3><div class="settings">
      ${num("stack", "Fise la început", 100, 100)}${num("levelMin", "Durata unui nivel (minute)", 1, 0.5)}
      ${num("turnSec", "Timp de gândire (secunde)", 5, 5)}${num("timeBankSec", "Buton timp extra (secunde, o dată pe mână, 0 = fără)", 0, 5)}
      ${num("nextHandSec", "Pauză între mâini (secunde)", 2, 1)}</div>
    <h3 class="sub">Blind-uri</h3>
    <label class="switch"><input type="checkbox" data-k="doubleAt3" ${d.doubleAt3 ? "checked" : ""}> Dublează blind-urile la fiecare nivel când rămân
      <input class="t num mini" type="number" data-k="doubleFrom" value="${d.doubleFrom}" min="2" max="9"> jucători</label>
    <label class="switch"><input type="checkbox" data-k="bustLevelUp" ${d.bustLevelUp ? "checked" : ""}> Blind-urile cresc imediat cu un nivel la fiecare jucător eliminat (și nivelul nou durează din nou ${d.levelMin} min)</label>
    <div><div class="lvhead"><span>Nivel</span><span>Small blind</span><span>Big blind</span><span></span></div><div class="levels">`;
    d.structure.forEach((l, i) => h += `<div class="lv"><span class="n">${i + 1}</span><input type="number" inputmode="numeric" data-lv="${i}" data-j="0" value="${l[0]}"><input type="number" inputmode="numeric" data-lv="${i}" data-j="1" value="${l[1]}"><button class="x" data-act="dellv" data-i="${i}" aria-label="Șterge nivelul ${i + 1}">×</button></div>`);
    h += `</div></div><div class="share"><button class="btn small" data-act="addlv">+ Adaugă nivel</button><button class="btn small" data-act="resetlv">Structura standard</button><button class="btn small" data-act="resetall">Toate setările standard</button></div>
      <p class="hint">După ultimul nivel, blind-urile se dublează automat.</p>
    <h3 class="sub">Intrări și reintrări</h3>
    <p class="hint">La jocul simplu, cine se conectează intră direct (de la mâna următoare). La turneu, cine vrea să intre după start îți trimite o cerere pe care o accepți sau o refuzi.</p>
    ${S.mainRoom ? `<p class="hint">La turneu nu există reintrare.</p>` : `<div class="settings">${num("rebuyUntilLevel", "Reintrare (când alegi „cu rebuy” la pornire) până la nivelul", 0, 1)}${num("rebuyMax", "Câte reintrări are un jucător", 1, 1)}</div>`}
    <label class="switch"><input type="checkbox" data-k="shuffleSeats" ${d.shuffleSeats ? "checked" : ""}> Amestecă locurile la începutul fiecărui joc</label>
    <h3 class="sub">Pauze</h3>
    <div class="settings">${num("breakEveryMin", "Pauză la fiecare (minute, 0 = fără)", 0, 5)}${num("breakMin", "Durata pauzei (minute)", 1, 1)}</div>
    <h3 class="sub">Aspect</h3>
    <label class="f">Culoarea mesei<select class="t" data-k="tableColor">${S.colors.map(c => `<option value="${c}" ${d.tableColor === c ? "selected" : ""}>${COLOR_NAMES[c] || c}</option>`).join("")}</select></label>`;
    if (inGame) h += `<button class="btn primary wide" data-act="saveSettings" ${draftDirty ? "" : "disabled"}>Salvează setările</button>`;
    return h;
  }
  function settingsInput(e) {
    const el = e.target;
    if (el.id === "volRange") return;
    if (!S || !S.isHost || !draft) return;
    if (el.dataset.k) {
      const k = el.dataset.k;
      draft[k] = el.type === "checkbox" ? el.checked : (el.tagName === "SELECT" ? el.value : Number(el.value));
    } else if (el.dataset.lv !== undefined) {
      draft.structure[+el.dataset.lv][+el.dataset.j] = Number(el.value);
    } else return;
    draftDirty = true;
    if (screen === "lobby") updateStartArea();
    if (drawer) { const b = drawer.querySelector('[data-act="saveSettings"]'); if (b) b.disabled = false; }
  }
  async function settingsAction(a, b) {
    if (a === "addlv") { const l = draft.structure[draft.structure.length - 1] || [250, 500]; draft.structure.push([l[0] * 2, l[1] * 2]); draftDirty = true; }
    else if (a === "dellv") { if (draft.structure.length > 1) { draft.structure.splice(+b.dataset.i, 1); draftDirty = true; } }
    else if (a === "resetlv") { const d = await (await fetch("/api/defaults")).json(); draft.structure = d.structure; draftDirty = true; }
    else if (a === "resetall") { const d = await (await fetch("/api/defaults")).json(); await post("settings", { settings: d }); draft = JSON.parse(JSON.stringify(d)); draftDirty = false; toast("Setările standard au fost puse."); }
    else if (a === "saveSettings") { await post("settings", { settings: draft }); draftDirty = false; toast("Setările au fost salvate."); }
    else return false;
    if (screen === "lobby") updateLobby();
    if (drawer) { const sb = drawer.querySelector("#hostSettings"); if (sb) { sb._html = null; } updateDrawer(true); }
    return true;
  }
  async function lobbyClick(e) {
    const b = e.target.closest("[data-act]");
    if (!b || b.disabled) return;
    const a = b.dataset.act;
    try {
      if (await settingsAction(a, b)) return;
      if (await tableLobbyAction(a, b)) return;
      if (await eventAction(a, b)) return;
      if (await practiceAction(a, b)) return;
      if (await inviteAction(a, b)) return;
      if (await adminActions(a, b)) return;
      if (a === "home") return goHome();
      if (a === "invOne") { await post("invite", { name: b.dataset.name }); return toast(`Invitație trimisă lui ${b.dataset.name}.`); }
      if (a === "copy") copy(location.origin + "/masa/" + S.code);
      else if (a === "score") openDrawer("score");
      else if (a === "official") openOfficial();
      else if (a === "avatar") pickAvatar();
      else if (a === "avatarDel") removeAvatar();
      else if (a === "enablePush") { await subscribePush(true); updateLobby(); }
      else if (a === "install") doInstall();
      else if (a === "installHelp") showInstallHelp();
      else if (a === "reload") hardReload();
      else if (a === "addbot") await post("bot");
      else if (a === "removebots") await post("removebots");
      else if (a === "copyLink") { const l = b.dataset.l; if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(l).then(() => toast("Link copiat."), () => toast(l)); else toast(l); }
      else if (a === "sitToggle") await post("sit", { mode: b.checked ? "out" : "back" });
      else if (a === "drawer") openDrawer("chat");
      else if (a === "seat") await post("seat", { seat: +b.dataset.seat });
      else if (a === "shuffle") await post("shuffle");
      else if (a === "start") { if (draftDirty) { await post("settings", { settings: draft }); draftDirty = false; } await post("start"); }
      else if (a === "kick") { if (confirmed("kick" + b.dataset.id, b, "Sigur?")) await post("kick", { playerId: b.dataset.id }); }
      else if (a === "makehost") await post("makehost", { playerId: b.dataset.id });
      else if (a === "leave") { if (confirmed("leave", b, "Sigur? Apasă din nou")) await leave(); }
    } catch (err) { toast(err.message); }
  }
  async function adminActions(a, b) {
    if (a === "adminMenu") { window.PokerAdmin.openMenu(ctx()); return true; }
    if (a === "fscore") { window.PokerAdmin.openFScore(ctx()); return true; }
    if (a === "goFriends") { await goFriends(); return true; }
    if (a.startsWith("adm:")) { await window.PokerAdmin.action(ctx(), a.slice(4), b); return true; }
    return false;
  }
  async function eventAction(a, b, startNow) {
    if (a === "chooser") { chooserOpen = true; patch("eventArea", eventHtml()); return true; }
    if (a === "chooserClose") { chooserOpen = false; patch("eventArea", eventHtml()); return true; }
    if (a === "evType") { readChooser(b.closest(".chooser")); evType = b.dataset.v; store.set("poker:evType", evType); rerenderChooser(); return true; }
    if (a === "newEventInvite") {
      readChooser(b.closest(".chooser"));
      if (draftDirty) { await post("settings", { settings: draft }); draftDirty = false; }
      await post("event", { type: S.mainRoom ? "turneu" : (S.simpleRoom || S.friendsRoom) ? "simplu" : evType, scoring: evScoring, totalGames: evGames, startNow: false, rebuy: rebuyChoice() });
      await post("invite");
      chooserOpen = false; toast("Invitația a fost trimisă. Vezi mai jos cine participă.");
      return true;
    }
    if (a === "newEvent" || a === "newEventNow") {
      const box = b.closest(".chooser"); readChooser(box);
      if (a === "newEventNow" && !confirmed("newEventNow", b, "Jocul curent se oprește. Apasă din nou")) return true;
      if (draftDirty) { await post("settings", { settings: draft }); draftDirty = false; }
      await post("event", { type: S.mainRoom ? "turneu" : (S.simpleRoom || S.friendsRoom) ? "simplu" : evType, scoring: evScoring, totalGames: evGames, startNow: a === "newEventNow" || S.players.length >= 2, rebuy: rebuyChoice() });
      chooserOpen = false;
      return true;
    }
    return false;
  }
  function readChooser(box) {
    if (!box) return;
    const g = box.querySelector("#evGames"), sc = box.querySelector("#evScoring");
    if (g) { evGames = Math.max(1, Math.min(50, Math.round(Number(g.value) || 5))); store.set("poker:evGames", String(evGames)); }
    if (sc) { evScoring = sc.checked; store.set("poker:evScoring", evScoring ? "1" : "0"); }
  }
  function rerenderChooser() {
    if (screen === "lobby") patch("eventArea", eventHtml());
    if (drawer && drawerTab === "host") updateDrawer(true);
  }
  async function leave() {
    await post("leave");
    store.del("poker:" + code); if (es) es.close();
    location.href = "/";
  }

  // ---------- masa de joc ----------
  function buildTable() {
    setTimeout(keepAwake, 0);
    $app.onclick = tableClick; $app.oninput = tableInput; $app.onchange = null;
    $app.innerHTML = `<div class="game">
      <div class="topbar"><div class="lvl"><span class="bl num" id="tbBlinds"></span><span class="meta" id="tbMeta"></span><span class="clock num" id="tbClock"></span></div>
        <button class="iconbtn" data-act="home" aria-label="Home">🏠</button><span id="tbMoney"></span><button class="iconbtn" data-act="${S.friendsRoom ? "fscore" : "score"}" aria-label="Punctaj">🏆</button><button class="iconbtn" data-act="sound" aria-label="Volum">${muted ? "🔇" : "🔊"}</button><button class="iconbtn" data-act="drawer" aria-label="Chat">💬<span id="chatBadge"></span></button><span id="tbPause"></span><span id="hostBtn"></span></div>
      <div id="reqArea" class="reqarea"></div>
      <div class="tablearea" id="tablearea"><div class="felt" id="felt"><div class="rail"></div><div class="wood"></div><div class="cloth"></div></div><div id="seats"></div><div class="center" id="center"></div><div id="winArea"></div></div>
      <div class="mybar" id="mybar"></div></div>`;
  }
  // Pe telefon: locuri fixe în jurul mesei, alese după numărul de jucători, care lasă liberă
  // banda din mijloc cu cărțile comune. Pe ecran lat: elipsă.
  const P = { me: [50, 90], BL: [20, 81], L: [11, 64], UL: [11, 30], TL: [27, 13], T: [50, 10], TR: [73, 13], UR: [89, 30], R: [89, 64], BR: [80, 81] };
  const LAYOUT = {
    1: ["me"], 2: ["me", "T"], 3: ["me", "UL", "UR"], 4: ["me", "UL", "T", "UR"], 5: ["me", "L", "TL", "TR", "R"],
    6: ["me", "BL", "UL", "T", "UR", "BR"], 7: ["me", "BL", "UL", "TL", "TR", "UR", "BR"], 8: ["me", "BL", "L", "UL", "T", "UR", "R", "BR"],
    9: ["me", "BL", "L", "UL", "TL", "TR", "UR", "R", "BR"], 10: ["me", "BL", "L", "UL", "TL", "T", "TR", "UR", "R", "BR"],
  };
  function seatPositions(n) {
    const ta = document.getElementById("tablearea");
    const w = ta ? ta.clientWidth : 400, hgt = ta ? ta.clientHeight : 700;
    const pos = [];
    if (w < 700 || w < hgt) {
      const minX = Math.max(8, (48 / w) * 100);
      (LAYOUT[Math.min(10, Math.max(1, n))] || LAYOUT[10]).forEach(k => {
        const [x0, y] = P[k], x = Math.min(100 - minX, Math.max(minX, x0));
        pos.push({ x, y, bx: 50 + (x - 50) * 0.5, by: 48 + (y - 48) * 0.5 });
      });
      return pos;
    }
    const rx = Math.min(43, 50 - (58 / w) * 100);
    for (let i = 0; i < n; i++) {
      const ang = (90 + i * 360 / n) * Math.PI / 180;
      pos.push({ x: 50 + rx * Math.cos(ang), y: 53 + 35 * Math.sin(ang), bx: 50 + (rx * 0.58) * Math.cos(ang), by: 50 + 21 * Math.sin(ang) });
    }
    return pos;
  }
  // jetoanele D / SB / BB: lipite de plăcuța jucătorului, pe partea dinspre mijlocul mesei
  function tokHtml(p, q) {
    const t = []; if (p.dealer) t.push("D"); if (p.sb) t.push("SB"); if (p.bb) t.push("BB");
    if (!t.length) return "";
    return `<span class="toks ${q.x > 55 ? "tl" : "tr"}">${t.map(x => `<span class="btok t-${x.toLowerCase()}">${x}</span>`).join("")}</span>`;
  }
  function updateTable() {
    const h = S.hand;
    const me = S.players.find(p => p.me);
    const felt = document.getElementById("felt"); if (felt) felt.className = "felt c-" + (S.settings.tableColor || "verde");
    const lr = S.lastResult && h && S.lastResult.handId === h.id ? S.lastResult : null;
    const winCards = new Set(); if (lr) lr.pots.forEach(p => (p.cards || []).forEach(c => winCards.add(c)));
    patch("tbBlinds", S.blinds ? `${fmt(S.blinds.sb)}/${fmt(S.blinds.bb)}${S.ante ? ` <small>ante ${fmt(S.ante)}</small>` : ""}` : "");
    patch("tbMeta", `${S.event && S.event.type === "turneu" ? `Turneu · jocul ${S.gameNo}/${S.event.totalGames}` : "Joc simplu"} · Nivelul ${S.level} · ${S.aliveCount} în joc${S.rebuyOpen ? " · reintrare deschisă" : ""}`);
    patch("tbMoney", S.money && S.money.game && S.money.game.po ? `<button class="iconbtn money" data-act="moneyInfo" aria-label="Câștiguri">💰</button>` : "");
    patch("tbPause", S.isHost && !S.awaitEnd ? `<button class="iconbtn pausebtn ${S.paused ? "on" : ""}" data-act="pause" aria-label="${S.paused ? "Continuă" : "Pauză"}">${S.paused ? "▶" : "⏸"}</button>` : "");
    patch("tbClock", clockText(0));
    patch("reqArea", window.PokerAdmin.alertsHtml(ctx(), true) + pendingHtml());
    patch("hostBtn", S.isHost ? `<button class="iconbtn hostmenu" data-act="hostmenu" aria-label="Comenzile gazdei">☰${S.adminReqs ? `<span class="badge">${S.adminReqs}</span>` : ""}</button>` : "");
    const unread = Math.max(0, S.chat.length - seenChat);
    patch("chatBadge", unread && !(drawer && drawerTab === "chat") ? `<span class="badge">${unread}</span>` : "");
    // locuri: eu jos, ceilalți în jurul mesei
    const list = S.players.filter(p => p.me || p.inHand || !(p.waiting || (p.spectator && !p.seen)));
    const mi = Math.max(0, list.findIndex(p => p.me));
    const rot = list.slice(mi).concat(list.slice(0, mi));
    const pos = seatPositions(rot.length);
    let seats = "";
    rot.forEach((p, i) => {
      const q = pos[i];
      const cls = ["seat", p.talking ? "talking" : "", (p.sitOut || p.spectator) && !p.inHand ? "away" : "", p.me ? "me" : "", p.toAct ? "turn" : "", p.folded ? "folded" : "", p.out ? "out" : "", p.winner ? "win" : "", !p.connected ? "off" : "", p.waiting ? "waiting" : "", p.usingBank ? "bank" : "", p.absent && !p.bot ? "absent" : ""].join(" ");
      let cards = "";
      if (!p.me && p.cards && h) cards = `<div class="cards">${p.cards.map((c, j) => card(c, "sm", winCards, `${h.id}-${p.id}-${j}-${c === "??" ? "b" : "f"}`)).join("")}</div>`;
      const timer = p.toAct && h ? `<div class="timer"><i class="${h.turnLeftMs < 6000 ? "low" : ""}" style="width:${Math.round(100 * h.turnLeftMs / h.turnTotalMs)}%"></i></div>` : "";
      const label = p.spectator ? "Nu joacă" : p.out ? `Locul ${p.place || "–"}` : p.leaving ? "Pleacă" : p.waiting ? "Intră" : (p.usingBank ? "Timp extra" : (p.allin ? "All-in" : (p.last || (p.sitOut ? "Deoparte" : (p.sitOutOnce ? "Pauză o mână" : null)))));
      const emo = p.emoji ? `<span class="emo" data-until="${Date.now() + p.emoji.leftMs}">${esc(p.emoji.e)}</span>` : "";
      const bub = p.bubble ? `<span class="bubble" data-until="${Date.now() + p.bubble.leftMs}">${esc(p.bubble.m)}</span>` : "";
      seats += `<div class="${cls}" data-act="profile" data-id="${p.id}" style="left:${q.x}%;top:${q.y}%">${bub}${emo}${cards}${avatar(p, "seatav")}<div class="box">${label ? `<span class="act">${esc(label)}</span>` : ""}
        ${tokHtml(p, q)}<div class="nm">${esc(p.name)}</div><div class="ch num">${p.out ? "eliminat" : "● " + fmt(p.chips)}</div>${timer}</div></div>`;
      seatPos[p.id] = q;
      if (p.bet > 0 && h && !h.done) seats += `<div class="betchip num" style="left:${q.bx}%;top:${q.by}%">${chipStack(p.bet, 6, 3)}<span class="amt">${fmt(p.bet)}</span></div>`;
    });
    patch("seats", seats);
    const seatsEl = document.getElementById("seats"); if (seatsEl) seatsEl.classList.toggle("crowd", rot.length >= 6);
    // centrul mesei
    let c = `<div class="board">${h ? h.board.map((x, j) => card(x, "", winCards, `${h.id}-b${j}`)).join("") : ""}</div>`;
    const inFront = h && !h.done ? S.players.reduce((t, p) => t + (p.bet || 0), 0) : 0;
    const middle = h ? (h.done ? 0 : h.pot - inFront) : 0;
    if (h && h.pot) c += `<div class="pot num">${middle > 0 ? potStacks(middle) : ""}<span>Pot ${fmt(h.pot)}</span></div>`;
    if (S.paused) c += `<div class="paused">${S.onBreak ? `PAUZĂ · reluăm în <span id="breakClock">${mmss(S.breakLeftMs)}</span>` : "PAUZĂ"}</div>`;
    if (S.awaitEnd) c += `<div class="paused endwait">🏁 JOC TERMINAT</div>`;
    patch("center", c);
    // câștigătorul, scris mare peste masă
    let wb = "";
    if (lr) {
      const wins = lr.msgs.map(m => { const mm = /^(.*) câștigă ([\d.]+)( cu (.*))?$/.exec(m); return mm ? { n: mm[1], a: mm[2], hnd: mm[4] } : { n: m, a: "", hnd: "" }; });
      wb = `<div class="winbanner" data-hand="${lr.handId}"><div class="wb-t">🏆 ${wins.length > 1 ? "Câștigători" : "Câștigător"}</div>${wins.map(w => `<div class="wb-n">${esc(w.n)}</div><div class="wb-s">câștigă <b>${esc(w.a)}</b>${w.hnd ? ` cu <b>${esc(w.hnd)}</b>` : ""}</div>`).join("")}</div>`;
    }
    patch("winArea", wb);
    // bara mea
    const a = S.actions;
    if (h && h.id !== lastHandId) { lastHandId = h.id; raiseOpen = false; }
    const myTurn = !!a;
    if (myTurn && !wasMyTurn) { vib([200, 100, 200]); SND.turn(); urgentShown = false; }
    if (!myTurn) setUrgent(false);
    wasMyTurn = myTurn;
    let status = "";
    if (me.pending) status = "Ai cerut să intri în turneu. Aștepți acceptul gazdei…";
    else if (me.spectator) status = "Nu joci jocul acesta (privești)";
    else if (me.out) status = `Ai fost eliminat pe locul ${me.place || "–"}`;
    else if (me.sitOut) status = "Stai deoparte";
    else if (me.leaving) status = "Pleci de la masă după mâna aceasta";
    else if (me.waiting) status = "Intri în joc de la mâna următoare";
    else if (S.myHand) status = esc(S.myHand);
    else if (me.cards) status = "Cărțile tale";
    else status = "Aștepți mâna următoare";
    const sub = `Fise: ${fmt(me.chips)}`;
    let mb = `<div class="myrow"><div class="mycards">${me.cards && h ? me.cards.map((x, j) => card(x, "lg", winCards, `${h.id}-me-${j}`)).join("") : ""}</div>
      <div class="myinfo"><div class="h">${status}</div><div class="s num">${sub}</div></div>
      <div class="mybtns">${h && h.canExtra ? `<button class="iconbtn extra" data-act="extra">⏱ +${S.settings.timeBankSec} s</button>` : ""}<button class="iconbtn" data-act="emojiToggle" aria-label="Reacții">😀</button>
 </div></div>`;
    if (emojiOpen) mb += `<div class="emojirow">${S.emojis.map(e => `<button data-act="emoji" data-e="${e}">${e}</button>`).join("")}</div>`;
    if (a) {
      if (raiseOpen && a.canRaise) {
        if (raiseVal < a.minTo || raiseVal > a.maxTo) raiseVal = a.minTo;
        // butoane rapide: mereu 2×, 4×, 6×, 8× BB (suma totală a pariului). Dacă pe masă e deja un pariu mai mare, butonul e inactiv.
        const bb = S.blinds.bb;
        const presets = [["Min", a.minTo, true]].concat([2, 4, 6, 8].map(k => { const v = Math.min(a.maxTo, k * bb); return [`${k}×BB`, v, v >= a.minTo]; }));
        mb += `<div class="raisebox"><div class="row"><input type="range" id="rRange" min="${a.minTo}" max="${a.maxTo}" step="${Math.max(1, S.blinds.sb)}" value="${raiseVal}"><input class="amt num" id="rAmt" type="number" inputmode="numeric" value="${raiseVal}"></div>
          <div class="presets">${presets.map(([l, v, ok]) => `<button class="btn small" data-act="preset" data-v="${v}" ${ok ? "" : "disabled"}>${l}<br><span class="pv">${fmt(v)}</span></button>`).join("")}<button class="btn small allin" data-act="preset" data-v="${a.maxTo}">All-in<br><span class="pv">${fmt(a.maxTo)}</span></button></div>
          <div class="acts" style="grid-template-columns:1fr 2fr auto"><button class="btn" data-act="raiseCancel">Înapoi</button><button class="btn raise" data-act="raiseGo" id="rGo">${a.isBet ? "Bet" : "Raise"} ${fmt(raiseVal)}</button>${micBtn()}</div></div>`;
      } else {
        const callLbl = a.canCheck ? "Check" : (a.toCall >= me.chips ? `All-in ${fmt(a.toCall)}` : `Call ${fmt(a.toCall)}`);
        mb += `<div class="acts withmic"><button class="btn fold" data-act="fold">Fold</button><button class="btn call" data-act="${a.canCheck ? "check" : "call"}">${callLbl}</button>
          ${a.canRaise ? `<button class="btn raise" data-act="raiseOpen">${a.isBet ? "Bet" : "Raise"}</button>` : `<button class="btn" disabled>Raise</button>`}${micBtn()}</div>`;
      }
    } else if (S.awaitEnd) {
      mb += S.isHost ? `<div class="share sitrow"><button class="btn primary endbtn" data-act="endgame">🏁 Joc încheiat · confirmă rezultatul</button>${micBtn()}</div><p class="hint" style="text-align:center">${S.money && S.money.game && S.money.game.po ? "Rezultatul și banii se trec" : "Rezultatul se trece"} doar după ce apeși 🏁.</p>`
        : `<div class="share sitrow"><span class="waitmsg" style="flex:1">Jocul s-a terminat. Gazda confirmă rezultatul…</span>${micBtn()}</div>`;
    } else {
      let extra = "";
      if (S.canShow) extra += `<button class="btn" data-act="show">Arată-mi cărțile</button>`;
      if (S.canRebuy) extra += `<button class="btn primary" data-act="rebuy">Reintră cu ${fmt(S.settings.stack)} fise</button>`;
      if (me.spectator && S.event && S.event.type === "turneu") extra += me.pending ? "" : `<button class="btn primary" data-act="sitBack">Cere să intri în turneu</button>`;
      else if (me.sitOut || me.spectator) extra += `<button class="btn primary" data-act="sitBack">▶ Revin în joc</button>`;
      else if (!me.out) extra += `<button class="btn small" data-act="sitHand" ${me.sitOutOnce ? "disabled" : ""}>${me.sitOutOnce ? "Stai deoparte o mână" : "Stau o mână"}</button><button class="btn small" data-act="sitOut">Stau deoparte</button>`;
      mb += `<div class="share sitrow">${extra}${micBtn()}</div>`;
      if (h && !h.done && me.inHand && !me.folded && !me.out) {
        const who = S.players.find(p => p.toAct);
        mb += `<div class="waitmsg">${who ? `Este rândul lui ${esc(who.name)}…` : "…"}</div>`;
      } else if (S.waitingPlayers) mb += `<div class="waitmsg">Prea mulți jucători stau deoparte. Mâna următoare începe când revin.</div>`;
    }
    patch("mybar", mb);
  }
  // ultimele 10 secunde: alarmă, vibrație, ecran roșu
  let urgentShown = false;
  function setUrgent(on, secs) {
    document.body.classList.toggle("urgent", !!on);
    let b = document.getElementById("urgentBanner");
    if (on) {
      if (!b) { b = document.createElement("div"); b.id = "urgentBanner"; b.className = "urgent-banner"; document.body.appendChild(b); }
      b.textContent = `⏰ ${secs} secunde! E rândul tău`;
    } else if (b) b.remove();
  }
  function clockText(el) {
    if (S.paused) return S.onBreak ? "Pauză programată" : "Pauză";
    let t = S.nextBlinds ? `→ ${fmt(S.nextBlinds.sb)}/${fmt(S.nextBlinds.bb)} în ${mmss(S.levelLeftMs - el)}` : "";
    if (S.nextBreakMs) t += ` · pauză în ${mmss(S.nextBreakMs - el)}`;
    return t;
  }
  function tableInput(e) {
    if (e.target.id === "rRange" || e.target.id === "rAmt") {
      raiseVal = Math.round(Number(e.target.value) || 0);
      const other = document.getElementById(e.target.id === "rRange" ? "rAmt" : "rRange");
      if (other) other.value = raiseVal;
      const go = document.getElementById("rGo");
      if (go && S.actions) go.textContent = `${S.actions.isBet ? "Bet" : "Raise"} ${fmt(raiseVal)}`;
    }
  }
  async function tableClick(e) {
    const b = e.target.closest("[data-act]");
    if (!b || b.disabled) return;
    const a = b.dataset.act;
    try {
      if (a === "home") return goHome();
      if (a === "drawer" && drawer) return closeDrawer();
      if (a === "drawer") return openDrawer(S.isHost ? drawerTab : (drawerTab === "host" ? "chat" : drawerTab));
      if (a === "score") return openDrawer("score");
      if (a === "official") return openOfficial();
      if (await practiceAction(a, b)) return;
      if (await inviteAction(a, b)) return;
      if (await adminActions(a, b)) return;
      if (a === "sound") return openDrawer("me");
      if (a === "hostmenu") return openDrawer("host");
      if (a === "mic") return micToggle();
      if (a === "profile") return showProfile(b.dataset.id);
      if (a === "approve" || a === "deny") return await post("approve", { playerId: b.dataset.id, ok: a === "approve" });
      if (a === "extra") { b.disabled = true; return await post("extra"); }
      if (a === "pause") return await post("pause");
      if (a === "endgame") { const g = S.money && S.money.game && S.money.game.po; if (!(await confirmBox("🏁 Joc încheiat", `Se confirmă clasamentul${g ? ` și banii (locul 1: ${fmt(g.w1)} lei, locul 2: ${fmt(g.w2)} lei)` : ""}. Jocul se închide.`, "🏁 Da, încheie jocul"))) return; await post("endgame"); return toast("Jocul s-a încheiat."); }
      if (a === "moneyInfo") return moneyModal();
      if (a === "muteP") { await post("mute", { playerId: b.dataset.id }); return toast("Microfonul a fost oprit."); }
      if (a === "emojiToggle") { emojiOpen = !emojiOpen; return updateTable(); }
      if (a === "emoji") { emojiOpen = false; updateTable(); return await post("emoji", { e: b.dataset.e }); }
      if (a === "show") return await post("act", { type: "show" });
      if (a === "rebuy") return await post("rebuy");
      if (a === "sitBack") return await post("sit", { mode: "back" });
      if (a === "sitHand") return await post("sit", { mode: "hand" });
      if (a === "sitOut") return await post("sit", { mode: "out" });
      if (a === "raiseOpen") { raiseOpen = true; raiseVal = S.actions ? S.actions.minTo : 0; return updateTable(); }
      if (a === "raiseCancel") { raiseOpen = false; return updateTable(); }
      if (a === "preset") {
        raiseVal = +b.dataset.v;
        const r = document.getElementById("rRange"), m2 = document.getElementById("rAmt"); if (r) r.value = raiseVal; if (m2) m2.value = raiseVal;
        const go = document.getElementById("rGo"); if (go) go.textContent = `${S.actions.isBet ? "Bet" : "Raise"} ${fmt(raiseVal)}`;
        return;
      }
      if (["fold", "check", "call"].includes(a)) { b.disabled = true; return await post("act", { type: a }); }
      if (a === "raiseGo") {
        const amt = Math.round(Number((document.getElementById("rAmt") || {}).value) || raiseVal);
        b.disabled = true; raiseOpen = false;
        return await post("act", { type: S.actions && amt >= S.actions.maxTo ? "allin" : "raise", amount: amt });
      }
    } catch (err) { toast(err.message); }
  }

  // ---------- poza mărită a unui jucător ----------
  function showProfile(id) {
    const p = S && S.players.find(x => x.id === id); if (!p) return;
    const m = document.createElement("div"); m.className = "modal";
    m.innerHTML = `<div class="modal-box">${p.avatarV ? `<img class="bigav" src="${avatarUrl(p)}" alt="">` : `<div class="bigav init" style="background:hsl(${hue(p.name)} 45% 32%)">${esc(initials(p.name))}</div>`}
      <h3>${esc(p.name)}</h3><p class="hint">${p.out ? "Eliminat" : p.spectator ? "Nu joacă acum" : `Fise: ${fmt(p.chips)}`}${p.sitOut ? " · stă deoparte" : ""}${p.talking ? " · 🎤 vorbește" : ""}</p>
      ${S.isHost && !p.me && !p.bot ? `<button class="btn red wide" data-mute>🔇 Oprește-i microfonul</button>` : ""}<button class="btn wide">Închide</button></div>`;
    m.onclick = async e => { if (e.target.closest("[data-mute]")) { try { await post("mute", { playerId: p.id }); toast(`Microfonul lui ${p.name} a fost oprit.`); } catch (err) { toast(err.message); } } m.remove(); };
    document.body.appendChild(m);
  }
  function moneyModal() {
    const m = document.createElement("div"); m.className = "modal";
    m.innerHTML = `<div class="modal-box"><h3>📊 Câștiguri la jocul acesta</h3>${liveMoneyHtml() || `<p class="hint">Fără bani la jocul acesta.</p>`}<p class="hint">Taxa: ${S.money ? fmt(S.money.fee) : 0} lei de jucător. Fiecare rebuy mai pune o taxă în pot.</p><button class="btn wide">Închide</button></div>`;
    m.onclick = () => m.remove(); document.body.appendChild(m);
  }
  // cereri de intrare în turneu (doar gazda le vede)
  let knownPending = new Set();
  function pendingHtml() {
    if (!S || !S.isHost) return "";
    const list = S.players.filter(p => p.pending);
    const ids = new Set(list.map(p => p.id));
    if ([...ids].some(id => !knownPending.has(id))) { SND.turn(); try { navigator.vibrate && navigator.vibrate([100, 60, 100]); } catch (_) {} }
    knownPending = ids;
    if (!list.length) return "";
    return list.map(p => `<div class="reqbar">🔔 <b>${esc(p.name)}</b> vrea să intre în turneu <button class="btn small primary" data-act="approve" data-id="${p.id}">Acceptă</button><button class="btn small" data-act="deny" data-id="${p.id}">Refuză</button></div>`).join("");
  }

  // ---------- meniul lateral: chat, jurnal, sunet, gazdă ----------
  function openDrawer(tab) {
    drawerTab = tab || drawerTab;
    if (!drawer) {
      drawer = document.createElement("div");
      drawer.className = "drawer";
      drawer.innerHTML = `<div class="hd"><div class="tabs" id="dTabs"></div><button class="iconbtn" data-close aria-label="Închide">✕</button></div>
        <div class="body" id="dBody"></div><form id="chatForm"><input id="chatIn" maxlength="200" placeholder="Scrie un mesaj…" autocomplete="off"><button class="btn primary">Trimite</button></form>
        <div class="closebar"><button class="btn" data-close>Închide și întoarce-te la masă</button></div>`;
      const bd = document.createElement("div"); bd.className = "backdrop"; bd.onclick = closeDrawer;
      document.body.appendChild(bd); drawer._bd = bd;
      document.body.appendChild(drawer);
      try { history.pushState({ drawer: 1 }, ""); } catch (_) {}
      drawer.onclick = drawerClick;
      drawer.oninput = e => {
        if (e.target.id === "vvolRange") { voiceVol = Number(e.target.value) / 100; store.set("poker:vvol", String(voiceVol)); applyVoiceVolume(); const l = drawer.querySelector("#vvolLbl"); if (l) l.textContent = Math.round(voiceVol * 100) + "%"; return; }
        if (e.target.id === "volRange") { volume = Number(e.target.value) / 100; store.set("poker:vol", String(volume)); audio(); const l = drawer.querySelector("#volLbl"); if (l) l.textContent = Math.round(volume * 100) + "%"; return; }
        settingsInput(e);
      };
      drawer.onchange = e => { if (e.target.id === "volRange") { SND.chips(); return; } settingsInput(e); };
      drawer.querySelector("#chatForm").onsubmit = async e => {
        e.preventDefault();
        const inp = drawer.querySelector("#chatIn"), text = inp.value.trim();
        if (!text) return;
        inp.value = "";
        try { await post("chat", { text }); } catch (err) { toast(err.message); }
      };
    }
    if (screen === "table" && !draftDirty) draft = JSON.parse(JSON.stringify(S.settings));
    updateDrawer(true);
  }
  function closeDrawer(fromBack) {
    if (!drawer) return;
    const a = document.activeElement; if (a && a.blur) a.blur();
    if (drawer._bd) drawer._bd.remove();
    drawer.remove(); drawer = null;
    if (fromBack !== true) { try { if (history.state && history.state.drawer) history.back(); } catch (_) {} }
    if (screen === "table") updateTable();
  }
  window.addEventListener("popstate", () => { if (drawer) closeDrawer(true); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && drawer) closeDrawer(); });
  async function drawerClick(e) {
    if (e.target.closest("[data-close]")) return closeDrawer();
    const t = e.target.closest("[data-t]"); if (t) { drawerTab = t.dataset.t; return updateDrawer(true); }
    const b = e.target.closest("[data-act]"); if (!b || b.disabled) return;
    const a = b.dataset.act;
    try {
      if (await settingsAction(a, b)) return;
      if (a === "mute") { muted = !muted; store.set("poker:mute", muted ? "1" : "0"); audio(); if (!muted) SND.chips(); const sb = document.querySelector('[data-act="sound"]'); if (sb) sb.textContent = muted ? "🔇" : "🔊"; return updateDrawer(true); }
      if (a === "testSound") { audio(); SND.bet(true); setTimeout(() => SND.check(), 700); setTimeout(() => SND.raise(), 1300); setTimeout(() => SND.fold(), 2200); return setTimeout(() => SND.collect(), 2800); }
      if (a === "vmute") { voiceMuted = !voiceMuted; store.set("poker:vmute", voiceMuted ? "1" : "0"); applyVoiceVolume(); return updateDrawer(true); }
      if (a === "avatar") return pickAvatar();
      if (a === "enablePush") { await subscribePush(true); return updateDrawer(true); }
      if (a === "install") return doInstall();
      if (a === "installHelp") return showInstallHelp();
      if (a === "reload") return hardReload();
      if (a === "sitBack") return await post("sit", { mode: "back" });
      if (a === "sitHand") return await post("sit", { mode: "hand" });
      if (a === "sitOut") return await post("sit", { mode: "out" });
      if (a === "evRebuy") { store.set("poker:rebuy:" + S.code, b.dataset.v); return updateDrawer(true); }
      if (a === "muteP") { await post("mute", { playerId: b.dataset.id }); return toast("Microfonul a fost oprit."); }
      if (await eventAction(a, b)) return;
      if (await practiceAction(a, b)) return;
      if (await inviteAction(a, b)) return;
      if (a === "home") return goHome();
      if (a === "invOne") { await post("invite", { name: b.dataset.name }); return toast(`Invitație trimisă lui ${b.dataset.name}.`); }
      if (await adminActions(a, b)) { if (a === "adminMenu" || a === "fscore") closeDrawer(); return; }
      if (a === "official") return openOfficial();
      if (a === "leave") { if (confirmed("leave", b)) await leave(); return; }
      if (a === "pause") return await post("pause");
      if (a === "stop") { if (confirmed("stop", b)) { await post("stop"); toast("Jocul a fost încheiat."); closeDrawer(); } return; }
      if (a === "restart") { if (confirmed("restart", b)) { await post("restart"); toast("Jocul a fost reînceput."); } return; }
      if (a === "addbot") return await post("bot");
      if (a === "removebots") return await post("removebots");
      if (a === "abort") { if (confirmed("abort", b)) { await post("abort"); closeDrawer(); } return; }
      if (a === "kick") { if (confirmed("kick" + b.dataset.id, b, "Sigur?")) await post("kick", { playerId: b.dataset.id }); return; }
      if (a === "makehost") return await post("makehost", { playerId: b.dataset.id });
      if (a === "setchips") {
        const inp = drawer.querySelector(`input[data-chips="${b.dataset.id}"]`);
        await post("setchips", { playerId: b.dataset.id, chips: Number(inp && inp.value) });
        if (inp) inp.value = ""; toast("Fisele au fost modificate.");
        return;
      }
    } catch (err) { toast(err.message); }
  }
  function handsHtml() {
    const list = (S.handLog || []).slice().reverse();
    if (!list.length) return `<p class="hint">Aici apar mâinile jucate: cărțile de pe masă, cărțile arătate și cine a câștigat.</p>`;
    return `<p class="hint">Cărțile apar doar dacă au fost arătate. Cine câștigă fără să i se plătească pariul poate să nu le arate.</p>` + list.map(x => `<div class="handrec">
      <div class="hr-top"><b>Mâna #${x.id}</b><span class="muted">Jocul ${x.gameNo} · ${fmt(x.blinds.sb)}/${fmt(x.blinds.bb)}</span></div>
      <div class="hr-board">${x.board.length ? x.board.map(c => card(c, "sm")).join("") : '<span class="muted">fără flop</span>'}</div>
      <div class="hr-pl">${x.players.map(p => `<div class="hr-row ${p.won ? "won" : ""}"><span class="nm">${esc(p.name)}</span><span class="cs">${p.cards ? p.cards.map(c => card(c, "sm")).join("") : `<span class="muted">${p.folded ? "pas" : "nearătate"}</span>`}</span><span class="num">${p.won ? "+" + fmt(p.won - p.put) : (p.put ? "−" + fmt(p.put) : "")}</span></div>`).join("")}</div>
      <div class="hr-msg">${x.msgs.map(esc).join("<br>")}</div></div>`).join("");
  }
  function updateDrawer(force) {
    if (!drawer || !S) return;
    const tabs = [["chat", "Chat"], ["score", "Punctaj"], ["hands", "Mâini"], ["log", "Jurnal"], ["me", "Eu"]];
    if (S.isHost && screen === "table") tabs.push(["host", "Gazdă"]);
    if (!tabs.some(t => t[0] === drawerTab)) drawerTab = "chat";
    patch("dTabs", tabs.map(([k, l]) => `<button data-t="${k}" class="${k === drawerTab ? "on" : ""}">${l}</button>`).join(""), drawer);
    drawer.querySelector("#chatForm").hidden = drawerTab !== "chat";
    const body = drawer.querySelector("#dBody");
    let html = "";
    if (drawerTab === "chat") html = S.chat.length ? S.chat.map(c => `<div class="msg"><b>${esc(c.from)}:</b> ${esc(c.m)}</div>`).join("") : `<p class="hint">Niciun mesaj încă.</p>`;
    else if (drawerTab === "score") html = scoreHtml();
    else if (drawerTab === "hands") html = handsHtml();
    else if (drawerTab === "log") html = S.log.map(l => `<div class="lg">${esc(l.m)}</div>`).join("");
    else if (drawerTab === "me") {
      html = `<div class="hostbox"><h3 class="sub">Sunet</h3>
        <label class="f">Volum <span id="volLbl">${Math.round(volume * 100)}%</span><input type="range" id="volRange" min="0" max="100" value="${Math.round(volume * 100)}"></label>
        <label class="f">Volum voci (microfon) <span id="vvolLbl">${Math.round(voiceVol * 100)}%</span><input type="range" id="vvolRange" min="0" max="100" value="${Math.round(voiceVol * 100)}"></label>
        <div class="share"><button class="btn" data-act="vmute">${voiceMuted ? "🔇 Vocile sunt oprite · Pornește" : "🗣 Vocile se aud · Oprește"}</button></div>
        <div class="share"><button class="btn" data-act="mute">${muted ? "🔇 Sunetul e oprit · Pornește" : "🔊 Sunetul e pornit · Oprește"}</button><button class="btn" data-act="testSound">Testează</button></div>
        <h3 class="sub">Notificări</h3>${notifHtml()}
        <h3 class="sub">Aplicația</h3>${appHtml()}
        <h3 class="sub">Poza ta</h3><div class="share">${avatar(S.players.find(p => p.me), "lg")}<button class="btn" data-act="avatar">Alege o poză</button></div>
        <h3 class="sub">Joc</h3><div class="share">${(() => { const me = S.players.find(p => p.me); return me.sitOut || me.spectator ? `<button class="btn primary" data-act="sitBack">▶ Revin în joc</button>` : `<button class="btn" data-act="sitHand">Stau o mână</button><button class="btn" data-act="sitOut">Stau deoparte</button>`; })()}</div>
        ${S.friendsRoom ? `<h3 class="sub">Poker Friends</h3><button class="btn" data-act="fscore">📊 Punctaj Poker Friends</button>` : ""}
        <h3 class="sub">Ecranul principal</h3><button class="btn primary" data-act="home">🏠 Home</button>
        ${S.practice ? `<h3 class="sub">Poker Training</h3><p class="hint">${PRACTICE_INFO}</p></div>` : `
        <h3 class="sub">Masa</h3><p class="hint">${esc(roomTitle())}. Cu linkul tău personal revii oricând la locul tău.</p>
        <button class="btn" data-act="leave" data-label="Ieși de la masă">Ieși de la masă</button>
        <p class="hint">Dacă ieși în timpul unei mâini, cărțile tale se aruncă și pleci când se termină mâna.</p></div>`}`;
    } else if (drawerTab === "host" && S.practice) {
      const bots = S.players.filter(p => p.bot).length;
      html = `<div class="hostbox">
        <div class="share"><button class="btn" data-act="pause">${S.paused ? "▶ Continuă jocul" : "⏸ Pune pauză"}</button></div>
        <div class="share"><button class="btn primary" data-act="practiceStart" data-label="🔄 Începe din nou">🔄 Începe din nou</button><button class="btn red" data-act="practiceClose" data-label="⏹ Închide jocul">⏹ Închide jocul</button></div>
        <p class="hint">„Începe din nou” împarte din nou câte 50.000 de fise tuturor. „Închide jocul” te duce la masa ta, unde adaugi sau scoți boți.</p>
        <h3 class="sub">Boți (${bots} / 7)</h3>
        <div class="share"><button class="btn small" data-act="addbot" ${bots >= 7 ? "disabled" : ""}>+ Adaugă un bot</button>${bots ? `<button class="btn small" data-act="removebots">Scoate boții</button>` : ""}</div>
        <p class="hint">Un bot nou intră de la mâna următoare.</p>
        <h3 class="sub">Reguli fixe</h3><p class="hint">${PRACTICE_INFO}</p>
        <button class="btn" data-act="home">🏠 Home</button></div>`;
    } else if (drawerTab === "host") {
      html = `<div class="hostbox">
        <div class="share"><button class="btn" data-act="pause">${S.paused ? "▶ Continuă jocul" : "⏸ Pune pauză"}</button></div>
        <div class="share"><button class="btn primary" data-act="stop" data-label="🏁 Joc încheiat">🏁 Joc încheiat</button><button class="btn red" data-act="restart" data-label="Reîncepe de la zero">Reîncepe de la zero</button></div>
        <button class="btn" data-act="abort" data-label="⏹ Oprește (fără rezultat, fără bani)">⏹ Oprește (fără rezultat, fără bani)</button>
        <p class="hint">🏁 „Joc încheiat” face clasamentul după fise${S.tableRoom ? " și trece banii în conturi" : ""}. „Reîncepe” anulează jocul și împarte din nou fisele. „⏹ Oprește” închide jocul fără rezultat și fără bani.</p>
        ${invitePanelHtml()}
        ${(() => { const fx = S.mainRoom ? "turneu" : (S.simpleRoom || S.friendsRoom) ? "simplu" : null, t = fx || evType; return `<h3 class="sub">${t === "turneu" ? "Turneu nou" : "Joc nou"}</h3>
        <div class="chooser">
          ${fx ? "" : `<div class="seg2"><button class="${t === "simplu" ? "on" : ""}" data-act="evType" data-v="simplu">Joc simplu</button><button class="${t === "turneu" ? "on" : ""}" data-act="evType" data-v="turneu">Turneu</button></div>`}
          ${t === "turneu" ? `<label class="f">Câte jocuri are turneul<input class="t num" type="number" id="evGames" min="1" max="50" value="${evGames}"></label><label class="switch"><input type="checkbox" id="evScoring" ${evScoring ? "checked" : ""}> Cu punctaj</label>` : (S.simpleRoom || S.friendsRoom ? rebuySeg() : "")}
          <button class="btn primary" data-act="newEventNow" data-label="Pornește acum">Pornește acum</button>
          <p class="hint">Jocul în curs se oprește fără rezultat și începe imediat ${t === "turneu" ? "un turneu nou" : "un joc nou"}.</p></div>`; })()}
        ${S.money && S.money.fee ? "" : `<div class="share"><button class="btn small" data-act="addbot">+ Bot</button>${S.players.some(p => p.bot) ? `<button class="btn small" data-act="removebots">Scoate boții</button>` : ""}</div>`}
        <div class="share"><button class="btn" data-act="home">🏠 Home</button></div>
        <h3 class="sub">Jucători</h3><div class="plist">${S.players.map(p => `<div class="pl col"><div class="pl-top"><span class="dot ${p.connected ? "on" : ""}"></span><span class="nm">${esc(p.name)}</span><span class="num muted">${p.out ? "eliminat" : fmt(p.chips)}</span></div>
          <div class="share"><input class="t num mini2" type="number" inputmode="numeric" min="0" placeholder="fise noi" data-chips="${p.id}"><button class="btn small" data-act="setchips" data-id="${p.id}">Setează fisele</button>${p.me || p.bot ? "" : `<button class="btn small" data-act="muteP" data-id="${p.id}">🔇${p.talking ? " 🎤" : ""}</button>`}${p.me ? "" : `<button class="btn small" data-act="kick" data-id="${p.id}" data-label="Scoate">Scoate</button>`}</div></div>`).join("")}</div>
        <h3 class="sub">Setările mesei</h3><div id="hostSettings">${settingsForm(true)}</div></div>`;
    }
    if (force || body._html !== html) {
      const a = document.activeElement;
      if (!force && a && body.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) return;
      const keepScroll = drawerTab !== "chat" && drawerTab !== "log" && drawerTab !== "hands";
      const openDet = [...body.querySelectorAll("details.evbox")].map(d => d.open);
      const st = body.scrollTop;
      const typed = {}; body.querySelectorAll("input[data-chips]").forEach(i => { if (i.value) typed[i.dataset.chips] = i.value; });
      body._html = html; body.innerHTML = html;
      Object.entries(typed).forEach(([id, v]) => { const i = body.querySelector(`input[data-chips="${id}"]`); if (i) i.value = v; });
      if (drawerTab === "score" && openDet.length) body.querySelectorAll("details.evbox").forEach((d, i) => { if (openDet[i] !== undefined) d.open = openDet[i]; });
      body.scrollTop = keepScroll ? st : (drawerTab === "hands" ? (force ? 0 : st) : body.scrollHeight);
    }
    if (drawerTab === "chat") seenChat = S.chat.length;
  }

  // numărători locale între actualizări + ascunderea emoji-urilor
  setInterval(() => {
    if (!S || screen !== "table") return;
    const el = Date.now() - (S._at || Date.now());
    const clock = document.getElementById("tbClock");
    if (clock) { const t = clockText(S.paused ? 0 : el); clock.textContent = t; clock._html = t; }
    const bc = document.getElementById("breakClock"); if (bc && S.onBreak) bc.textContent = mmss(S.breakLeftMs - el);
    if (!S.paused) {
      const bar = document.querySelector(".seat.turn .timer i");
      if (bar && S.hand) {
        const left = Math.max(0, S.hand.turnLeftMs - el);
        bar.style.width = Math.round(100 * left / S.hand.turnTotalMs) + "%";
        bar.classList.toggle("low", left < 6000);
        if (S.actions && left > 0 && left <= 10000) {
          const secs = Math.ceil(left / 1000);
          if (!urgentShown) { urgentShown = true; SND.alarm(); vib([400, 100, 400, 100, 400]); }
          else if (Math.floor(left / 1000) !== Math.floor((left + 500) / 1000)) { SND.tick(); if (secs <= 5) vib(120); }
          setUrgent(true, secs);
        } else if (!S.actions) setUrgent(false);
      }
    }
    document.querySelectorAll(".emo, .bubble").forEach(x => { if (Date.now() > +x.dataset.until) x.remove(); });
  }, 500);

  // ---------- pornire ----------
  if (idLinkUrl) { history.replaceState(null, "", "/"); renderHub(); }
  else if (urlCode && store.get("poker:" + urlCode)) {
    code = urlCode;
    token = store.get("poker:" + urlCode);
    post("join", { code: urlCode, token })
      .then(r => enter(r.code, r.token))
      .catch(err => {
        const d = (err && err.data) || {};
        if (d.needApproval) return waitApproval();
        if (d.blocked) return blockedOut(err.message);
        if (d.notInvited) return goHome();
        store.del("poker:" + urlCode); code = null; token = null;
        if (store.get(IDK)) { history.replaceState(null, "", "/"); renderHub(); return toast(err && err.message || "Masa nu mai există."); }
        renderHome(err && err.message);
      });
  } else if (store.get(IDK) && location.pathname !== "/acces") {
    if (location.pathname !== "/" && location.pathname !== "/punctaj") history.replaceState(null, "", "/");
    renderHub();
    if (location.pathname === "/punctaj") openOfficial();
  } else {
    renderHome();
    if (location.pathname === "/punctaj") openOfficial();
    if (location.pathname === "/acces") window.PokerAdmin.askAccess({ toast });
  }
})();
