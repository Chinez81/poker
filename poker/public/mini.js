"use strict";
// 🎲 MINI TURNEU LIVE: jocuri (fără seri și fără absențe), puncte scrise de gazdă, clasament și conturi automate.
// La fiecare joc: P/A pentru fiecare participant, punctele, iar banii (locul 1, locul 2, fond) îi scrie gazda;
// aplicația verifică să dea exact potul (prezenți × miză). Doar gazda modifică; ceilalți văd în timp real.
window.Mini = (() => {
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const lei = n => Number(n || 0).toLocaleString("ro-RO") + " lei";
  const sgn = n => `<b class="${n > 0 ? "pos" : n < 0 ? "neg" : ""}">${n > 0 ? "+" : ""}${lei(n)}</b>`;
  const sgnN = n => `<b class="${n > 0 ? "pos" : n < 0 ? "neg" : ""}">${n > 0 ? "+" : ""}${Number(n || 0).toLocaleString("ro-RO")}</b>`;
  const fmtTime = t => { if (!t) return ""; const d = new Date(t); return d.toLocaleDateString("ro-RO") + " " + d.toLocaleTimeString("ro-RO", { hour: "2-digit", minute: "2-digit" }); };
  const num = v => v === null || v === undefined || v === "" ? null : (Number.isFinite(Number(v)) ? Number(v) : null);

  let root = null, data = null, archive = [], me = "", canBase = false, canWrite = false, links = {}, opts = {};
  let dirty = false, saving = false, savedAt = null, pending = null, tab = "jocuri", cur = 0, sel = null, arch = null;

  function setData(p) {
    const m = p.mini || {};
    data = JSON.parse(JSON.stringify(m.cur || { miza: 50, players: [], games: [] }));
    data.players = data.players || []; data.games = data.games || [];
    data.games.forEach(g => { g.pres = g.pres || {}; g.pts = g.pts || {}; });
    archive = m.archive || [];
    if (p.me) me = p.me;
    if (p.links) links = p.links;
    savedAt = p.savedAt || savedAt;
    canWrite = canBase && !data.finished && !arch;
    if (cur >= data.games.length) cur = Math.max(0, data.games.length - 1);
  }
  // cine joacă la un joc: P/A ales de gazdă; dacă jocul n-a fost atins, participanții bifați sunt P
  const isOn = n => data.players.some(x => x.name === n && x.on);
  const presOf = (g, n) => (n in g.pres) ? !!g.pres[n] : isOn(n);
  const rowsOf = g => { const s = new Set(data.players.filter(x => x.on).map(x => x.name)); Object.keys(g.pres).forEach(n => s.add(n)); Object.keys(g.pts).forEach(n => s.add(n)); return [...s]; };
  const inGame = g => rowsOf(g).filter(n => presOf(g, n));
  function touch(g) { data.players.filter(x => x.on).forEach(x => { if (!(x.name in g.pres)) g.pres[x.name] = true; }); }
  // calculul unui joc
  function gameInfo(g) {
    const pres = inGame(g), pot = pres.length * (Number(data.miza) || 0);
    const scored = pres.filter(n => Number.isFinite(g.pts[n])).sort((a, b) => g.pts[b] - g.pts[a]);
    const w1 = scored[0] || null, w2 = scored[1] || null;
    const tie = scored.length >= 2 && g.pts[scored[0]] === g.pts[scored[1]] || scored.length >= 3 && g.pts[scored[1]] === g.pts[scored[2]];
    const m1 = num(g.w1), m2 = num(g.w2), mf = num(g.fond);
    const hasMoney = m1 !== null || m2 !== null || mf !== null;
    const sum = (m1 || 0) + (m2 || 0) + (mf || 0);
    const played = scored.length > 0 || hasMoney;
    return { pres, pot, scored, w1, w2, tie, m1: m1 || 0, m2: m2 || 0, mf: mf || 0, hasMoney, sum, bad: hasMoney && sum !== pot, played, allPts: pres.length > 0 && scored.length === pres.length };
  }
  function totals() {
    const T = {};
    const one = n => T[n] = T[n] || { name: n, pts: 0, games: 0, w1: 0, w2: 0, won: 0, paid: 0, list: [] };
    data.players.forEach(x => one(x.name));
    let fond = 0;
    data.games.forEach((g, i) => {
      const gi = gameInfo(g); if (!gi.played) return;
      gi.pres.forEach(n => { const t = one(n), p = Number.isFinite(g.pts[n]) ? g.pts[n] : 0; t.pts += p; t.games++; const it = { i, pts: p, d: 0 }; if (gi.hasMoney) { t.paid += Number(data.miza) || 0; it.d -= Number(data.miza) || 0; } t.list.push(it); });
      if (gi.w1) { one(gi.w1).w1++; if (gi.hasMoney) { one(gi.w1).won += gi.m1; one(gi.w1).list.find(x => x.i === i).d += gi.m1; } }
      if (gi.w2) { one(gi.w2).w2++; if (gi.hasMoney) { one(gi.w2).won += gi.m2; one(gi.w2).list.find(x => x.i === i).d += gi.m2; } }
      if (gi.hasMoney) fond += gi.mf;
    });
    Object.values(T).forEach(t => t.bal = t.won - t.paid);
    const ids = Object.keys(T).filter(n => T[n].games || isOn(n)).sort((a, b) => T[b].pts - T[a].pts || a.localeCompare(b, "ro"));
    const r = {}; ids.forEach((n, k) => { r[n] = k > 0 && T[n].pts === T[ids[k - 1]].pts ? r[ids[k - 1]] : k + 1; });
    return { T, ids, r, fond };
  }

  // ---------- afișare ----------
  function render() {
    if (!root) return;
    root.querySelectorAll(".ofc-tab").forEach(b => b.classList.toggle("on", b.dataset.mtab === tab));
    root.querySelector(".ofc-status").innerHTML = saving ? "Se salvează…" : dirty ? `<span class="red">Ai modificări nesalvate</span>` : savedAt ? `Salvat ✓ ${fmtTime(savedAt)}` : "";
    const body = root.querySelector(".ofc-body"), y = body.scrollTop;
    if ((tab === "part" || tab === "tour") && (!canBase || arch)) tab = "clasament";
    body.innerHTML = banner() + (tab === "jocuri" ? viewGames() : tab === "clasament" ? viewStandings() : tab === "conturi" ? viewAccounts() : tab === "tour" ? viewTour() : viewPart());
    body.scrollTop = y;
    const bar = root.querySelector(".ofc-savebar");
    bar.hidden = !(canWrite && (dirty || saving));
    bar.innerHTML = `<span>${saving ? "Se salvează…" : "Ai modificări nesalvate"}</span>${pending ? `<button class="btn small" data-mact="discard">Renunță</button>` : ""}<button class="btn primary" data-mact="save" ${saving ? "disabled" : ""}>💾 Salvează</button>`;
    const on = body.querySelector(".nchip.on"); if (on) on.scrollIntoView({ block: "nearest", inline: "center" });
  }
  function banner() {
    if (arch) return `<div class="arch-banner">📚 <b>ARHIVĂ</b> · mini turneu încheiat pe ${fmtTime(arch.at)}<button class="btn small" data-mact="archExit">↩ Înapoi la mini turneul curent</button></div>`;
    if (data.finished) return `<div class="arch-banner fin">🏁 <b>MINI TURNEU ÎNCHEIAT</b> pe ${fmtTime(data.finished.at)}${canBase ? `<br><span class="hint">Pentru unul nou: tabul 🏁 Mini turneu → 🔄 Mini turneu nou.</span>` : ""}</div>`;
    return canWrite ? "" : `<div class="ofc-ro">Vezi MINI TURNEUL LIVE. Doar organizatorul îl completează.</div>`;
  }
  function viewGames() {
    const dis = canWrite ? "" : " disabled";
    let h = `<section class="panel"><h2>💰 Miza pe joc</h2>${canWrite ? `<div class="share"><input class="t num" id="mMiza" type="number" inputmode="numeric" min="0" step="5" value="${esc(data.miza)}" style="width:120px"><span>lei de jucător prezent, la fiecare joc</span></div>` : `<p><b>${lei(data.miza)}</b> de jucător prezent, la fiecare joc.</p>`}</section>`;
    if (!data.games.length) return h + `<p class="hint">Niciun joc.</p>`;
    h += `<section class="panel"><h2>🎮 Jocul ${cur + 1}<span class="aside">din ${data.games.length}</span></h2><div class="ofc-nights">`;
    data.games.forEach((g, i) => { const gi = gameInfo(g); h += `<button class="nchip${i === cur ? " on" : ""}${gi.played ? " has" : ""}${gi.bad ? " bad" : ""}" data-mact="game" data-i="${i}">${i + 1}</button>`; });
    if (canWrite) h += `<button class="nchip addn" data-mact="addGame" aria-label="Adaugă joc">➕</button>`;
    h += `</div>`;
    const g = data.games[cur], gi = gameInfo(g), rows = rowsOf(g);
    if (!rows.length) h += `<p class="hint">Niciun participant. Adaugă participanți din tabul 👥 Participanți.</p>`;
    h += `<div class="ofc-pts">`;
    rows.forEach(n => {
      const p = presOf(g, n), v = g.pts[n];
      h += `<div class="ofc-ptrow mrow${p ? "" : " abs"}"><span class="nm">${esc(n)}</span>
        ${canWrite ? `<div class="ofc-seg"><button class="p${p ? " on" : ""}" data-mact="pres" data-n="${esc(n)}" data-v="1">P</button><button class="a${p ? "" : " on"}" data-mact="pres" data-n="${esc(n)}" data-v="0">A</button></div>` : `<span class="tag ${p ? "" : "red"}">${p ? "P" : "A"}</span>`}
        <input class="t num ofc-pt mpt" type="number" inputmode="numeric" data-n="${esc(n)}" value="${Number.isFinite(v) ? v : ""}" placeholder="${p ? "pct" : "—"}"${dis}${p ? "" : " disabled"}></div>`;
    });
    h += `</div></section>`;
    h += `<section class="panel"><h2>💰 Banii la jocul ${cur + 1}</h2><div id="mCalc">${calcHtml(gi)}</div>
      <div class="mmoney"><label>🥇 Locul 1<input class="t num mm" data-k="w1" type="number" inputmode="numeric" value="${g.w1 ?? ""}"${dis}></label>
      <label>🥈 Locul 2<input class="t num mm" data-k="w2" type="number" inputmode="numeric" value="${g.w2 ?? ""}"${dis}></label>
      <label>🏦 Fond<input class="t num mm" data-k="fond" type="number" inputmode="numeric" value="${g.fond ?? ""}" placeholder="0"${dis}></label></div>
      <div id="mCheck">${checkHtml(gi)}</div></section>`;
    return h;
  }
  function calcHtml(gi) {
    return `<p class="hint">Prezenți: <b>${gi.pres.length}</b> × ${lei(data.miza)} = pot <b>${lei(gi.pot)}</b>.${gi.w1 ? ` Locul 1: <b>${esc(gi.w1)}</b>` : ""}${gi.w2 ? ` · locul 2: <b>${esc(gi.w2)}</b>` : ""}${!gi.w1 ? " Locul 1 și 2 se iau după puncte." : ""}</p>`;
  }
  function checkHtml(gi) {
    let h = "";
    if (gi.tie) h += `<p class="warn">⚠️ Punctaj egal pe primele locuri: verifică punctele.</p>`;
    if (gi.bad) h += `<p class="warn">⚠️ Locul 1 + Locul 2 + Fond = ${lei(gi.sum)}, dar potul e ${lei(gi.pot)} (${gi.pres.length} jucători × ${lei(data.miza)}). Corectează sumele.</p>`;
    else if (gi.hasMoney) h += `<p class="ok">✓ Sumele dau exact potul (${lei(gi.pot)}).</p>`;
    return h;
  }
  function refreshCalc() {
    const g = data.games[cur]; if (!g) return; const gi = gameInfo(g);
    const c = root.querySelector("#mCalc"); if (c) c.innerHTML = calcHtml(gi);
    const k = root.querySelector("#mCheck"); if (k) k.innerHTML = checkHtml(gi);
    root.querySelectorAll(".nchip[data-i]").forEach(b => { const x = gameInfo(data.games[+b.dataset.i]); b.classList.toggle("has", x.played); b.classList.toggle("bad", x.bad); });
  }
  function viewStandings() {
    const { T, ids, r, fond } = totals();
    let h = `<section class="panel"><h2>♥ Clasament<span class="aside">${data.games.filter(g => gameInfo(g).played).length} jocuri jucate</span></h2>`;
    if (!ids.length) h += `<p class="hint">Încă nimic.</p>`;
    else h += `<div class="tw"><table class="res acct-t"><thead><tr><th>Loc</th><th class="nm">Jucător</th><th>Pct</th><th>Joc</th><th>🥇</th><th>🥈</th></tr></thead><tbody>${ids.map(n => `<tr class="${r[n] === 1 ? "first" : ""}${n === me ? " mine" : ""}"><td><b>${r[n]}</b></td><td class="nm">${esc(n)}</td><td class="pts">${T[n].pts}</td><td>${T[n].games}</td><td>${T[n].w1}</td><td>${T[n].w2}</td></tr>`).join("")}</tbody></table></div>`;
    h += `<p class="hint">🏦 Fondul mini turneului: <b>${lei(fond)}</b></p></section>`;
    // punctele pe jocuri
    const played = data.games.map((g, i) => ({ g, i, gi: gameInfo(g) })).filter(x => x.gi.played);
    if (played.length && ids.length) h += `<section class="panel"><h2>♠ Punctajul pe jocuri</h2><div class="tw"><table class="res"><thead><tr><th class="nm">Jucător</th>${played.map(x => `<th>J${x.i + 1}</th>`).join("")}<th>Total</th></tr></thead><tbody>${ids.map(n => `<tr><td class="nm">${esc(n)}</td>${played.map(x => `<td class="${x.gi.pres.includes(n) ? "" : "muted"}">${x.gi.pres.includes(n) ? (Number.isFinite(x.g.pts[n]) ? x.g.pts[n] : "–") : "A"}</td>`).join("")}<td class="pts">${T[n].pts}</td></tr>`).join("")}</tbody></table></div><p class="hint">A = nu a jucat la jocul acela.</p></section>`;
    if (!arch && archive.length) h += `<section class="panel"><h2>📚 Arhivă mini turnee<span class="aside">${archive.length}</span></h2><div class="plist">${archive.slice().reverse().map((a, k) => { const i = archive.length - 1 - k; return `<button class="acctrow" data-mact="archOpen" data-i="${i}"><span class="nm">🎲 Mini turneu</span><span class="muted">încheiat ${fmtTime(a.finished && a.finished.at || a.at)} · ${(a.games || []).length} jocuri</span><b>📂 Deschide</b></button>`; }).join("")}</div></section>`;
    return h;
  }
  function viewAccounts() {
    const { T, ids, r, fond } = totals();
    let h = "";
    if (me && T[me] && T[me].games) { const a = T[me]; h += `<section class="panel me-acct ${a.bal > 0 ? "plus" : a.bal < 0 ? "minus" : ""}"><h2>👤 Contul meu<span class="aside">${esc(me)}</span></h2><div class="bigbal">${sgn(a.bal)}</div><p class="hint">${a.games} ${a.games === 1 ? "joc jucat" : "jocuri jucate"} · 🥇 locul 1 de ${a.w1} ori · 🥈 locul 2 de ${a.w2} ori · câștigat ${lei(a.won)} · plătit ${lei(a.paid)}</p></section>`; }
    let sum = 0;
    h += `<section class="panel"><h2>📊 Tabel conturi</h2><div class="tw"><table class="res acct-t"><thead><tr><th>Loc</th><th class="nm">Jucător</th><th>Pct</th><th>Joc</th><th>🥇</th><th>🥈</th><th>Lei</th></tr></thead><tbody>`;
    ids.forEach(n => { const a = T[n]; sum += a.bal; h += `<tr class="${r[n] === 1 ? "first" : ""}${n === me ? " mine" : ""}"><td><b>${r[n]}</b></td><td class="nm">${esc(n)}</td><td class="pts">${a.pts}</td><td>${a.games}</td><td>${a.w1}</td><td>${a.w2}</td><td class="bal">${sgnN(a.bal)}</td></tr>`; });
    h += `<tr class="sum"><td></td><td class="nm"><b>Total</b></td><td></td><td></td><td></td><td></td><td class="bal">${sgnN(sum)}</td></tr></tbody></table></div>
      <p class="hint"><b>Fondul mini turneului: ${lei(fond)}</b>. Totalul balanțelor (${lei(-sum)}) = fondul. Lei = câștigat − mizele plătite.</p></section>`;
    h += `<section class="panel"><h2>👥 Pe jucători</h2><div class="plist">${ids.slice().sort((a, b) => T[b].bal - T[a].bal).map(n => { const a = T[n]; return `<button class="acctrow ${sel === n ? "on" : ""}" data-mact="sel" data-n="${esc(n)}"><span class="nm">${esc(n)}${n === me ? " (tu)" : ""}</span><span class="muted">${a.games} jocuri · 🥇${a.w1} · 🥈${a.w2}</span>${sgn(a.bal)}</button>${sel === n ? `<div class="acctdet">${a.list.map(x => `<div class="ad"><span>Jocul ${x.i + 1}<small>${x.pts} puncte</small></span>${sgn(x.d)}</div>`).join("") || `<p class="hint">N-a jucat încă.</p>`}</div>` : ""}`; }).join("")}</div></section>`;
    return h;
  }
  const waHref = (n, l) => "https://wa.me/?text=" + encodeURIComponent(`Salut ${n}! Linkul tău pentru POKER KY (MINI TURNEU LIVE): ${location.origin}${l}`);
  function viewPart() {
    if (data.finished) return `<section class="panel"><p class="hint">Mini turneul e încheiat. Pornește unul nou din tabul <b>🏁 Mini turneu</b>.</p></section>`;
    let h = `<section class="panel"><h2>➕ Adaugă participant</h2><div class="share"><input class="t" id="mAdd" maxlength="18" placeholder="Numele" autocapitalize="characters" style="flex:1;min-width:0"><button class="btn primary" data-mact="add">Adaugă</button></div>
      <p class="hint">Un nume nou primește link (WhatsApp) care merge doar pe telefonul lui, după ce îl aprobi. Cei din aplicație văd deja mini turneul.</p></section>`;
    h += `<section class="panel"><h2>👥 Participanți<span class="aside">${data.players.filter(x => x.on).length} bifați</span></h2><div class="plist">`;
    data.players.forEach(x => {
      const l = links[x.name];
      h += `<div class="pl col${x.on ? "" : " off"}"><div class="pl-top"><label class="switch"><input type="checkbox" data-mon="${esc(x.name)}" ${x.on ? "checked" : ""}> <span class="nm">${esc(x.name)}</span></label>${l && l.blocked ? '<span class="tag blk">🔒 blocat</span>' : ""}${l && l.guest ? '<span class="tag muted">nou 📱</span>' : ""}${!l ? '<span class="tag muted">fără acces</span>' : ""}</div>
        ${l ? `<div class="share"><button class="btn small" data-mact="copy" data-l="${esc(l.link)}">📋 Link</button><a class="btn small wa" href="${waHref(x.name, l.link)}" target="_blank" rel="noopener">📲 WhatsApp</a>
        ${l.guest ? `${l.blocked ? `<button class="btn small primary" data-mact="unblock" data-n="${esc(x.name)}">🔓 Deblochează</button>` : `<button class="btn small" data-mact="block" data-n="${esc(x.name)}">🔒 Blochează</button>`}<button class="btn small red" data-mact="del" data-n="${esc(x.name)}">🗑 Șterge</button>` : ""}</div>` : ""}</div>`;
    });
    h += `</div><p class="hint">Debifat = nu participă la mini turneul acesta (dacă a jucat deja, rămâne în clasament cu ce a jucat). 🗑 Șterge = nu mai are acces la aplicație; linkul nu mai merge.</p></section>`;
    return h;
  }

  function viewTour() {
    let h = data.finished
      ? `<section class="panel"><h2>🔄 Mini turneu nou</h2><button class="btn primary wide" data-mact="new">🔄 MINI TURNEU NOU</button><p class="hint">Pornește un mini turneu nou: apar toți jucătorii din POKER LIVE, bifați. Cel încheiat rămâne în 📚 Arhivă.</p></section>`
      : `<section class="panel"><h2>🏁 Final mini turneu</h2><button class="btn red wide" data-mact="final">🏁 FINAL MINI TURNEU</button><p class="hint">Închide mini turneul și îl păstrează integral în 📚 Arhivă. După FINAL apare aici butonul 🔄 Mini turneu nou.</p></section>`;
    h += `<section class="panel"><h2>📚 Arhivă mini turnee<span class="aside">${archive.length}</span></h2>${archive.length ? `<div class="plist">${archive.slice().reverse().map((a, k) => { const i = archive.length - 1 - k; return `<button class="acctrow" data-mact="archOpen" data-i="${i}"><span class="nm">🎲 Mini turneu</span><span class="muted">încheiat ${fmtTime(a.finished && a.finished.at || a.at)} · ${(a.games || []).length} jocuri</span><b>📂 Deschide</b></button>`; }).join("")}</div>` : `<p class="hint">Arhiva e goală. Mini turneele apar aici (și în ♥ Clasament, pentru toți) după 🏁 FINAL.</p>`}</section>`;
    return h;
  }
  // ---------- acțiuni ----------
  function changed() { dirty = true; root.querySelector(".ofc-status").innerHTML = `<span class="red">Ai modificări nesalvate</span>`; const bar = root.querySelector(".ofc-savebar"); if (bar.hidden) render(); }
  async function save() {
    const bad = data.games.map((g, i) => ({ i, gi: gameInfo(g) })).filter(x => x.gi.bad);
    if (bad.length && !(await opts.confirm("⚠️ Sumele nu se potrivesc", `La ${bad.map(x => "jocul " + (x.i + 1)).join(", ")} locul 1 + locul 2 + fond nu dau potul. Corectează înainte sau salvează oricum?`, "Salvează oricum"))) { cur = bad[0].i; tab = "jocuri"; return render(); }
    saving = true; render();
    try { const r = await opts.save({ miza: data.miza, players: data.players, games: data.games }); savedAt = r.savedAt; dirty = false; opts.toast("Mini turneul a fost salvat ✓"); if (pending) { setData(pending); pending = null; } }
    catch (e) { opts.toast(e.message); }
    saving = false; render();
  }
  async function reload() { try { const p = await opts.reload(); if (!dirty) { setData(p); render(); } } catch (_) {} }
  async function adminCmd(cmd, body, msg) { try { const r = await opts.admin(cmd, body); if (msg) opts.toast(msg); await reload(); return r; } catch (e) { opts.toast(e.message); return null; } }
  function showLink(n, l) {
    const md = document.createElement("div"); md.className = "modal";
    md.innerHTML = `<div class="modal-box"><h3>✅ Link creat pentru ${esc(n)}</h3><div class="link">${esc(location.origin + l)}</div><div class="share"><a class="btn wa" href="${waHref(n, l)}" target="_blank" rel="noopener">📲 WhatsApp</a><button class="btn" data-c>📋 Copiază</button></div><p class="hint">Când îl deschide prima dată, îi aprobi telefonul (cererea apare la tine).</p><button class="btn wide" data-x>Gata</button></div>`;
    md.onclick = e => { if (e.target.closest("[data-c]")) { navigator.clipboard && navigator.clipboard.writeText(location.origin + l).then(() => opts.toast("Link copiat.")); return; } if (e.target === md || e.target.closest("[data-x]")) md.remove(); };
    document.body.appendChild(md);
  }
  async function onClick(e) {
    if (e.target.closest("[data-mclose]")) return close();
    if (e.target.closest("[data-mhome]")) { if (dirty) return opts.toast("Ai modificări nesalvate. Apasă 💾 Salvează sau ✕ ca să renunți."); close(true); return opts.home && opts.home(); }
    const t = e.target.closest("[data-mtab]"); if (t) { tab = t.dataset.mtab; render(); root.querySelector(".ofc-body").scrollTop = 0; return; }
    const cb = e.target.closest("input[data-mon]"); if (cb && canWrite) { const x = data.players.find(p => p.name === cb.dataset.mon); if (x) { x.on = cb.checked; changed(); render(); } return; }
    const b = e.target.closest("[data-mact]"); if (!b || b.disabled) return;
    const a = b.dataset.mact;
    if (a === "game") { cur = +b.dataset.i; return render(); }
    if (a === "sel") { sel = sel === b.dataset.n ? null : b.dataset.n; return render(); }
    if (a === "save") return save();
    if (a === "discard") { if (pending) { setData(pending); pending = null; } dirty = false; return render(); }
    if (a === "copy") { const l = location.origin + b.dataset.l; navigator.clipboard && navigator.clipboard.writeText(l).then(() => opts.toast("Link copiat."), () => opts.toast(l)); return; }
    if (a === "archOpen") { if (dirty) return opts.toast("Salvează întâi modificările."); const x = archive[+b.dataset.i]; if (!x) return; arch = { keep: { data, tab, cur, sel }, at: x.finished && x.finished.at || x.at }; data = JSON.parse(JSON.stringify(x)); data.games.forEach(g => { g.pres = g.pres || {}; g.pts = g.pts || {}; }); canWrite = false; tab = "clasament"; cur = 0; sel = null; return render(); }
    if (a === "archExit") { const k = arch.keep; arch = null; ({ data, tab, cur, sel } = k); canWrite = canBase && !data.finished; if (k.pending) setData(k.pending); return render(); }
    if (!canBase) return;
    if (a === "new") { const c = await opts.typed("🔄 Mini turneu nou", "Pornește un mini turneu nou, cu toți jucătorii din POKER LIVE bifați. Cel încheiat rămâne în 📚 Arhivă.", "NOU", "🔄 Da, mini turneu nou"); if (c) { await adminCmd("miniNew", { confirm: c }, "Mini turneu nou pornit."); tab = "jocuri"; cur = 0; render(); } return; }
    if (!canWrite) return;
    if (a === "addGame") { data.games.push({ pres: {}, pts: {}, w1: null, w2: null, fond: null }); cur = data.games.length - 1; changed(); return render(); }
    if (a === "pres") { const g = data.games[cur]; touch(g); g.pres[b.dataset.n] = b.dataset.v === "1"; changed(); return render(); }
    if (a === "add") { const inp = root.querySelector("#mAdd"), n = inp ? inp.value.trim() : ""; if (!n) return opts.toast("Scrie numele."); if (dirty) return opts.toast("Salvează întâi modificările."); const r = await adminCmd("miniAdd", { name: n }, `${n.toUpperCase()} participă.`); if (r && r.created) showLink(r.name, r.link); return; }
    if (a === "block" || a === "unblock") { if (dirty) return opts.toast("Salvează întâi modificările."); if (a === "block" && !(await opts.confirm("🔒 Blochează", `<b>${esc(b.dataset.n)}</b> nu mai intră în aplicație până îl deblochezi. Rămâne în clasament.`, "🔒 Da, blochează"))) return; return adminCmd("pBlock", { name: b.dataset.n, on: a === "block" }, a === "block" ? "Blocat." : "Deblocat: linkul merge din nou."); }
    if (a === "del") { if (dirty) return opts.toast("Salvează întâi modificările."); const n = b.dataset.n; const c = await opts.typed("🗑 Șterge", `<b>${esc(n)}</b> nu mai are acces la aplicație și linkul nu mai merge. Dacă a jucat deja, rămâne în clasament și conturi cu ce a jucat. Îl poți adăuga din nou oricând (primește link nou).`, n, "🗑 Da, șterge"); if (c) adminCmd("pDelete", { name: n, confirm: c }, `${n} a fost șters.`); return; }
    if (a === "final") { if (dirty) return opts.toast("Salvează întâi modificările."); const bad = data.games.some(g => gameInfo(g).bad); if (bad) return opts.toast("Sunt jocuri la care sumele nu dau potul. Corectează-le întâi."); const c = await opts.typed("🏁 FINAL MINI TURNEU", "Mini turneul se închide și se păstrează integral în 📚 Arhivă. După asta nu se mai modifică.", "FINAL", "🏁 Da, închide"); if (c) adminCmd("miniFinal", { confirm: c }, "🏁 Mini turneul s-a încheiat și e salvat în arhivă."); return; }
  }
  function onInput(e) {
    if (!canWrite) return;
    const el = e.target;
    if (el.id === "mMiza") { data.miza = Math.max(0, Math.round(Number(el.value) || 0)); changed(); return refreshCalc(); }
    const g = data.games[cur]; if (!g) return;
    if (el.classList.contains("mpt")) { touch(g); const v = el.value.trim(); if (v === "") delete g.pts[el.dataset.n]; else g.pts[el.dataset.n] = Math.round(Number(v)); changed(); return refreshCalc(); }
    if (el.classList.contains("mm")) { touch(g); const v = el.value.trim(); g[el.dataset.k] = v === "" ? null : Math.round(Number(v)); changed(); return refreshCalc(); }
  }
  function open(p, o) {
    opts = o; canBase = !!p.canEdit;
    if (!dirty) setData(p);
    if (!root) {
      root = document.createElement("div"); root.className = "ofc mini";
      root.innerHTML = `<div class="ofc-head"><div class="ofc-title">🎲 MINI TURNEU LIVE<div class="ofc-status"></div></div><button class="iconbtn" data-mhome aria-label="Home">🏠</button><button class="iconbtn" data-mclose aria-label="Închide">✕</button></div>
        <div class="ofc-tabs"><button class="ofc-tab" data-mtab="jocuri">🎮 Jocuri</button><button class="ofc-tab" data-mtab="clasament">♥ Clasament</button><button class="ofc-tab" data-mtab="conturi">💰 Conturi</button>${canBase ? `<button class="ofc-tab" data-mtab="part">👥 Participanți</button><button class="ofc-tab tmtab" data-mtab="tour">🏁 Mini turneu</button>` : ""}</div>
        <div class="ofc-body"></div><div class="ofc-savebar" hidden></div>`;
      root.addEventListener("click", onClick); root.addEventListener("input", onInput);
      document.body.appendChild(root);
      tab = canWrite ? "jocuri" : "clasament";
      const last = data.games.map(g => gameInfo(g).played).lastIndexOf(true); cur = Math.max(0, last);
      if (canWrite && last >= 0 && gameInfo(data.games[last]).hasMoney && last + 1 < data.games.length) cur = last + 1;
    }
    render();
  }
  let closeArmed = 0;
  function close(force) {
    if (!root) return;
    if (dirty && !force) { if (Date.now() > closeArmed) { closeArmed = Date.now() + 4000; return opts.toast("Ai modificări nesalvate. Apasă ✕ din nou ca să renunți la ele, sau Salvează."); } dirty = false; }
    root.remove(); root = null; arch = null;
  }
  function update(p) {
    if (arch) { arch.keep.pending = p; return; }
    if (dirty) { pending = p; if (root) render(); return; }
    setData(p); if (root) render();
  }
  return { open, update, close, isOpen: () => !!root, hasUnsaved: () => dirty };
})();
