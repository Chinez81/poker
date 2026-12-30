// ⏱ TIMER: ceasul pentru jocul live (turneu sau mini turneu). Îl văd toți cei cu acces;
// sună doar la cine „ține ceasul” (bifa se mută la cine apasă). Ceasul merge pe server.
window.PokerTimer = (() => {
  const fmt = n => Number(n).toLocaleString("ro-RO");
  let meFn = () => "", api = null, toast = () => {}, notif = null, root = null, st = null, off = 0, raf = null, wake = null, lastAlarm = false, localAlarm = false, onHome = null;

  // ---------- sunetul alarmei (fișier audio generat aici: merge și cu butonul de silențios pe iPhone) ----------
  let audio = null;
  function makeBeep() {
    const rate = 22050, secs = 1.2, n = Math.floor(rate * secs), data = new Int16Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / rate, on = (t % 0.3) < 0.18 && t < 0.9; // trei bipuri, apoi liniște
      const f = (Math.floor(t / 0.3) % 2) ? 1320 : 990;
      data[i] = on ? Math.round(Math.sign(Math.sin(2 * Math.PI * f * t)) * 0.55 * 32767) : 0; // ton tare, ca un ceas deșteptător
    }
    const buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVE"); w(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, n * 2, true);
    new Int16Array(buf, 44).set(data);
    return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
  }
  function unlockAudio() {
    if (audio) return;
    try { audio = new Audio(makeBeep()); audio.loop = true; audio.volume = 1; audio.muted = true; audio.play().then(() => { audio.pause(); audio.muted = false; audio.currentTime = 0; }).catch(() => { audio.muted = false; }); } catch (_) { audio = null; }
  }
  let vibT = null;
  function alarmOn() {
    if (audio) { audio.currentTime = 0; audio.play().catch(() => {}); }
    clearInterval(vibT); const vb = () => { try { navigator.vibrate && navigator.vibrate([600, 200, 600, 200, 600]); } catch (_) {} }; vb(); vibT = setInterval(vb, 2500);
  }
  function alarmOff() {
    if (audio) { try { audio.pause(); audio.currentTime = 0; } catch (_) {} }
    clearInterval(vibT); vibT = null; try { navigator.vibrate && navigator.vibrate(0); } catch (_) {}
    closeNotifs();
  }
  async function closeNotifs() {
    try { const reg = await navigator.serviceWorker.ready; (await reg.getNotifications()).forEach(n => { if (String(n.tag || "").startsWith("timer")) n.close(); }); } catch (_) {}
  }

  // ---------- ecranul aprins cât timp e deschis timerul ----------
  async function keepAwake() {
    if (!root || document.visibilityState !== "visible" || !("wakeLock" in navigator)) return;
    try { if (!wake) { wake = await navigator.wakeLock.request("screen"); wake.addEventListener("release", () => { wake = null; }); } } catch (_) {}
  }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { keepAwake(); if (api && st) refresh(); } });

  // ---------- starea ----------
  const leftMs = () => !st ? 0 : st.running ? Math.max(0, st.endsAt - (Date.now() + off)) : st.leftMs;
  const mmss = ms => { const s = Math.ceil(ms / 1000), m = Math.floor(s / 60); return String(m).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0"); };
  const alarmNow = () => !!st && (st.alarm || localAlarm);
  const isHolder = () => !!st && !!meFn() && st.holder === meFn();
  const ringNow = () => alarmNow() && isHolder();
  // comenzile pleacă pe rând; ecranul se schimbă imediat (fără să aștepte serverul)
  let q = Promise.resolve(), inflight = 0, stash = null, lastHtml = "";
  function update(v, fromCmd) {
    if (!v) return;
    if (inflight > 0 && !fromCmd) { stash = v; return; } // o comandă e pe drum: nu stricăm ce s-a schimbat deja pe ecran
    st = v; off = v.serverNow - Date.now(); localAlarm = false;
    const a = ringNow(); // sună doar la cine ține ceasul
    if (a && !lastAlarm) { alarmOn(); if (!root) open(); }
    if (!a && lastAlarm) alarmOff();
    if (!a) closeNotifs();
    lastAlarm = a;
    if (root) draw();
  }
  async function refresh() { try { const r = await api("get"); update(r.timer, inflight > 0); } catch (_) {} }
  const lvlBlinds = l => l >= 30 ? null : [st.step * (l + 1), st.step * 2 * (l + 1)];
  function optimistic(op, extra) {
    if (!st) return;
    const now = Date.now() + off, full = st.min * 60000;
    const startLvl = l => { st.level = Math.max(0, Math.min(30, l)); st.free = st.level >= 30; st.running = true; st.endsAt = now + full; st.leftMs = full; st.alarm = false; localAlarm = false; };
    switch (op) {
      case "start": if (!st.running && !st.alarm) { st.running = true; st.endsAt = now + (st.leftMs || full); } break;
      case "pause": if (st.running) { st.leftMs = Math.max(0, st.endsAt - now); st.running = false; } break;
      case "next": startLvl(st.level >= 30 ? 30 : st.level + 1); break;
      case "prev": startLvl(st.level - 1); break;
      case "fwd": startLvl(st.level + 1); break;
      case "reset": startLvl(st.level); break;
      case "free": startLvl(30); break;
      case "stop": if (st.running) st.leftMs = Math.max(0, st.endsAt - now); st.running = false; st.alarm = false; localAlarm = false; if (!(st.leftMs > 0)) st.leftMs = full; break;
      case "newgame": st.level = 0; st.free = false; st.running = false; st.alarm = false; localAlarm = false; st.leftMs = full; break;
      case "hold": st.holder = meFn(); break;
      case "cfg":
        if (extra.step) st.step = extra.step;
        if (extra.min) { st.min = extra.min; if (!st.running && !st.alarm) st.leftMs = extra.min * 60000; }
        break;
    }
    st.blinds = lvlBlinds(st.level); st.next = st.level >= 30 ? null : st.level + 1 >= 30 ? "free" : lvlBlinds(st.level + 1);
    const a = ringNow(); if (!a && lastAlarm) { alarmOff(); lastAlarm = false; }
    draw();
  }
  function cmd(op, extra) {
    unlockAudio();
    optimistic(op, extra || {});
    inflight++;
    q = q.then(() => api(op, extra)).then(r => { inflight--; if (inflight === 0) { stash = null; update(r.timer, true); } })
      .catch(e => { inflight--; toast(e.message); if (inflight === 0) { stash = null; refresh(); } });
  }

  // ---------- desenul ----------
  function draw() {
    if (!root || !st) return;
    const free = st.free, a = alarmNow(), mine = isHolder();
    root.classList.toggle("alarm", a);
    const b = st.blinds, nx = st.next;
    const holderBar = mine ? `<div class="tm-holder me">🔔 Tu ții ceasul: alarma sună la tine</div>`
      : `<div class="tm-holder">🔔 Ceasul îl ține: <b>${esc(st.holder)}</b></div><button class="tm-hold" data-op="hold">🔔 Eu țin ceasul (să sune la mine)</button>`;
    const stopBtn = `<button class="tm-stop" data-stop>⏹ OPREȘTE CEASUL</button>`;
    const html = `
      ${holderBar}
      <div class="tm-lvl">${free ? "⏱ CEAS LIBER" : `NIVELUL ${st.level + 1} <small>din 30</small>`}</div>
      <div class="tm-blinds num">${free ? "<span class='tm-free'>fără blinduri</span>" : `${fmt(b[0])} <i>/</i> ${fmt(b[1])}`}</div>
      <div class="tm-time num" id="tmTime"></div>
      <div class="tm-state">${a ? (mine ? "⏰ TIMPUL A EXPIRAT · apasă NEXT" : `⏰ TIMPUL A EXPIRAT · sună la ${esc(st.holder)}`) : st.running ? "▶ merge" : "⏸ oprit"}</div>
      <div class="tm-next">${free ? "Ceas liber: NEXT sau RESET îl pornesc din nou." : nx === "free" ? "Urmează: ⏱ ceas liber" : `Urmează: <b>${fmt(nx[0])} / ${fmt(nx[1])}</b>`}</div>
      ${mine ? `<div class="tm-row"><button class="tm-b" data-op="prev" ${st.level <= 0 ? "disabled" : ""} aria-label="Nivelul anterior">◀</button>
        ${st.running ? `<button class="tm-b tm-play" data-op="pause">⏸ Pauză</button>` : `<button class="tm-b tm-play on" data-op="start" ${a ? "disabled" : ""}>▶ Pornește</button>`}
        <button class="tm-b" data-op="fwd" ${free ? "disabled" : ""} aria-label="Nivelul următor">▶</button></div>
      <button class="tm-nextbtn" data-op="next">⏭ NEXT</button>
      <button class="tm-reset" data-op="reset">↺ RESET <small>(nivelul acesta de la ${fmtMin(st.min)})</small></button>
      <div class="tm-row two"><button class="tm-b" data-op="free">⏱ Ceas liber</button><button class="tm-b" data-op="newgame">🔄 Joc nou</button></div>` : ""}
      ${stopBtn}
      ${mine ? `<div class="tm-set">
        <div class="tm-seg"><button class="${st.step === 500 ? "on" : ""}" data-step="500">500 / 1.000</button><button class="${st.step === 1000 ? "on" : ""}" data-step="1000">1.000 / 2.000</button></div>
        <div class="tm-min"><span>Minute pe nivel</span><button class="tm-b sm" data-min="-1">−</button><b class="num">${fmtMin(st.min)}</b><button class="tm-b sm" data-min="1">+</button></div>
        ${notifHint()}
      </div>` : `<p class="tm-hint">Vezi ceasul. Comenzile le are cine ține ceasul; dacă vrei să le preiei, apasă „🔔 Eu țin ceasul”.</p>`}
      <button class="tm-b wide tm-test" data-test id="tmTest">🔔 Test notificare (vine peste 10 secunde)</button>`;
    const body = root.querySelector(".tm-body");
    if (html !== lastHtml) { body.innerHTML = html; lastHtml = html; } // nu refacem butoanele dacă nu s-a schimbat nimic
    const te = body.querySelector("#tmTime"); if (te) te.textContent = mmss(leftMs());
    testTick();
  }
  const fmtMin = m => (Number.isInteger(m) ? m : String(m).replace(".", ",")) + " min";
  function notifHint() {
    const s = notif ? notif.state() : "unsupported";
    if (s === "granted") return `<p class="tm-hint">🔔 Notificările sunt pornite: dacă ecranul se stinge, primești notificare cu 5 secunde înainte, la final și apoi la fiecare 3 secunde până apeși NEXT. Cel mai sigur: lasă aplicația deschisă aici, ecranul nu se stinge.</p>`;
    if (s === "ios-home") return `<p class="tm-hint">🔔 Pe iPhone, notificările merg doar din aplicația de pe ecranul principal (Safari → Partajează → Adaugă pe ecranul principal). Până atunci, lasă timerul deschis: ecranul nu se stinge.</p>`;
    if (s === "default") return `<button class="tm-b wide" data-notif>🔔 Pornește notificările (pentru ecranul stins)</button>`;
    return `<p class="tm-hint">Notificările nu sunt permise pe acest telefon. Lasă timerul deschis: ecranul nu se stinge și alarma sună până apeși NEXT.</p>`;
  }
  // mini-ceasul testului: arată că s-a primit comanda și cât mai e până vine notificarea
  let testAt = 0, testDone = 0;
  function testTick() {
    const b = root && root.querySelector("#tmTest"); if (!b) return;
    const now = Date.now();
    if (testAt && now < testAt) { b.disabled = true; b.classList.add("on"); b.textContent = `✅ Comanda primită · notificarea vine în ${Math.ceil((testAt - now) / 1000)} s`; return; }
    if (testAt && now >= testAt) { testAt = 0; testDone = now + 6000; }
    if (testDone && now < testDone) { b.disabled = true; b.classList.add("on"); b.textContent = "📨 Notificarea a fost trimisă: verifică telefonul"; return; }
    testDone = 0; b.disabled = false; b.classList.remove("on"); b.textContent = "🔔 Test notificare (vine peste 10 secunde)";
  }
  function tick() {
    raf = null; if (!root) return;
    testTick();
    const el = root.querySelector("#tmTime");
    if (st && el) {
      const ms = leftMs(); el.textContent = mmss(ms);
      if (st.running && ms <= 0 && !localAlarm && !st.alarm) { localAlarm = true; if (isHolder()) { lastAlarm = true; alarmOn(); } draw(); setTimeout(refresh, 900); }
      el.classList.toggle("low", st.running && ms <= 5000);
    }
    raf = setTimeout(tick, 200);
  }
  function open() {
    if (root) return;
    root = document.createElement("div"); root.className = "tmr"; lastHtml = "";
    root.innerHTML = `<div class="tm-head"><div class="tm-title">⏱ TIMER</div><button class="iconbtn" data-home aria-label="Home">🏠</button><button class="iconbtn" data-x aria-label="Închide">✕</button></div><div class="tm-body"><p class="hint">Se încarcă…</p></div>`;
    document.body.appendChild(root);
    root.onclick = async e => {
      unlockAudio();
      if (e.target.closest("[data-x]")) return close();
      if (e.target.closest("[data-home]")) { close(); return onHome && onHome(); }
      const b = e.target.closest("button"); if (!b || b.disabled) return;
      if (b.hasAttribute("data-stop")) { if (await confirm2("⏹ Oprește ceasul", "Sigur oprești ceasul? Se opresc ceasul, alarma și notificările la toată lumea. Ceasul rămâne la nivelul la care era: îl pornești din nou cu ▶.")) cmd("stop"); return; }
      if (b.dataset.op) {
        if (b.dataset.op === "newgame" && !(await confirm2("🔄 Joc nou", "Timerul o ia de la nivelul 1 (oprit, de la început)."))) return;
        return cmd(b.dataset.op);
      }
      if (b.dataset.step) return cmd("cfg", { step: Number(b.dataset.step) });
      if (b.dataset.min) { const m = Math.max(1, Math.min(120, (st ? st.min : 6) + Number(b.dataset.min))); return cmd("cfg", { min: m }); }
      if (b.hasAttribute("data-notif")) { if (notif) await notif.ask(); lastHtml = ""; return draw(); }
      if (b.hasAttribute("data-test")) {
        if (notif && notif.state() !== "granted") { if (notif.state() === "default") await notif.ask(); if (notif.state() !== "granted") { lastHtml = ""; draw(); return toast("Pornește întâi notificările pe acest telefon."); } }
        if (testAt || testDone) return; // un singur test o dată; pentru încă unul apeși din nou după ce se termină
        testAt = Date.now() + 10000; testTick();
        try { await api("test"); toast("🔔 Stinge ecranul acum: notificarea vine în 10 secunde."); } catch (e) { testAt = 0; testTick(); toast(e.message); }
        return;
      }
    };
    keepAwake(); refresh(); if (st) draw(); tick();
  }
  function close() {
    if (!root) return;
    if (ringNow()) { toast("Alarma sună încă: apasă NEXT, RESET sau ⏹ OPREȘTE CEASUL."); return; }
    root.remove(); root = null; clearTimeout(raf); raf = null;
    if (wake) { try { wake.release(); } catch (_) {} wake = null; }
  }
  function confirm2(title, text) {
    return new Promise(res => {
      const m = document.createElement("div"); m.className = "modal tm-modal";
      m.innerHTML = `<div class="modal-box"><h3>${title}</h3><p class="hint">${text}</p><button class="btn primary wide" data-y>Da</button><button class="btn wide" data-n>Renunță</button></div>`;
      m.onclick = e => { if (e.target.closest("[data-y]")) { m.remove(); res(true); } else if (e.target === m || e.target.closest("[data-n]")) { m.remove(); res(false); } };
      document.body.appendChild(m);
    });
  }
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function init(o) { meFn = o.me || meFn; api = o.api; toast = o.toast || toast; notif = o.notif || null; onHome = o.home || null; }
  return { init, open, close, update, refresh, isOpen: () => !!root };
})();
