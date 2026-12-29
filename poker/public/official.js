"use strict";
// Punctajul oficial al turneului live: 20 de seri, prezență, penalizări, puncte, clasament, fondul finalei.
// Doar gazda completează și salvează; ceilalți văd în timp real.
window.Official = (() => {
  const TAXA = 50, LOC2 = 100, FOND = 50, PENAL = 50, JOCURI = 5, FOND_TINTA = 5000;
  const SERI_MIN = 20; // 20 de seri; după seara 20 gazda poate adăuga altele (➕ Adaugă seara)
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const lei = n => Number(n || 0).toLocaleString("ro-RO") + " lei";
  const nid = n => "s" + String(n).padStart(2, "0");
  const today = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  const fmtDate = s => s ? s.split("-").reverse().join(".") : "";
  const fmtTime = t => { if (!t) return ""; const d = new Date(t); return d.toLocaleDateString("ro-RO") + " " + d.toLocaleTimeString("ro-RO", { hour: "2-digit", minute: "2-digit" }); };

  let typedFn = null, printFn = null;
  let root = null, state = null, players = [], allPlayers = [], canWrite = false, saveFn = null, onToast = () => {}, lastGames = [], me = null, adminFn = null, confirmFn = null, liveInfo = null, archView = null;
  let canBase = false, arch = null; // canBase = gazda; arch = turneu din arhivă deschis (doar de văzut)
  const SERI = () => Math.max(SERI_MIN, Number(state && state.seri) || SERI_MIN);
  let dirty = false, saving = false, savedAt = null, storage = "", remotePending = null;
  let cur = 1, tab = "seara", game = 1;

  function setData(payload) {
    state = JSON.parse(JSON.stringify(payload.data || { players: [], nights: {} }));
    if (!state.nights) state.nights = {};
    allPlayers = (state.players || []).map(n => ({ id: n, name: n }));
    players = allPlayers;
    savedAt = payload.savedAt || null; storage = payload.storage || "";
    lastGames = payload.lastGames || lastGames || [];
    if (payload.me) me = payload.me;
    canWrite = canBase && !state.finished; // turneul încheiat nu se mai modifică
  }
  // cine apare într-o seară: jucătorii adăugați apar de la data adăugării; cei blocați nu mai apar (punctele rămân)
  function inNight(id, d) {
    const m = (state.meta || {})[id];
    const has = d && (((d.absent || {})[id]) || Object.values(d.pts || {}).some(g => g && Number.isFinite(g[id])));
    if (has) return true;
    if (!m) return true;
    const date = (d && d.date) || today();
    if (m.since && date < m.since) return false;
    return true;
  }
  // jucător blocat în seara respectivă: apare „BLOCAT”, fără puncte, fără taxă și fără penalizare
  let curD = null;
  function blockedIn(id, d) {
    d = d || curD;
    if (d && d.blk && d.blk[id]) return true;
    const m = (state.meta || {})[id]; if (!m || !(m.off || []).length) return false;
    const has = d && (((d.absent || {})[id]) || Object.values(d.pts || {}).some(g => g && Number.isFinite(g[id])));
    if (has) return false;
    const date = (d && d.date) || today();
    return (m.off || []).some(iv => date >= iv[0] && (!iv[1] || date < iv[1]));
  }
  function withNight(d, fn) { const keep = players, kd = curD; players = allPlayers.filter(p => inNight(p.id, d)); curD = d; try { return fn(); } finally { players = keep; curD = kd; } }
  const isOff = id => { const m = (state.meta || {})[id]; return !!(m && (m.off || []).some(iv => !iv[1])); };
  // starea unui jucător într-o seară: P = prezent, A = absent, B = blocat; penalizarea: la absent implicit DA, la blocat implicit NU
  const stOf = (id, d) => blockedIn(id, d) ? "B" : (d && (d.absent || {})[id]) ? "A" : "P";
  function penOf(id, d) { const s = stOf(id, d); if (s === "P") return false; const v = ((d && d.pen) || {})[id]; return s === "A" ? v !== false : v === true; }
  function night(n) {
    const id = nid(n);
    if (!state.nights[id]) state.nights[id] = { date: "", absent: {}, paid: {}, pts: {}, note: "" };
    const d = state.nights[id];
    d.absent = d.absent || {}; d.paid = d.paid || {}; d.pts = d.pts || {}; d.blk = d.blk || {}; d.pen = d.pen || {};
    return d;
  }
  const peek = n => state.nights[nid(n)];
  const hasData = n => { const d = peek(n); return !!d && (!!d.date || Object.values(d.pts || {}).some(g => Object.keys(g).length) || Object.values(d.absent || {}).some(Boolean)); };
  const presentIds = d => players.filter(p => !(d.absent || {})[p.id] && !blockedIn(p.id, d)).map(p => p.id);
  const nameOf = id => (allPlayers.find(p => p.id === id) || { name: id }).name;

  function gameInfo(d, g) {
    const pres = presentIds(d), gp = (d.pts || {})["g" + g] || {};
    const filled = pres.filter(id => Number.isFinite(gp[id]));
    const complete = pres.length >= 2 && filled.length === pres.length;
    let money = null, tie = false;
    if (complete) {
      const sorted = [...pres].sort((a, b) => gp[b] - gp[a]);
      tie = gp[sorted[0]] === gp[sorted[1]] || (sorted.length > 2 && gp[sorted[1]] === gp[sorted[2]]);
      const pot = pres.length * TAXA;
      money = { pot, w1: sorted[0], w2: sorted[1], l1: pot - LOC2 - FOND };
    }
    return { pres, gp, complete, money, tie, N: pres.length };
  }
  function nightSummary(n) {
    const d = peek(n) || { absent: {}, paid: {}, pts: {} };
    return withNight(d, () => nightSummary0(d, n));
  }
  function nightSummary0(d, n) {
    const pts = {}; allPlayers.forEach(p => pts[p.id] = { games: [], total: 0 });
    let taxe = 0, fond = 0, played = 0;
    for (let g = 1; g <= JOCURI; g++) {
      const gi = gameInfo(d, g);
      allPlayers.forEach(p => { const v = (d.absent || {})[p.id] || !players.includes(p) || blockedIn(p.id, d) ? null : gi.gp[p.id]; const ok = Number.isFinite(v); pts[p.id].games.push(ok ? v : null); if (ok) pts[p.id].total += v; });
      if (gi.complete) { taxe += gi.money.pot; fond += FOND; played++; }
    }
    const absIds = players.filter(p => stOf(p.id, d) === "A").map(p => p.id);
    const blkIds = players.filter(p => stOf(p.id, d) === "B").map(p => p.id);
    const penIds = absIds.concat(blkIds).filter(id => penOf(id, d));
    const penPaid = penIds.filter(id => (d.paid || {})[id]).length * PENAL;
    const penDue = penIds.filter(id => !(d.paid || {})[id]).length * PENAL;
    return { d, pts, taxe, fond, played, absIds, blkIds, penIds, penPaid, penDue };
  }
  function generalUpTo(n) {
    const tot = {}; allPlayers.forEach(p => tot[p.id] = 0);
    for (let i = 1; i <= n; i++) { const s = nightSummary(i); allPlayers.forEach(p => tot[p.id] += s.pts[p.id].total); }
    return tot;
  }
  function ranks(tot) {
    const ids = allPlayers.map(p => p.id).sort((a, b) => tot[b] - tot[a]);
    const r = {}; ids.forEach((id, i) => { r[id] = (i > 0 && tot[id] === tot[ids[i - 1]]) ? r[ids[i - 1]] : i + 1; });
    return { r, ids };
  }
  function lastNight() { let l = 0; for (let i = 1; i <= SERI(); i++) if (hasData(i)) l = i; return l; }

  // ---------- afișare ----------
  function render() {
    if (!root) return;
    const st = root.querySelector(".ofc-status");
    st.innerHTML = statusHtml();
    root.querySelectorAll(".ofc-tab").forEach(b => b.classList.toggle("on", b.dataset.otab === tab));
    const body = root.querySelector(".ofc-body");
    const y = body.scrollTop;
    if ((tab === "jucatori" || tab === "turneu") && (!canBase || arch)) tab = "clasament";
    body.innerHTML = bannerHtml() + (tab === "seara" ? viewNight() : tab === "clasament" ? viewStandings() : tab === "jucatori" ? viewPlayers() : tab === "turneu" ? viewTour() : tab === "conturi" ? viewAccounts() : viewMoney());
    body.scrollTop = y;
    renderSaveBar();
    const on = body.querySelector(".nchip.on"); if (on) on.scrollIntoView({ block: "nearest", inline: "center" });
  }
  // banner: turneu din arhivă / turneu încheiat
  function bannerHtml() {
    if (arch) return `<div class="arch-banner">📚 <b>ARHIVĂ</b> · turneu încheiat pe ${fmtTime(arch.at)}${arch.win ? ` · 🏆 ${esc(arch.win)}` : ""}<button class="btn small" data-oact="archExit">↩ Înapoi la turneul curent</button></div>`;
    if (state.finished) { const w = winner(); return `<div class="arch-banner fin">🏁 <b>TURNEU ÎNCHEIAT</b> pe ${fmtTime(state.finished.at)}${w ? ` · 🏆 câștigător: <b>${esc(w)}</b>` : ""}${canBase ? `<br><span class="hint">Pentru un turneu nou: tabul 🏁 Turneu → 🔄 Turneu nou.</span>` : ""}</div>`; }
    return "";
  }
  function winner() { const l = lastNight(); if (!l) return ""; const rk = ranks(generalUpTo(l)); return rk.ids[0] ? nameOf(rk.ids[0]) : ""; }
  function archEnter(i) {
    const a = (state.archive || [])[i]; if (!a) return;
    if (dirty) return onToast("Salvează întâi modificările.");
    const full = JSON.parse(JSON.stringify(a));
    arch = { keep: { state, players, allPlayers, canWrite, tab, cur, game, acctOpen }, at: a.at };
    state = { players: full.players || [], nights: full.nights || {}, meta: full.meta || {}, seri: full.seri || SERI_MIN, finished: { at: a.at }, archive: [] };
    allPlayers = state.players.map(n => ({ id: n, name: n })); players = allPlayers; canWrite = false;
    arch.win = winner(); tab = "clasament"; cur = lastNight() || 1; game = 1; acctOpen = null;
    render(); root.querySelector(".ofc-body").scrollTop = 0;
  }
  function archExit() {
    if (!arch) return;
    const k = arch.keep; arch = null;
    ({ state, players, allPlayers, canWrite, tab, cur, game, acctOpen } = k);
    if (arch && arch.pending) setData(arch.pending);
    if (k.pending) setData(k.pending);
    render();
  }
  function statusHtml() {
    if (saving) return "Se salvează…";
    if (dirty) return `<span class="red">Ai modificări nesalvate</span>`;
    let t = savedAt ? `Salvat ✓ ${fmtTime(savedAt)}` : "Nimic salvat încă";
    if (canWrite && storage === "memory") t += ` · <span class="red">salvarea pe GitHub nu e configurată</span>`;
    return t;
  }
  function renderSaveBar() {
    const bar = root.querySelector(".ofc-savebar");
    bar.hidden = !(canWrite && (dirty || saving));
    bar.innerHTML = `<span>${saving ? "Se salvează…" : "Ai modificări nesalvate"}</span>${remotePending ? `<button class="btn small" data-oact="discard">Renunță</button>` : ""}<button class="btn primary" data-oact="save" ${saving ? "disabled" : ""}>💾 Salvează</button>`;
    root.querySelector(".ofc-status").innerHTML = statusHtml();
  }
  function refreshComputed() { const d0 = peek(cur) || { date: "" }; return withNight(d0, refreshComputed0); }
  function refreshComputed0() {
    const s = nightSummary(cur), gi = gameInfo(s.d, game);
    const box = root.querySelector("#ofc-gamecalc"); if (box) box.innerHTML = gameCalc(gi);
    const tbl = root.querySelector("#ofc-score"); if (tbl) tbl.innerHTML = scoreTable(s);
    const m = root.querySelector("#ofc-money"); if (m) m.innerHTML = nightMoney(s);
    root.querySelectorAll(".gtab").forEach(b => { const g = +b.dataset.g; b.innerHTML = `J${g}${gameInfo(s.d, g).complete ? ' <span class="ck">✓</span>' : ""}`; });
  }
  function viewNight() { const d0 = peek(cur) || { date: "" }; return withNight(d0, viewNight0); }
  function viewNight0() {
    const s = nightSummary(cur), d = s.d, dis = canWrite ? "" : " disabled";
    let h = "";
    if (!canWrite) h += `<div class="ofc-ro">Vezi POKER LIVE. Doar organizatorul îl completează.</div>`;
    h += `<section class="panel"><h2>♠ Seara nr. ${cur}<span class="aside">din ${SERI()}</span></h2><div class="ofc-nights">`;
    for (let i = 1; i <= SERI(); i++) h += `<button class="nchip${i === cur ? " on" : ""}${hasData(i) ? " has" : ""}" data-oact="night" data-n="${i}">${i}</button>`;
    if (canWrite) h += `<button class="nchip addn" data-oact="addNight" aria-label="Adaugă o seară">➕</button>`;
    h += `</div><div class="ofc-rowf"><label for="ofc-date">Data serii</label>${canWrite ? `<input type="date" id="ofc-date" class="t" value="${esc(d.date || "")}">` : `<b>${d.date ? fmtDate(d.date) : "—"}</b>`}</div></section>`;
    h += `<section class="panel"><h2><span class="red">♥</span> Prezență și penalizări</h2><div class="plist">`;
    players.forEach(p => {
      const st = stOf(p.id, d), pen = penOf(p.id, d), pd = (d.paid || {})[p.id];
      h += `<div class="ofc-prow"><div class="nm">${esc(p.name)}</div>`;
      if (canWrite) h += `<div class="ofc-seg three"><button class="p${st === "P" ? " on" : ""}" data-oact="pres" data-id="${esc(p.id)}" data-v="p">P</button><button class="a${st === "A" ? " on" : ""}" data-oact="pres" data-id="${esc(p.id)}" data-v="a">A</button><button class="b${st === "B" ? " on" : ""}" data-oact="pres" data-id="${esc(p.id)}" data-v="b">🔒</button></div>`;
      else h += `<div class="tag ${st === "P" ? "" : st === "A" ? "red" : "blk"}">${st === "P" ? "Prezent" : st === "A" ? "Absent" : "🔒 Blocat"}</div>`;
      if (st !== "P") {
        h += `<div class="ofc-pen">`;
        if (canWrite) {
          h += `<button class="ofc-penyn${pen ? " on" : ""}" data-oact="pen" data-id="${esc(p.id)}">${st === "A" ? "Absent" : "Blocat"} ${pen ? "<b>cu penalizare 50 lei</b>" : "<b>fără penalizare</b>"} · schimbă</button>`;
          if (pen) { h += `<button class="ofc-pay${pd ? " done" : ""}" data-oact="pay" data-id="${esc(p.id)}">${pd ? "✓ Penalizare 50 lei achitată" : "Penalizare 50 lei — neachitată"}</button>`; if (pd) h += `<input type="date" class="t ofc-paydate" data-id="${esc(p.id)}" value="${esc(pd)}">`; }
        } else h += pen ? `<span class="tag ${pd ? "" : "red"}">${pd ? "Penalizare achitată · " + fmtDate(pd) : "Penalizare 50 lei neachitată"}</span>` : `<span class="tag muted">fără penalizare</span>`;
        h += `</div>`;
      }
      h += `</div>`;
    });
    h += `</div></section>`;
    const gi = gameInfo(d, game);
    h += `<section class="panel"><h2>♣ Punctele pe jocuri</h2><div class="gtabs">`;
    for (let g = 1; g <= JOCURI; g++) h += `<button class="gtab${g === game ? " on" : ""}" data-oact="game" data-g="${g}">J${g}${gameInfo(d, g).complete ? ' <span class="ck">✓</span>' : ""}</button>`;
    h += `</div><p class="hint">Locul 1 = 8 p, locul 2 = 7 p … Ultimul clasat primește 1 p + 1 p pentru fiecare jucător care lipsește (absent sau blocat).</p>`;
    if (canWrite && lastGames.length) h += `<div class="ofc-fill"><label class="f">📥 Completează J${game} din jocul de la masă<select class="t" id="ofc-fillsel">${lastGames.map((g, i) => `<option value="${i}">${esc(g.label)} · ${fmtTime(g.at)}</option>`).join("")}</select></label><button class="btn small primary" data-oact="fill">Completează</button></div><p class="hint">Punctele se propun din locurile ocupate la masă. Verifică-le, corectează dacă e nevoie, apoi apasă 💾 Salvează.</p>`;
    h += `<div class="ofc-pts">`;
    players.forEach(p => {
      if (blockedIn(p.id, d)) { h += `<div class="ofc-ptrow abs"><div class="nm">${esc(p.name)}</div><div class="absl">blocat</div></div>`; return; }
      if ((d.absent || {})[p.id]) { h += `<div class="ofc-ptrow abs"><div class="nm">${esc(p.name)}</div><div class="absl">absent</div></div>`; return; }
      const v = gi.gp[p.id];
      h += `<div class="ofc-ptrow"><label class="nm">${esc(p.name)}</label><input class="t ofc-pt num" data-id="${esc(p.id)}" type="number" inputmode="numeric" min="0" max="99" placeholder="–" value="${Number.isFinite(v) ? v : ""}"${dis}></div>`;
    });
    h += `</div><div id="ofc-gamecalc">${gameCalc(gi)}</div></section>`;
    h += `<section class="panel"><h2><span class="red">♦</span> Punctajul serii</h2><div id="ofc-score">${scoreTable(s)}</div></section>`;
    h += `<section class="panel"><h2>♠ Fondul finalei</h2><div id="ofc-money">${nightMoney(s)}</div></section>`;
    h += `<section class="panel"><h2><span class="red">♥</span> Observații</h2>${canWrite ? `<textarea id="ofc-note" class="t" rows="3" placeholder="Notițe despre seara ${cur}…">${esc(d.note || "")}</textarea>` : `<p class="hint">${d.note ? esc(d.note).replace(/\n/g, "<br>") : "Nicio observație."}</p>`}</section>`;
    return h;
  }
  function gameCalc(gi) {
    if (gi.N < 2) return `<p class="hint">Sunt prea puțini jucători prezenți pentru un joc.</p>`;
    if (!gi.complete) return `<p class="hint">Pot: ${gi.N} jucători × 50 lei = <b>${lei(gi.N * TAXA)}</b>. Locul 2 ia 100 lei, 50 lei merg în fondul finalei, iar locul 1 ia <b>${lei(gi.N * TAXA - 150)}</b>.</p>`;
    const m = gi.money;
    let h = gi.tie ? `<p class="err">Doi jucători au același punctaj pe primele locuri. Verifică punctele.</p>` : "";
    return h + `<div class="ofc-payout"><div class="po g"><div class="l">Locul 1</div><div class="v num">${lei(m.l1)}</div><div class="w">${esc(nameOf(m.w1))}</div></div>
      <div class="po"><div class="l">Locul 2</div><div class="v num">${lei(LOC2)}</div><div class="w">${esc(nameOf(m.w2))}</div></div>
      <div class="po"><div class="l">Fond finală</div><div class="v num">${lei(FOND)}</div><div class="w">din ${lei(m.pot)}</div></div></div>`;
  }
  function scoreTable(s) {
    const gen = withNight(null, () => generalUpTo(cur)), rk = ranks(gen).r;
    let h = `<div class="tw"><table class="res"><thead><tr><th class="nm">Jucător</th>`;
    for (let g = 1; g <= JOCURI; g++) h += `<th>J${g}</th>`;
    h += `<th>Seară</th><th>General</th><th>Loc</th></tr></thead><tbody>`;
    players.forEach(p => {
      const ps = s.pts[p.id];
      h += `<tr><td class="nm">${esc(p.name)}</td>`;
      if (blockedIn(p.id, s.d)) h += `<td class="muted" colspan="5">🔒 blocat</td><td>0</td>`;
      else if ((s.d.absent || {})[p.id]) h += `<td class="muted" colspan="5">absent</td><td>0</td>`;
      else { ps.games.forEach(v => h += `<td>${v ?? "–"}</td>`); h += `<td class="red"><b>${ps.total}</b></td>`; }
      h += `<td class="pts">${gen[p.id]}</td><td><b>${rk[p.id]}</b></td></tr>`;
    });
    return h + `</tbody></table></div><p class="hint">General = totalul serilor până la seara ${cur} inclusiv. Loc = poziția în clasamentul general.</p>`;
  }
  function nightMoney(s) {
    return `<div class="tiles"><div class="tile"><div class="l">Din jocuri</div><div class="v num">${lei(s.fond)}</div><div class="s">50 lei × ${s.played} ${s.played === 1 ? "joc" : "jocuri"}</div></div>
      <div class="tile"><div class="l">Penalizări achitate</div><div class="v num">${lei(s.penPaid)}</div><div class="s">${s.penIds.length ? `${s.penIds.length} × 50 lei${s.penDue ? ` · <span class="red">${lei(s.penDue)} neachitați</span>` : " · toate achitate"}` : "nicio penalizare"}</div></div>
      <div class="tile big"><div class="l">Fond finală · seara ${cur}</div><div class="v num">${lei(s.fond + s.penPaid)}</div><div class="s">${lei(s.fond)} din jocuri + ${lei(s.penPaid)} penalizări</div></div></div>`;
  }
  function viewStandings() {
    const last = lastNight();
    if (!last) return `<div class="panel"><p class="hint">Clasamentul apare după ce se trec punctele primei seri.</p></div>` + archiveHtml();
    const tot = generalUpTo(last), { r, ids } = ranks(tot);
    const sums = []; for (let i = 1; i <= last; i++) sums.push(nightSummary(i));
    const dues = owed(last);
    let h = "";
    if (me && allPlayers.some(p => p.id === me)) {
      const o = dues[me], miss = sums.map((s, i) => ({ i: i + 1, date: s.d.date, st: s.absIds.includes(me) ? "A" : s.blkIds.includes(me) ? "B" : "" })).filter(x => x.st);
      h += `<section class="panel me-card ${o.due ? "owe" : "clear"}"><h2>👤 Situația ta<span class="aside">${esc(nameOf(me))}</span></h2>
        <div class="tiles"><div class="tile"><div class="l">Locul tău</div><div class="v num">${r[me]}</div><div class="s">${tot[me]} puncte</div></div>
        <div class="tile ${o.due ? "redt" : "okt"}"><div class="l">De achitat</div><div class="v num">${o.due ? lei(o.due) : "0 lei"}</div><div class="s">${o.due ? "🔴 penalizări neachitate" : "🟢 nimic de achitat"}</div></div>
        <div class="tile"><div class="l">Achitat</div><div class="v num">${lei(o.paid)}</div><div class="s">${miss.length ? `${miss.length} ${miss.length === 1 ? "seară lipsă" : "seri lipsă"}` : "nicio seară lipsă"}</div></div></div>
        ${miss.length ? `<p class="hint">Ai lipsit: ${miss.map(x => `seara ${x.i}${x.date ? " (" + fmtDate(x.date) + ")" : ""}${x.st === "B" ? " 🔒" : ""}`).join(", ")}</p>` : ""}</section>`;
    }
    h += `<section class="panel"><h2>♠ Clasament general<span class="aside">după seara ${last}</span></h2><div class="plist">`;
    ids.forEach(id => {
      const abs = sums.filter(s => s.absIds.includes(id)).length, blk = sums.filter(s => s.blkIds.includes(id)).length, o = dues[id];
      h += `<div class="ofc-rk${r[id] === 1 ? " p1" : ""}${id === me ? " mine" : ""}"><div class="pos"><span>Locul</span><b>${r[id]}</b></div><div class="nm">${esc(nameOf(id))}${isOff(id) ? ' <span class="tag muted">blocat</span>' : ""}<div class="hint">${abs ? abs + (abs === 1 ? " absență" : " absențe") : "nicio absență"}${blk ? ` · ${blk} ${blk === 1 ? "seară" : "seri"} blocat` : ""}</div><div class="owe ${o.due ? "r" : "g"}">${o.due ? `🔴 ${lei(o.due)} de achitat` : "🟢 nimic de achitat"}</div></div><div class="ptsv num">${tot[id]} <small>p</small></div></div>`;
    });
    h += `</div></section><section class="panel"><h2><span class="red">♥</span> Puncte pe seri</h2><div class="tw"><table class="res"><thead><tr><th>Loc</th><th class="nm">Jucător</th>`;
    for (let i = 1; i <= last; i++) h += `<th>S${i}</th>`;
    h += `<th>Total</th></tr></thead><tbody>`;
    ids.forEach(id => {
      h += `<tr><td><b>${r[id]}</b></td><td class="nm">${esc(nameOf(id))}</td>`;
      sums.forEach(s => h += s.absIds.includes(id) ? `<td class="muted">A</td>` : s.blkIds.includes(id) ? `<td class="muted">🔒</td>` : `<td>${s.pts[id].total}</td>`);
      h += `<td class="pts">${tot[id]}</td></tr>`;
    });
    h += `</tbody></table></div><p class="hint">A = absent (0 puncte). 🔒 = blocat (0 puncte). Penalizarea apare la „Fond finală”.</p></section>`;
    return h + archiveHtml();
  }
  // penalizări pe jucător: de achitat (roșu) și achitate
  // 💰 Conturi POKER LIVE: la fiecare joc complet, fiecare prezent plătește 50 lei; locul 1 ia potul minus 150 lei
  // (100 lei locul 2, 50 lei fondul finalei), locul 2 ia 100 lei. Penalizările (achitate sau nu) intră ca bani pierduți.
  let acctOpen = null;
  function accounts(last) {
    const A = {}; allPlayers.forEach(p => A[p.id] = { games: 0, w1: 0, w2: 0, won: 0, tax: 0, pen: 0, penDue: 0, nights: [] });
    for (let i = 1; i <= last; i++) {
      const d = peek(i); if (!d) continue;
      withNight(d, () => {
        const per = {};
        const one = id => per[id] = per[id] || { i, date: d.date, games: 0, w1: 0, w2: 0, won: 0, tax: 0, pen: 0 };
        for (let g = 1; g <= JOCURI; g++) {
          const gi = gameInfo(d, g); if (!gi.complete) continue;
          gi.pres.forEach(id => { if (!A[id]) return; const x = one(id); x.games++; x.tax += TAXA; });
          if (A[gi.money.w1]) { const x = one(gi.money.w1); x.w1++; x.won += gi.money.l1; }
          if (A[gi.money.w2]) { const x = one(gi.money.w2); x.w2++; x.won += LOC2; }
        }
        const s = nightSummary0(d, i);
        s.penIds.forEach(id => { if (!A[id]) return; const x = one(id); x.pen += PENAL; if (!(d.paid || {})[id]) A[id].penDue += PENAL; });
        Object.entries(per).forEach(([id, x]) => { const a = A[id]; a.games += x.games; a.w1 += x.w1; a.w2 += x.w2; a.won += x.won; a.tax += x.tax; a.pen += x.pen; x.net = x.won - x.tax - x.pen; a.nights.push(x); });
      });
    }
    Object.values(A).forEach(a => a.bal = a.won - a.tax - a.pen);
    return A;
  }
  const sgnN = n => `<b class="${n > 0 ? "pos" : n < 0 ? "neg" : ""}">${n > 0 ? "+" : ""}${Number(n || 0).toLocaleString("ro-RO")}</b>`;
  const sgn = n => `<b class="${n > 0 ? "pos" : n < 0 ? "neg" : ""}">${n > 0 ? "+" : ""}${lei(n)}</b>`;
  function acctCard(id, a, title) {
    return `<section class="panel me-acct ${a.bal > 0 ? "plus" : a.bal < 0 ? "minus" : ""}"><h2>${title}<span class="aside">${esc(nameOf(id))}</span></h2>
      <div class="bigbal">${sgn(a.bal)}</div>
      <p class="hint">${a.games} ${a.games === 1 ? "joc jucat" : "jocuri jucate"} · 🥇 locul 1 de ${a.w1} ori · 🥈 locul 2 de ${a.w2} ori</p>
      <div class="tiles"><div class="tile"><div class="l">Câștigat</div><div class="v num">${lei(a.won)}</div></div><div class="tile"><div class="l">Taxe plătite</div><div class="v num">${lei(a.tax)}</div><div class="s">50 lei × ${a.games}</div></div>
      <div class="tile"><div class="l">Penalizări</div><div class="v num">${lei(a.pen)}</div><div class="s">${a.penDue ? `<span class="red">${lei(a.penDue)} neachitați</span>` : "toate achitate"}</div></div></div></section>`;
  }
  function viewAccounts() {
    const last = lastNight();
    if (!last) return `<div class="panel"><p class="hint">Conturile apar după prima seară introdusă.</p></div>`;
    const A = accounts(last);
    let h = "";
    // tabelul complet, în ordinea din clasament
    const tot = generalUpTo(last), rk = ranks(tot);
    let sum = { games: 0, w1: 0, w2: 0, bal: 0 };
    h += `<section class="panel"><h2>📊 Tabel conturi<span class="aside">după seara ${last}</span></h2><div class="tw"><table class="res acct-t"><thead><tr><th>Loc</th><th class="nm">Jucător</th><th>Pct</th><th>Joc</th><th>🥇</th><th>🥈</th><th>Lei</th></tr></thead><tbody>`;
    rk.ids.forEach(id => {
      const a = A[id]; sum.games += a.games; sum.w1 += a.w1; sum.w2 += a.w2; sum.bal += a.bal;
      h += `<tr class="${rk.r[id] === 1 ? "first" : ""}${id === me ? " mine" : ""}"><td><b>${rk.r[id]}</b></td><td class="nm">${esc(nameOf(id))}</td><td class="pts">${tot[id]}</td><td>${a.games}</td><td>${a.w1}</td><td>${a.w2}</td><td class="bal">${sgnN(a.bal)}</td></tr>`;
    });
    h += `<tr class="sum"><td></td><td class="nm"><b>Total</b></td><td></td><td>${sum.games}</td><td>${sum.w1}</td><td>${sum.w2}</td><td class="bal">${sgnN(sum.bal)}</td></tr></tbody></table></div>
      ${(() => { let f = 0, due = 0; for (let i = 1; i <= last; i++) { const x = nightSummary(i); f += x.fond + x.penPaid; due += x.penDue; } return `<p class="hint"><b>Totalul ${lei(-sum.bal)}</b> = Fondul finalei ${lei(f)}${due ? ` + ${lei(due)} penalizări încă neachitate. Când se achită, totalul rămâne același, iar fondul crește cu ${lei(due)}` : ""}.</p>`; })()}
      <p class="hint">Pct = puncte, Joc = jocuri jucate, 🥇 = de câte ori a luat locul 1, 🥈 = locul 2, Lei = balanța banilor (+ câștig, − pierdere). Jucătorii sunt în ordinea din clasament. Totalul balanțelor = banii care au mers în fondul finalei (50 lei din fiecare joc) + penalizările. Atinge un nume din lista de mai jos ca să vezi fiecare seară.</p></section>`;
    if (me && A[me]) h += acctCard(me, A[me], "👤 Contul meu");
    const ids = allPlayers.map(p => p.id).sort((x, y) => A[y].bal - A[x].bal);
    h += `<section class="panel"><h2>👥 Toți jucătorii<span class="aside">după seara ${last}</span></h2><div class="plist">`;
    ids.forEach(id => {
      const a = A[id];
      h += `<button class="acctrow ${acctOpen === id ? "on" : ""}" data-oact="acct" data-id="${esc(id)}"><span class="nm">${esc(nameOf(id))}${id === me ? " (tu)" : ""}</span><span class="muted">${a.games} ${a.games === 1 ? "joc" : "jocuri"} · 🥇${a.w1} · 🥈${a.w2}</span>${sgn(a.bal)}</button>`;
      if (acctOpen === id) h += `<div class="acctdet">${a.nights.slice().reverse().map(x => `<div class="ad"><span>Seara ${x.i}${x.date ? " · " + fmtDate(x.date) : ""}<small>${x.games ? `${x.games} jocuri · 🥇${x.w1} · 🥈${x.w2} · câștigat ${lei(x.won)} · taxe ${lei(x.tax)}` : "nu a jucat"}${x.pen ? ` · penalizare ${lei(x.pen)}` : ""}</small></span>${sgn(x.net)}</div>`).join("") || `<p class="hint">Nicio seară.</p>`}</div>`;
    });
    h += `</div><p class="hint">Atinge un nume ca să vezi fiecare seară. La fiecare joc: fiecare plătește 50 lei; locul 2 ia 100 lei, 50 lei merg la fondul finalei, locul 1 ia restul. Balanța = câștigat − taxe − penalizări (penalizările se scad chiar dacă nu sunt încă achitate).</p></section>`;
    return h;
  }
  function owed(last) {
    const o = {}; allPlayers.forEach(p => o[p.id] = { due: 0, paid: 0 });
    for (let i = 1; i <= last; i++) { const s = nightSummary(i); s.penIds.forEach(id => { if (!o[id]) return; if ((s.d.paid || {})[id]) o[id].paid += PENAL; else o[id].due += PENAL; }); }
    return o;
  }
  // turneele anterioare (după 🔄 Reset turneu)
  function archiveHtml() {
    const ar = (state.archive || []);
    if (!ar.length) return "";
    if (arch) return "";
    return `<section class="panel"><h2>📚 Arhivă turnee<span class="aside">${ar.length}</span></h2><div class="plist">${ar.slice().reverse().map((a, k) => { const i = ar.length - 1 - k, x = archStats(a); return `<button class="acctrow" data-oact="archOpen" data-i="${i}"><span class="nm">🏆 ${esc(x.ids[0] || "—")}</span><span class="muted">încheiat ${fmtTime(a.at)} · ${x.last} seri · fond ${lei(x.fond)}</span><b>📂 Deschide</b></button>`; }).join("")}</div><p class="hint">Deschizi turneul exact cum a fost la final: seri, clasament, conturi și fond (doar de văzut).</p></section>`;
  }
  function archStats(a) {
    const keep = [state, players, allPlayers];
    try {
      state = { players: a.players || [], nights: a.nights || {}, meta: a.meta || {}, seri: a.seri || SERI_MIN };
      allPlayers = state.players.map(n => ({ id: n, name: n })); players = allPlayers;
      const last = lastNight(), tot = generalUpTo(last), rk = ranks(tot), miss = {};
      let fond = 0; for (let i = 1; i <= last; i++) { const s = nightSummary(i); fond += s.fond + s.penPaid; s.absIds.concat(s.blkIds).forEach(id => miss[id] = (miss[id] || 0) + 1); }
      return { last, tot, r: rk.r, ids: rk.ids, fond, miss };
    } finally { [state, players, allPlayers] = keep; }
  }
  function viewMoney() {
    const last = lastNight();
    if (!last) return `<div class="panel"><p class="hint">Fondul finalei apare după prima seară introdusă.</p></div>`;
    let fondJoc = 0, pen = 0, jocuri = 0; const due = [], paidList = [], rows = [];
    for (let i = 1; i <= last; i++) {
      const s = nightSummary(i); fondJoc += s.fond; pen += s.penPaid; jocuri += s.played;
      s.penIds.forEach(id => { const pd = (s.d.paid || {})[id]; (pd ? paidList : due).push({ i, id, date: s.d.date, pd, b: s.blkIds.includes(id) }); });
      rows.push(s);
    }
    const fond = fondJoc + pen, pct = Math.min(100, Math.round(fond / FOND_TINTA * 100));
    let h = `<section class="panel"><h2><span class="red">♦</span> Fondul finalei</h2><div class="tiles">
      <div class="tile big"><div class="l">Total fond finală</div><div class="v num">${lei(fond)}</div><div class="s">${lei(fondJoc)} din jocuri + ${lei(pen)} penalizări · ${pct}% din ${lei(FOND_TINTA)}</div><div class="bar"><i style="width:${pct}%"></i></div></div>
      <div class="tile"><div class="l">Din jocuri</div><div class="v num">${lei(fondJoc)}</div><div class="s">50 lei × ${jocuri} jocuri</div></div>
      <div class="tile"><div class="l">Din penalizări</div><div class="v num">${lei(pen)}</div><div class="s">${paidList.length} achitate${due.length ? ` · <span class="red">${due.length} neachitate</span>` : ""}</div></div></div></section>`;
    h += `<section class="panel"><h2><span class="red">♥</span> Penalizări</h2>`;
    if (!due.length && !paidList.length) h += `<p class="hint">Nicio penalizare până acum.</p>`;
    else {
      h += `<div class="plist">`;
      due.forEach(x => h += `<div class="ofc-prow"><div class="nm">${esc(nameOf(x.id))}<div class="hint">${x.b ? "Blocat" : "Absent"} în seara ${x.i}${x.date ? " · " + fmtDate(x.date) : ""}</div></div>${canWrite ? `<button class="ofc-pay" data-oact="paylate" data-n="${x.i}" data-id="${esc(x.id)}">Marchează achitat</button>` : `<b class="red">50 lei neachitat</b>`}</div>`);
      paidList.forEach(x => h += `<div class="ofc-prow"><div class="nm">${esc(nameOf(x.id))}<div class="hint">${x.b ? "Blocat" : "Absent"} în seara ${x.i} · achitat ${fmtDate(x.pd)}</div></div><b style="color:var(--ok)">✓ 50 lei</b></div>`);
      h += `</div>`;
    }
    h += `</section><section class="panel"><h2>♣ Fondul pe seri</h2><div class="tw"><table class="res"><thead><tr><th class="nm">Seara</th><th>Din jocuri</th><th>Penalizări</th><th>Total</th></tr></thead><tbody>`;
    rows.forEach((s, i) => h += `<tr><td class="nm">${i + 1}${s.d.date ? ` <span class="hint">${fmtDate(s.d.date)}</span>` : ""}</td><td>${lei(s.fond)}</td><td>${lei(s.penPaid)}</td><td class="pts">${lei(s.fond + s.penPaid)}</td></tr>`);
    return h + `<tr><td class="nm"><b>Total</b></td><td>${lei(fondJoc)}</td><td>${lei(pen)}</td><td class="pts">${lei(fond)}</td></tr></tbody></table></div></section>`;
  }

  // ---------- 👥 Jucătorii POKER LIVE (doar gazda) ----------
  const waHref = (n, l) => "https://wa.me/?text=" + encodeURIComponent(`Salut ${n}! Linkul tău pentru POKER KY (POKER LIVE): ${location.origin}${l}`);
  function viewPlayers() {
    if (state.finished) return `<section class="panel"><p class="hint">Turneul e încheiat. Pornește unul nou din tabul <b>🏁 Turneu</b>; apoi poți scoate, adăuga sau înlocui jucători aici.</p></section>`;
    if (!liveInfo) { loadLive(); return `<p class="hint">Se încarcă…</p>`; }
    let h = `<section class="panel"><h2>➕ Adaugă un nume</h2><div class="share"><input class="t" id="ofcAdd" maxlength="18" placeholder="Numele jucătorului" autocapitalize="characters" style="flex:1;min-width:0"><button class="btn primary" data-oact="ladd">Adaugă</button></div>
      <p class="hint">Apare imediat în clasament și pe foaia de tipărit și primește link (WhatsApp) ca să vadă POKER LIVE. Accesul la mese i-l dai din 👑 Meniu gazdă → fișa lui.</p></section>`;
    h += `<section class="panel"><h2>👥 Jucătorii POKER LIVE<span class="aside">${allPlayers.length}</span></h2><div class="plist">`;
    allPlayers.forEach(p => {
      const off = isOff(p.id), li = liveInfo.find(x => x.name === p.id) || {};
      h += `<div class="pl col${off ? " blk" : ""}"><div class="pl-top"><span class="nm">${esc(p.name)}</span>${off ? '<span class="tag blk">🔒 blocat</span>' : ""}</div><div class="share">
        ${li.link ? `<button class="btn small" data-oact="lcopy" data-l="${esc(li.link)}">📋 Link</button><a class="btn small wa" href="${waHref(p.name, li.link)}" target="_blank" rel="noopener">📲 WhatsApp</a>` : ""}
        ${off ? `<button class="btn small primary" data-oact="lunblock" data-id="${esc(p.id)}">🔓 Deblochează</button>` : `<button class="btn small" data-oact="lblock" data-id="${esc(p.id)}">🔒 Blochează</button>`}
        <button class="btn small red" data-oact="lremove" data-id="${esc(p.id)}">➖ Scoate</button></div></div>`;
    });
    h += `</div><p class="hint">🔒 Blochează = rămâne în clasament până la final; în serile în care lipsește apare BLOCAT. La 🔓 Deblochează alegi pentru fiecare seară lipsă: blocat sau absent, cu sau fără penalizare. ➖ Scoate = dispare cu tot punctajul (nu face asta în timpul turneului: folosește blocarea).</p></section>`;
    h += `<section class="panel"><h2>🖨️ Foaia de punctaj</h2><div class="share"><button class="btn" data-oact="print" data-mode="full">🖨️ Foaia serii (cu totaluri)</button><button class="btn" data-oact="print" data-mode="blank">🖨️ Foaie goală</button></div><p class="hint">Jucătorii activi (fără cei blocați), în ordine alfabetică.</p></section>`;

    return h;
  }
  async function loadLive() { if (!adminFn || loadLive.busy) return; loadLive.busy = true; try { const r = await adminFn("state"); liveInfo = r.state.live; } catch (e) { onToast(e.message); } loadLive.busy = false; if (root && tab === "jucatori") render(); }
  async function liveCmd(cmd, body, msg) { const r = await adminFn(cmd, body); if (r.state) liveInfo = r.state.live; if (msg) onToast(msg); render(); return r; }
  // 🏁 Turneu: FINAL, Turneu nou, Arhivă (doar gazda)
  function viewTour() {
    let h = state.finished
      ? `<section class="panel"><h2>🔄 Turneu nou</h2><button class="btn primary wide" data-oact="lnew">🔄 TURNEU NOU</button><p class="hint">Pornește un turneu nou de la zero, cu aceleași nume (le schimbi apoi din 👥 Jucători). Turneul încheiat rămâne în 📚 Arhivă.</p></section>`
      : `<section class="panel"><h2>🏁 Final turneu</h2><button class="btn red wide" data-oact="lfinal">🏁 FINAL TURNEU</button><p class="hint">Închide turneul de acum și îl păstrează integral în 📚 Arhivă (seri, clasament, conturi, fond). După FINAL apare aici butonul 🔄 Turneu nou.</p></section>`;
    const ar = archiveHtml();
    return h + (ar || `<section class="panel"><h2>📚 Arhivă turnee</h2><p class="hint">Arhiva e goală. Turneele apar aici (și în ♥ Clasament, pentru toți) după 🏁 FINAL TURNEU.</p></section>`);
  }
  // fereastra de deblocare: pentru fiecare seară lipsă, una din cele 4 variante
  function unblockWindow(id) {
    const m = (state.meta || {})[id] || {}, iv = (m.off || []).find(x => !x[1]), from = iv ? iv[0] : "";
    const list = [];
    for (let i = 1; i <= SERI(); i++) { const d = peek(i); if (!d || !d.date || d.date < from) continue; if (withNight(d, () => stOf(id, d)) === "B") list.push({ i, d }); }
    const opts = [["B0", "BLOCAT fără penalizare"], ["B1", "BLOCAT cu penalizare 50 lei"], ["A0", "ABSENT fără penalizare"], ["A1", "ABSENT cu penalizare 50 lei"]];
    const sel = n => `<select class="t ubsel" data-n="${n}">${opts.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select>`;
    const md = document.createElement("div"); md.className = "modal";
    md.innerHTML = `<div class="modal-box left"><h3>🔓 Deblochează ${esc(nameOf(id))}</h3>
      ${list.length ? `<p class="hint">A lipsit în ${list.length} ${list.length === 1 ? "seară" : "seri"}. Alege pentru fiecare:</p>
      <label class="f">Aplică la toate serile<select class="t" id="ubAll"><option value="">—</option>${opts.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></label>
      ${list.map(x => `<label class="f">Seara ${x.i} · ${fmtDate(x.d.date)}${sel(x.i)}</label>`).join("")}` : `<p class="hint">Nu are seri lipsă de când a fost blocat.</p>`}
      <button class="btn primary wide" data-y>🔓 Deblochează și salvează</button><button class="btn wide" data-n>Renunță</button></div>`;
    document.body.appendChild(md);
    const all = md.querySelector("#ubAll"); if (all) all.onchange = () => { if (all.value) md.querySelectorAll(".ubsel").forEach(s2 => s2.value = all.value); };
    md.onclick = async e => {
      if (e.target === md || e.target.closest("[data-n]")) return md.remove();
      if (!e.target.closest("[data-y]")) return;
      md.querySelectorAll(".ubsel").forEach(el => {
        const d = night(+el.dataset.n), v = el.value;
        delete d.absent[id]; delete d.blk[id]; delete d.pen[id];
        if (v[0] === "B") d.blk[id] = true; else d.absent[id] = true;
        d.pen[id] = v[1] === "1"; if (v[1] !== "1") delete d.paid[id];
      });
      md.remove();
      dirty = true; saving = true; renderSaveBar();
      try { const r = await saveFn(state, { unblock: id }); dirty = false; savedAt = r.savedAt; storage = r.storage; onToast(`${nameOf(id)} a fost deblocat.`); }
      catch (err) { onToast(err.message); }
      saving = false; liveInfo = null; render();
    };
  }

  // ---------- acțiuni ----------
  function changed() { dirty = true; renderSaveBar(); }
  async function save() {
    if (!canWrite || saving || !dirty) return;
    saving = true; renderSaveBar();
    try {
      const r = await saveFn(state, {});
      dirty = false; remotePending = null; savedAt = r.savedAt; storage = r.storage;
      onToast(r.storage === "github" ? "Punctaj salvat ✓" : "Salvat pe server. Atenție: salvarea pe GitHub nu e configurată încă.");
    } catch (err) { onToast(err.message || "Nu s-a salvat. Încearcă din nou."); }
    saving = false; render();
  }
  function showLink(n, l) {
    const md = document.createElement("div"); md.className = "modal";
    md.innerHTML = `<div class="modal-box"><h3>✅ Link creat pentru ${esc(n)}</h3><div class="link">${esc(location.origin + l)}</div><div class="share"><a class="btn wa" href="${waHref(n, l)}" target="_blank" rel="noopener">📲 WhatsApp</a><button class="btn" data-c>📋 Copiază</button></div><p class="hint">Când îl deschide prima dată, îi aprobi telefonul (cererea apare la tine).</p><button class="btn wide" data-x>Gata</button></div>`;
    md.onclick = e => { if (e.target.closest("[data-c]")) { const t = location.origin + l; if (navigator.clipboard) navigator.clipboard.writeText(t).then(() => onToast("Link copiat.")); return; } if (e.target === md || e.target.closest("[data-x]")) md.remove(); };
    document.body.appendChild(md);
  }
  async function onClick(e) {
    if (e.target.closest("[data-oclose]")) return close();
    if (e.target.closest("[data-ohome]")) { if (dirty) return onToast("Ai modificări nesalvate. Apasă 💾 Salvează sau ✕ ca să renunți."); root.remove(); root = null; if (location.pathname === "/" && document.querySelector(".hub")) return; location.href = "/"; return; }
    const t = e.target.closest("[data-otab]"); if (t && t.dataset.otab === "timer") { if (window.PokerTimer) window.PokerTimer.open(); return; }
    if (t) { tab = t.dataset.otab; render(); root.querySelector(".ofc-body").scrollTop = 0; return; }
    const b = e.target.closest("[data-oact]"); if (!b || b.disabled) return;
    const a = b.dataset.oact;
    if (a === "acct") { acctOpen = acctOpen === b.dataset.id ? null : b.dataset.id; return render(); }
    if (a === "night") { cur = +b.dataset.n; game = 1; return render(); }
    if (a === "game") { game = +b.dataset.g; return render(); }
    if (a === "save") return save();
    if (a === "archOpen") return archEnter(+b.dataset.i);
    if (a === "archExit") return archExit();
    if (a === "lfinal" && canBase) { if (dirty) return onToast("Salvează întâi modificările."); const c = await typedFn("🏁 FINAL TURNEU", "Turneul se închide și se păstrează integral în 📚 Arhivă (seri, clasament, conturi, fond). După asta nu se mai modifică. Turneul nou îl pornești separat, cu 🔄 Turneu nou.", "FINAL", "🏁 Da, închide turneul"); if (!c) return; try { await liveCmd("liveFinal", { confirm: c }, "🏁 Turneul s-a încheiat și e salvat în arhivă."); } catch (err) { onToast(err.message); } return; }
    if (a === "lnew" && canBase) { const c = await typedFn("🔄 Turneu nou", "Începe un turneu nou de la zero, cu aceleași nume (le poți schimba apoi). Turneul încheiat rămâne în 📚 Arhivă.", "NOU", "🔄 Da, turneu nou"); if (!c) return; try { await liveCmd("liveNew", { confirm: c }, "Turneu nou pornit."); cur = 1; game = 1; tab = "seara"; render(); } catch (err) { onToast(err.message); } return; }
    if (a === "discard") { if (remotePending) { setData(remotePending); remotePending = null; } dirty = false; return render(); }
    if (a === "addNight" && canWrite) { state.seri = SERI() + 1; cur = state.seri; game = 1; changed(); return render(); }
    if (!canWrite) return;
    if (a === "lcopy") { const l = location.origin + b.dataset.l; if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(l).then(() => onToast("Link copiat."), () => onToast(l)); else onToast(l); return; }
    if (a === "print") return printFn && printFn(b.dataset.mode === "blank");
    if (a === "ladd") { const inp = root.querySelector("#ofcAdd"), n = inp ? inp.value.trim() : ""; if (!n) return onToast("Scrie numele."); if (dirty) return onToast("Salvează întâi modificările."); try { const r = await liveCmd("liveAdd", { name: n }, `${n.toUpperCase()} a fost adăugat. Trimite-i linkul.`); showLink(r.name, r.link); } catch (err) { onToast(err.message); } return; }
    if (a === "lblock") { if (!(await confirmFn("🔒 Blochează în POKER LIVE", `<b>${esc(nameOf(b.dataset.id))}</b> rămâne în clasament. În serile în care lipsește apare BLOCAT (fără penalizare, poți schimba oricând).`, "🔒 Da, blochează"))) return; try { await liveCmd("liveBlock", { name: b.dataset.id }, `${nameOf(b.dataset.id)} a fost blocat.`); } catch (err) { onToast(err.message); } return; }
    if (a === "lunblock") { if (dirty) return onToast("Salvează întâi modificările."); return unblockWindow(b.dataset.id); }
    if (a === "lremove") { const n = b.dataset.id; if (dirty) return onToast("Salvează întâi modificările."); const c = await typedFn("➖ Scoate din POKER LIVE", `<b>${esc(n)}</b> dispare din clasament, cu tot punctajul, absențele și plățile lui. În timpul turneului e mai bine să-l blochezi.`, n, "➖ Da, scoate-l"); if (!c) return; try { await liveCmd("liveRemove", { name: n, confirm: c }, `${n} a fost scos din POKER LIVE.`); } catch (err) { onToast(err.message); } return; }
    if (a === "lreset") { if (dirty) return onToast("Salvează întâi modificările."); const c = await typedFn("🔄 Reset turneu", "Începe un turneu nou de la zero: serile, punctele, absențele și fondul se golesc. Numele rămân. Turneul de acum se păstrează la „Turnee anterioare”.", "RESET", "🔄 Da, turneu nou"); if (!c) return; try { await liveCmd("liveReset", { confirm: c }, "Turneu nou pornit. Cel vechi e la „Turnee anterioare”."); cur = 1; tab = "seara"; render(); } catch (err) { onToast(err.message); } return; }
    const d = night(cur);
    if (a === "pres") {
      const id = b.dataset.id, v = b.dataset.v, was = withNight(d, () => stOf(id, d));
      if (was === v.toUpperCase() && !(v === "b" && !d.blk[id])) return;
      delete d.absent[id]; delete d.blk[id]; delete d.pen[id]; delete d.paid[id];
      if (v === "a") d.absent[id] = true;
      if (v === "b") { d.blk[id] = true; d.pen[id] = false; }
      if (!d.date) d.date = today();
      changed(); return render();
    }
    if (a === "pen") {
      const id = b.dataset.id, st = withNight(d, () => stOf(id, d)), now = penOf(id, d);
      if (st === "B") d.blk[id] = true; // blocarea devine o alegere fixă pentru seara aceasta
      d.pen[id] = !now; if (now) delete d.paid[id];
      if (!d.date) d.date = today();
      changed(); return render();
    }
    if (a === "fill") {
      const sel = root.querySelector("#ofc-fillsel"), g = lastGames[+(sel ? sel.value : 0)];
      if (!g) return;
      const k = "g" + game; d.pts[k] = d.pts[k] || {};
      const pres = withNight(d, () => presentIds(d));
      let n = 0;
      g.places.forEach(pl => { const id = pres.find(x => x.toLowerCase() === String(pl.name).toLowerCase()); if (id) { d.pts[k][id] = Math.max(1, 9 - pl.place); n++; } });
      if (!d.date) d.date = today();
      changed(); render();
      onToast(n ? `Am completat ${n} jucători pentru J${game}. Verifică și apasă 💾 Salvează.` : "Niciun jucător prezent nu apare în jocul ales.");
      return;
    }
    if (a === "pay") { const id = b.dataset.id; if (d.paid[id]) delete d.paid[id]; else d.paid[id] = today(); changed(); return render(); }
    if (a === "paylate") { night(+b.dataset.n).paid[b.dataset.id] = today(); changed(); return render(); }
  }
  function onInput(e) {
    if (!canWrite) return;
    const el = e.target, d = night(cur);
    if (el.classList.contains("ofc-pt")) {
      const k = "g" + game; d.pts[k] = d.pts[k] || {};
      const v = el.value.trim() === "" ? NaN : Math.round(Number(el.value));
      if (Number.isFinite(v) && v >= 0) d.pts[k][el.dataset.id] = v; else delete d.pts[k][el.dataset.id];
      if (!d.date) d.date = today();
      changed(); refreshComputed(); return;
    }
    if (el.id === "ofc-note") { d.note = el.value; changed(); }
  }
  function onChange(e) {
    if (!canWrite) return;
    const el = e.target, d = night(cur);
    if (el.id === "ofc-date") { d.date = el.value; changed(); render(); }
    if (el.classList.contains("ofc-paydate")) { d.paid[el.dataset.id] = el.value || today(); changed(); }
  }
  function onKey(e) {
    if (e.key !== "Enter" || !e.target.classList.contains("ofc-pt")) return;
    e.preventDefault();
    const all = [...root.querySelectorAll("input.ofc-pt:not(:disabled)")], i = all.indexOf(e.target);
    if (all[i + 1]) all[i + 1].focus(); else e.target.blur();
  }

  function open(payload, opts) {
    canBase = !!opts.canWrite; canWrite = canBase; saveFn = opts.save; onToast = opts.toast || onToast; adminFn = opts.admin || null; confirmFn = opts.confirm || (async () => true); typedFn = opts.typed || (async () => null); printFn = opts.print || null;
    if (!dirty) setData(payload);
    if (!root) {
      root = document.createElement("div");
      root.className = "ofc";
      root.innerHTML = `<div class="ofc-head"><div class="ofc-title">🏆 POKER LIVE<div class="ofc-status"></div></div><button class="iconbtn ofc-home" data-ohome aria-label="Home">🏠</button><button class="iconbtn ofc-x" data-oclose aria-label="Închide">✕</button></div>
        <div class="ofc-tabs"><button class="ofc-tab" data-otab="seara">♠ Seara</button><button class="ofc-tab" data-otab="clasament">♥ Clasament</button><button class="ofc-tab" data-otab="conturi">💰 Conturi</button><button class="ofc-tab" data-otab="bani">♦ Fond</button>${canBase ? `<button class="ofc-tab" data-otab="jucatori">👥 Jucători</button><button class="ofc-tab tmtab" data-otab="turneu">🏁 Turneu</button>` : ""}</div>
        <div class="ofc-body"></div><div class="ofc-savebar" hidden></div>`;
      root.addEventListener("click", onClick); root.addEventListener("input", onInput); root.addEventListener("change", onChange); root.addEventListener("keydown", onKey);
      document.body.appendChild(root);
      tab = canWrite ? "seara" : "clasament";
      const l = lastNight(); cur = l || 1;
      if (l && l < SERI() && nightSummary(l).played === JOCURI) cur = l + 1;
    }
    render();
  }
  function close() {
    if (dirty && !confirmClose()) return;
    root.remove(); root = null;
  }
  let closeArmed = 0;
  function confirmClose() {
    if (Date.now() < closeArmed) { dirty = false; return true; }
    closeArmed = Date.now() + 4000;
    onToast("Ai modificări nesalvate. Apasă ✕ din nou ca să renunți la ele, sau Salvează.");
    return false;
  }
  // date noi venite de pe server (gazda a salvat)
  function update(payload) {
    if (arch) { arch.keep.pending = payload; return; }
    if (dirty) { remotePending = payload; if (root) renderSaveBar(); return; }
    setData(payload);
    if (root) render();
  }
  // pentru foaia tipărită: totalurile de până acum
  function stats(payload) {
    const keep = [state, players, allPlayers, savedAt, storage, lastGames];
    try {
      setData(payload);
      const last = lastNight(), tot = generalUpTo(last);
      let fond = 0; for (let i = 1; i <= last; i++) { const s = nightSummary(i); fond += s.fond + s.penPaid; }
      return { last, tot, fond, players: allPlayers.map(p => p.id).filter(id => !isOff(id)) };
    } finally { [state, players, allPlayers, savedAt, storage, lastGames] = keep; }
  }
  return { open, update, stats, isOpen: () => !!root, hasUnsaved: () => dirty };
})();
