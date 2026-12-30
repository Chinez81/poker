"use strict";
// POKER KY — server fără dependențe externe (Node.js 18+).
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Room, DEFAULT_SETTINGS, structureFor } = require("./engine");
const Push = require("./push");
const { OfficialStore } = require("./official-store");

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, "public");
const rooms = new Map();
// versiunea aplicației: se schimbă când se urcă fișiere noi (telefoanele sunt anunțate să se actualizeze)
const APP_VERSION = (() => {
  const h = crypto.createHash("sha1");
  ["engine.js", "server.js", "public/app.js", "public/admin.js", "public/official.js", "public/style.css", "public/index.html"].forEach(f => { try { h.update(fs.readFileSync(path.join(__dirname, f))); } catch (_) {} });
  return h.digest("hex").slice(0, 10);
})();
const streams = new Map(); // code -> Set of {res, token}

// Linkuri personale semnate: rămân valabile și după ce serverul repornește (masa se reface din link).
const SECRET = process.env.POKER_SECRET || "poker-intre-prieteni-cheie-implicita-2026";
const b64u = buf => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64u = s => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
function sign(code, name, host, extra) {
  const o = { c: code, n: name, h: host ? 1 : 0 };
  if (extra && extra.k) o.k = extra.k;
  if (extra && extra.v) o.v = extra.v; // versiunea linkului: crește doar la ștergerea definitivă (linkurile vechi nu mai merg)
  const body = b64u(JSON.stringify(o));
  const mac = crypto.createHmac("sha256", SECRET).update(body).digest("hex").slice(0, 20);
  return "s." + body + "." + mac;
}
function verify(token) {
  const m = /^s\.([A-Za-z0-9_-]+)\.([a-f0-9]{20})$/.exec(String(token || ""));
  if (!m) return null;
  const mac = crypto.createHmac("sha256", SECRET).update(m[1]).digest("hex").slice(0, 20);
  if (!crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(m[2]))) return null;
  try { const d = JSON.parse(fromB64u(m[1])); if (d && d.c && d.n) { d.n0 = d.n; d.n = canon(d.n); return d; } return null; } catch (_) { return null; }
}
// ---------- notificări pe telefon ----------
const VAPID = Push.vapidKeys(SECRET);
const PUSH_SUBJECT = "mailto:poker-ky@example.com";
const FRIENDS_CODE = "FRIENDS", SIMPLE_CODE = "SIMPLE";
const TABLES = ["POKER8", SIMPLE_CODE, FRIENDS_CODE]; // o singură masă activă odată între acestea
function roomLabel(room) { const c = room.code || room; return c === "POKER8" ? "POKER TOURNAMENT" : c === SIMPLE_CODE ? "POKER SIMPLE GAME" : c === FRIENDS_CODE ? "POKER FRIENDS" : room.practice ? "Poker Training" : "Masa " + c; }
const pushMsgs = new Map(); // endpoint -> ultimul mesaj
const pushSubs = new Map(); // nume (litere mici) -> abonamentul de notificări al telefonului lui
const avatars = new Map();  // nume (litere mici) -> poza de profil (aceeași la toate mesele)
const low = n => String(n || "").toLowerCase();
function pushTo(name, msg) {
  const sub = pushSubs.get(low(name)); if (!sub) return;
  msg.at = Date.now();
  pushMsgs.set(sub.endpoint, msg);
  Push.sendPush(VAPID, sub, PUSH_SUBJECT, status => { if (status === 404 || status === 410) { pushMsgs.delete(sub.endpoint); if (pushSubs.get(low(name)) === sub) pushSubs.delete(low(name)); } });
}
function wireRoom(room) {
  room.notify = (p, kind, custom) => {
    if (p.bot) return;
    const visible = p.conns > 0 && p.visible !== false;
    if (visible) return; // e cu ochii pe masă: primește alertele direct în pagină
    const msg = custom ? { ...custom } : kind === "10s"
      ? { title: "⏰ Mai ai 10 secunde!", body: `${roomLabel(room)}: decide acum, altfel se face automat check sau fold.`, tag: "turn-" + room.code }
      : { title: "♠ E rândul tău!", body: `${roomLabel(room)}: ai ${room.settings.turnSec} secunde să decizi.`, tag: "turn-" + room.code };
    if (!msg.url) msg.url = "/masa/" + room.code;
    pushTo(p.name, msg);
  };
  room.onAdd = p => { const a = avatars.get(low(p.name)); if (a && !p.bot) { p.avatar = a; p.avatarV++; } };
  return room;
}
// cine e online în aplicație (pe ecranul principal sau la orice masă)
const presence = new Map();
function presAdd(name, k) { const n = low(name); const v = Math.max(0, (presence.get(n) || 0) + k); if (v) presence.set(n, v); else presence.delete(n); scheduleAll(); }
const onlineList = () => [...presence.keys()];
let allTimer = null;
function scheduleAll() { if (allTimer) return; allTimer = setTimeout(() => { allTimer = null; for (const c of TABLES) { const r = rooms.get(c); if (r) broadcast(r); } broadcastHubs(); }, 600); }

// Masa permanentă a grupului: jucătorii sunt adăugați din start, fiecare cu linkul lui.
const PRESET = {
  code: "POKER8",
  host: "CHINEZU",
  roster: ["ANDREI", "ANDU", "CHINEZU", "KOSTICA", "MARIUS B", "MARIUS PDM", "MIRCEA", "REMUS"],
};
// punctajul oficial al turneului live (POKER LIVE: doar gazda îl modifică)
const OFFICIAL = new OfficialStore(PRESET.roster, process.env.GITHUB_FILE || "punctaj-oficial.json");
// datele aplicației: persoanele (acces pe mese, blocări), conturile meselor, punctajul Poker Friends (pe GitHub, ramura „punctaj”)
const APPDATA = new OfficialStore({ roster: PRESET.roster.slice(), blocked: [], ver: {}, friends: { list: [], members: [], invited: [], fver: {} }, fscore: { players: [], games: [], finals: [] } }, "aplicatie.json");
const today = () => { const d = new Date(Date.now() + 3 * 3600 * 1000); return d.toISOString().slice(0, 10); }; // ora României (aprox.)
const UP = n => String(n || "").trim().replace(/\s+/g, " ").slice(0, 18).toUpperCase();
const A = () => APPDATA.data;
const TKEY = { POKER8: "tournament", SIMPLE: "simple", FRIENDS: "friends" };
const DEF_COLOR = { POKER8: "verde", SIMPLE: "albastru", FRIENDS: "rosu" };
const ACC_KEYS = ["live", "tournament", "simple", "friends", "mini"];
// datele vechi (lista grupului + prietenii Poker Friends) devin „persoane”, fiecare cu accesul ei
function migratePeople(d) {
  const people = {}, dver = {};
  const members = d.friends && d.friends.members || [];
  (d.roster || PRESET.roster).forEach(n => { n = UP(n); people[n] = { kind: "member", access: { tournament: true, simple: true, friends: inList(members, n) }, blocked: false, tblock: {}, note: "", devices: [], ver: (d.ver || {})[n] || 0 }; });
  (d.blocked || []).forEach(n => { n = UP(n); people[n] = { kind: "member", access: { tournament: true, simple: true, friends: inList(members, n) }, blocked: true, tblock: {}, note: "", devices: [], ver: (d.ver || {})[n] || 0 }; });
  ((d.friends && d.friends.list) || []).forEach(f => { const n = UP(f.name); if (people[n]) return; people[n] = { kind: "guest", access: { friends: true }, blocked: f.status !== "ok", tblock: {}, note: "", devices: (f.devices || []).slice(), ver: f.ver || 0, at: f.at || Date.now() }; });
  Object.entries(d.ver || {}).forEach(([n, v]) => { if (!people[UP(n)]) dver[UP(n)] = v; });
  Object.entries((d.friends && d.friends.fver) || {}).forEach(([n, v]) => { if (!people[UP(n)]) dver[UP(n)] = Math.max(dver[UP(n)] || 0, v); });
  d.people = people; d.dver = Object.assign(d.dver || {}, dver);
}
function fixAppData() {
  const d = APPDATA.data;
  if (!d.people || typeof d.people !== "object") migratePeople(d);
  d.alias = d.alias || {}; d.dver = d.dver || {}; d.tset = d.tset || {}; d.ledger = d.ledger || {};
  const h = d.people[PRESET.host] = d.people[PRESET.host] || { kind: "member", ver: 0 };
  h.kind = "member"; h.blocked = false; h.access = { live: true, tournament: true, simple: true, friends: true }; h.tblock = {};
  Object.values(d.people).forEach(p => { p.access = p.access || {}; p.tblock = p.tblock || {}; p.devices = p.devices || []; p.note = p.note || ""; p.ver = p.ver || 0; });
  TABLES.forEach(c => { const L = d.ledger[c] = d.ledger[c] || {}; L.fee = Math.max(0, Math.round(Number(L.fee) || 0)); L.games = L.games || []; L.history = L.history || []; L.since = L.since || Date.now(); });
  d.fscore = d.fscore || { players: [], games: [], finals: [] };
  if (!d.mini || !d.mini.cur) d.mini = { cur: newMini(50), archive: (d.mini && d.mini.archive) || [] };
}
// 🎲 MINI TURNEU LIVE: la început apar toți jucătorii din POKER LIVE (gazda îi debifează pe cei care nu joacă)
function newMini(miza) {
  const names = ((OFFICIAL && OFFICIAL.data && OFFICIAL.data.players) || PRESET.roster).slice();
  return { at: Date.now(), miza: miza || 50, players: names.map(n => ({ name: n, on: true })), games: Array.from({ length: 5 }, () => ({ pres: {}, pts: {}, w1: null, w2: null, fond: null })) };
}
const inList = (list, n) => (list || []).some(x => String(x).toLowerCase() === String(n || "").toLowerCase());
// numele actual al unei persoane (după redenumire, linkurile vechi duc la numele nou)
function canon(n) { let x = UP(n), i = 0; const al = (APPDATA.data && APPDATA.data.alias) || {}; while (al[x] && i++ < 20) x = al[x]; return x; }
const person = n => (A().people || {})[canon(n)] || null;
const peopleNames = () => Object.keys(A().people).sort((a, b) => a.localeCompare(b, "ro"));
const isGuestName = n => { const p = person(n); return !!(p && p.kind === "guest" && canon(n) !== PRESET.host); };
const liveList = () => (OFFICIAL.data.players || []);
// cine vede POKER LIVE: gazda, cei din lista POKER LIVE și cei cărora gazda le-a bifat accesul
function liveAccess(n) {
  n = canon(n); if (n === PRESET.host) return true;
  const p = person(n); if (!p || p.blocked) return false;
  if (p.access.live === true || p.access.live === false) return p.access.live;
  return inList(liveList(), n);
}
// cine vede MINI TURNEU LIVE: toți cei din aplicație, dacă gazda nu le-a scos bifa
function miniAccess(n) {
  n = canon(n); if (n === PRESET.host) return true;
  const p = person(n); if (!p || p.blocked) return false;
  return p.access.mini !== false;
}
// cine vede TIMERUL: cei cu POKER LIVE sau MINI TURNEU
const timerAccess = n => liveAccess(n) || miniAccess(n);
// cine poate intra la o masă: bifa mesei, fără blocare generală și fără blocare la masa aceea
function hasTable(n, code) {
  n = canon(n); if (n === PRESET.host) return true;
  const p = person(n); if (!p || p.blocked) return false;
  return !!p.access[TKEY[code]] && !p.tblock[code];
}
fixAppData();
let appLoaded = false;
Promise.all([OFFICIAL.load(), APPDATA.load()]).then(() => { fixAppData(); appLoaded = true; oneTimeFixes(); syncPreset(); }).catch(() => { appLoaded = true; });
// corecturi cerute de gazdă, aplicate o singură dată (rămân notate în punctaj, ca să nu se repete)
function oneTimeFixes() {
  const od = OFFICIAL.data; od.fixes = od.fixes || [];
  const id = "kostica-absent-2026-11";
  if (od.fixes.includes(id)) return;
  let n = 0;
  Object.values(od.nights || {}).forEach(nt => {
    if (!["2026-11-13", "2026-11-20"].includes(nt.date)) return;
    const hasPts = Object.values(nt.pts || {}).some(g => g && Number.isFinite(g.KOSTICA));
    if (hasPts || !inList(od.players, "KOSTICA")) return;
    ["absent", "paid", "blk", "pen"].forEach(k => nt[k] = nt[k] || {});
    delete nt.blk.KOSTICA; nt.absent.KOSTICA = true; nt.pen.KOSTICA = true; nt.paid.KOSTICA = "2026-12-04"; n++;
  });
  od.fixes.push(id);
  if (n) console.log("Corectură KOSTICA: absent cu penalizare achitată în " + n + " seri.");
  saveOfficial();
}
function saveApp() { if (!appLoaded && APPDATA.storage === "github") return Promise.resolve(); return APPDATA.save(APPDATA.data).catch(e => console.error("aplicatie.json", e.message)); }
function saveOfficial() { broadcastOfficial(); return OFFICIAL.save(OFFICIAL.data).catch(e => console.error("punctaj", e.message)); }
const isMainHost = d => !!(d && d.h && canon(d.n) === PRESET.host && (d.c === PRESET.code || d.c === FRIENDS_CODE || d.c === SIMPLE_CODE));
const friendGuest = d => !!(d && !isMainHost(d) && isGuestName(d.n));
// verifică dacă un link mai e valabil (persoană blocată, ștearsă sau link vechi)
function linkProblem(d) {
  if (!d) return "Linkul nu este valid.";
  if (isMainHost(d)) return null;
  const p = person(d.n);
  if (/^M[A-Z0-9]{5}$/.test(d.c)) return p && p.blocked ? "Accesul tău a fost oprit de gazdă." : null;
  if (!p || (d.v || 0) !== (p.ver || 0)) return "Linkul acesta nu mai este valabil. Cere gazdei un link nou.";
  if (p.blocked) return "Accesul tău a fost oprit de gazdă.";
  return null;
}
// ---------- cereri: telefon nou (Poker Friends) și acces pierdut (POKER TOURNAMENT) ----------
const devReqs = new Map(), accReqs = new Map(), deniedDevs = new Map(); // telefoane refuzate: nu mai cer din nou 24 de ore
const devDenied = (d, dev) => { const t = deniedDevs.get(d.n + "|" + dev); return !!(t && Date.now() - t < 24 * 3600 * 1000); };
const rid = () => crypto.randomBytes(6).toString("hex");
function cleanReqs() {
  const now = Date.now();
  for (const [k, v] of devReqs) if (now - v.at > 3 * 3600 * 1000) devReqs.delete(k);
  for (const [k, v] of accReqs) if (now - v.at > 3 * 3600 * 1000) accReqs.delete(k);
}
function deviceOk(d, dev) { const p = person(d.n); return !!(p && dev && (p.devices || []).includes(dev)); }
function askDevice(d, dev) {
  cleanReqs();
  dev = String(dev || "").slice(0, 40);
  if (!/^[a-z0-9]{8,40}$/.test(dev)) return;
  const n = canon(d.n);
  for (const v of devReqs.values()) if (v.name === n && v.dev === dev) return;
  if (devReqs.size > 40) devReqs.delete(devReqs.keys().next().value);
  const p = person(n);
  devReqs.set(rid(), { name: n, dev, at: Date.now(), first: !(p && p.devices && p.devices.length) });
  notifyHost("📱 Cerere telefon", `${n} vrea să intre de pe ${p && p.devices && p.devices.length ? "un telefon nou" : "telefonul lui"}. Deschide aplicația ca să accepți.`);
}
function notifyHost(title, body) {
  pushTo(PRESET.host, { title, body, tag: "admin", url: "/" });
  broadcastAll("admin", { at: Date.now() });
  broadcastHubs();
}
// închide conexiunea unui jucător blocat / șters
function kickToken(code, token, msg, ev) {
  const set = streams.get(code);
  if (set) for (const s of [...set]) if (s.token === token) { try { s.res.write("event: " + (ev || "blocked") + "\ndata: " + JSON.stringify({ msg }) + "\n\n"); s.res.end(); } catch (_) {} set.delete(s); }
  const room = rooms.get(code);
  if (room) { const p = room.byToken(token); if (p) { room.removePlayer(token, Date.now()); broadcast(room); } }
}
function kickName(code, name, msg, ev) {
  const room = rooms.get(code);
  const tokens = new Set();
  if (room) room.players.filter(p => p.name.toLowerCase() === String(name).toLowerCase()).forEach(p => tokens.add(p.token));
  const set = streams.get(code); if (set) for (const s of set) { const d = verify(s.token); if (d && d.n.toLowerCase() === String(name).toLowerCase() && !isMainHost(d)) tokens.add(s.token); }
  tokens.forEach(t => kickToken(code, t, msg, ev));
}
// blocat: iese din toate mesele și de pe ecranul principal
function kickEverywhere(name, msg) {
  for (const [code, room] of rooms) if (room.players.some(p => low(p.name) === low(name)) || streams.has(code)) kickName(code, name, msg);
  for (const h of [...hubs]) if (low(h.name) === low(name) && !h.admin) { try { h.res.write("event: blocked\ndata: " + JSON.stringify({ msg }) + "\n\n"); h.res.end(); } catch (_) {} hubs.delete(h); }
}
// mesele POKER TOURNAMENT, POKER SIMPLE GAME și POKER FRIENDS: la fiecare stau cei care au bifa mesei
function syncPreset() { TABLES.forEach(c => { const r = ensureTable(c); broadcast(r); }); }
function tableToken(code, name) {
  const n = canon(name);
  if (n === PRESET.host) return sign(code, n, true);
  const p = person(n), v = p ? p.ver || 0 : 0;
  if (code === FRIENDS_CODE) return p && p.kind === "guest" ? sign(FRIENDS_CODE, n, false, { v }) : sign(FRIENDS_CODE, n, false, { k: "m", v });
  return sign(code, n, false, { v });
}
function syncRoom(room) {
  const code = room.code, now = Date.now();
  room.players.filter(p => !p.bot && !hasTable(p.name, code)).forEach(p => { room.removePlayer(p.token, now); });
  peopleNames().forEach(n => {
    if (!hasTable(n, code)) return;
    const t = tableToken(code, n);
    if (!room.byToken(t) && !room.findByName(n) && room.players.length < room.settings.maxPlayers) { const p = room.addPlayer(n, t, true, true); p.seen = false; }
  });
}
function ensureTable(code) {
  let room = rooms.get(code);
  if (!room) {
    const st = Object.assign({ tableColor: DEF_COLOR[code] }, code === PRESET.code ? {} : { rebuyUntilLevel: 6, rebuyMax: 5 }, A().tset[code] || {});
    if (st.blindStep !== 500 && st.blindStep !== 1000) { st.blindStep = st.stack >= 100000 ? 1000 : 500; st.structure = structureFor(st.blindStep); } // setări vechi: structura nouă, până la nivelul 40
    room = wireRoom(new Room(code, null, st));
    room.manualEnd = true; // jocul se încheie doar când gazda apasă „🏁 Joc încheiat”
    if (code === FRIENDS_CODE) { room.friends = true; room.tournamentRules = true; }
    rooms.set(code, room);
  }
  syncRoom(room);
  const ht = sign(code, PRESET.host, true);
  if (room.hostToken !== ht && room.byToken(ht)) room.hostToken = ht;
  if (!room.hostToken) room.hostToken = ht;
  return room;
}
function syncTables() { TABLES.forEach(c => { const r = rooms.get(c); if (r) { syncRoom(r); broadcast(r); } }); scheduleHubs(); }
// legătura dintre punctajul oficial și lista de jucători
function officialMeta(name) { const d = OFFICIAL.data; d.meta = d.meta || {}; return d.meta[UP(name)] = d.meta[UP(name)] || {}; }
function lastGamesOf(room) {
  if (!room) return [];
  const out = [];
  (room.events || []).forEach(ev => ev.games.forEach(g => out.push({ id: ev.id + "-" + g.gameNo, label: `${ev.name} · jocul ${g.gameNo}`, at: g.at, places: g.places.map(p => ({ name: p.name, place: p.place })) })));
  return out.slice(-10).reverse();
}
function officialPayload() { const p = OFFICIAL.payload(); p.lastGames = lastGamesOf(rooms.get(PRESET.code)); return p; }
function broadcastOfficial() {
  const msg = "event: official\ndata: " + JSON.stringify(officialPayload()) + "\n\n";
  for (const set of streams.values()) for (const s of set) { const d = verify(s.token); if (d && liveAccess(d.n)) { try { s.res.write(msg); } catch (_) {} } }
  for (const h of hubs) if (liveAccess(h.name)) { try { h.res.write(msg); } catch (_) {} }
}
function miniPayload() { return { mini: A().mini, savedAt: APPDATA.savedAt, storage: APPDATA.storage }; }
function broadcastMini() {
  const msg = "event: mini\ndata: " + JSON.stringify(miniPayload()) + "\n\n";
  for (const set of streams.values()) for (const s of set) { const d = verify(s.token); if (d && miniAccess(d.n)) { try { s.res.write(msg); } catch (_) {} } }
  for (const h of hubs) if (miniAccess(h.name)) { try { h.res.write(msg); } catch (_) {} }
}
// la ștergerea unei persoane: dispare din mini turneu doar dacă n-a jucat nimic (altfel rămâne în calcule)
function miniForget(name) {
  const c = A().mini && A().mini.cur; if (!c) return;
  const played = c.games.some(g => (g.pres || {})[name] === true || Number.isFinite((g.pts || {})[name]));
  if (played) c.players.forEach(p => { if (p.name === name) p.on = false; });
  else { c.players = c.players.filter(p => p.name !== name); c.games.forEach(g => { delete (g.pres || {})[name]; delete (g.pts || {})[name]; }); }
}
function broadcastAll(event, data) {
  const msg = "event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n";
  for (const set of streams.values()) for (const s of set) { try { s.res.write(msg); } catch (_) {} }
}
function ensurePreset() { return ensureTable(PRESET.code); }
function ensureSimple() { return ensureTable(SIMPLE_CODE); }
function ensureFriends() { return ensureTable(FRIENDS_CODE); }

// „Poker Training”: masă privată de antrenament cu boți, una pentru fiecare jucător (setări fixe)
function practiceCode(name) {
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const h = crypto.createHmac("sha256", SECRET).update("practice:" + String(name).toLowerCase()).digest();
  return "M" + Array.from(h.subarray(0, 5), b => A[b % A.length]).join("");
}
function ensurePractice(code, name) {
  let room = rooms.get(code);
  if (!room) {
    room = wireRoom(new Room(code, null, { rebuyUntilLevel: 60, rebuyMax: 20, maxPlayers: 8, lateEntry: false }));
    room.practice = true; room.ownerName = name;
    rooms.set(code, room);
  }
  let p = room.findByName(name);
  const t = sign(code, name, true);
  if (!p) p = room.addPlayer(name, t, true, true);
  else p.token = t;
  room.hostToken = t;
  return { room, p };
}

// găsește sau reface masa și jucătorul dintr-un link semnat
function fromSigned(token, code) {
  const d = verify(token);
  if (!d || (code && d.c !== code)) return null;
  if (linkProblem(d)) return null;
  if (TABLES.includes(d.c) && !hasTable(d.n, d.c)) return null;
  let room = rooms.get(d.c);
  if (!room && TABLES.includes(d.c)) room = ensureTable(d.c);
  if (!room && /^M[A-Z0-9]{5}$/.test(d.c) && d.h) return ensurePractice(d.c, d.n);
  if (!room) { room = wireRoom(new Room(d.c, null)); rooms.set(d.c, room); room.addLog("Masa a fost refăcută."); }
  let p = room.byToken(token);
  if (!p) {
    const same = room.findByName(d.n);
    if (same && same.token !== token) { same.token = token; p = same; }
    else {
      // masa e plină de locuri rezervate: eliberăm locul cuiva care nu a intrat deloc
      if (room.players.length >= room.settings.maxPlayers) { const idle = room.players.find(x => !x.bot && !x.seen && x.conns === 0 && x.token !== room.hostToken && (!room.gameRunning() || x.spectator)); if (idle) room.dropPlayer(idle); }
      p = room.addPlayer(d.n, token, true, true);
    }
  }
  if (d.h) room.hostToken = token;
  return { room, p };
}

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json", ".webmanifest": "application/manifest+json" };

function newCode() {
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let c;
  do { c = Array.from({ length: 5 }, () => A[crypto.randomInt(A.length)]).join(""); } while (rooms.has(c));
  return c;
}
function json(res, code, obj) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", c => { data += c; if (data.length > 4e5) { reject(new Error("prea mare")); req.destroy(); } });
    req.on("end", () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(new Error("JSON invalid")); } });
    req.on("error", reject);
  });
}

// linkul personal (cel de pe WhatsApp) al unei persoane: deschide ecranul principal POKER KY
function idLink(name) {
  const n = canon(name), p = person(n);
  if (p && p.kind === "guest" && n !== PRESET.host) return "/masa/" + FRIENDS_CODE + "/" + sign(FRIENDS_CODE, n, false, { v: p.ver || 0 });
  return "/masa/" + PRESET.code + "/" + sign(PRESET.code, n, n === PRESET.host, { v: p ? p.ver || 0 : 0 });
}
const runningTable = () => TABLES.find(c => { const r = rooms.get(c); return r && r.gameRunning(); }) || null;
// ---------- 💰 Taxa Participare și conturile meselor ----------
const RATIO = { 5: 3 / 5, 6: 4 / 6, 7: 4.5 / 7, 8: 5 / 8, 9: 5.5 / 9, 10: 6 / 10 };
let ledgerVer = 1;
const ledger = code => A().ledger[code];
function payout(fee, n, rebuys) {
  if (!(fee > 0) || n < 5) return null;
  const pot = fee * (n + (rebuys || 0)), w1 = Math.round(pot * RATIO[Math.min(10, n)]);
  return { pot, w1, w2: pot - w1 };
}
function moneyView(room) {
  if (!TABLES.includes(room.code)) return null;
  const L = ledger(room.code), out = { fee: L.fee, ledgerV: ledgerVer };
  if (room.started && !room.finished && room.entrants) {
    const n = Object.keys(room.entrants).length, rebuys = Object.values(room.entrants).reduce((a, b) => a + b, 0);
    out.game = { n, rebuys, po: room.hadBots ? null : payout(L.fee, n, rebuys), why: !L.fee ? "fără taxă" : room.hadBots ? "cu boți: fără bani" : n < 5 ? "sub 5 jucători: fără taxă" : "" };
  } else out.preview = [5, 6, 7, 8, 9, 10].map(n => Object.assign({ n }, payout(L.fee, n, 0) || {}));
  return out;
}
// după „🏁 Joc încheiat”: taxa fiecăruia și câștigul locurilor 1 și 2 intră în conturi
function settle(room) {
  if (!TABLES.includes(room.code) || !room.finished || room._settled === room.history.length) return null;
  room._settled = room.history.length;
  const L = ledger(room.code), ent = room.entrants || {}, names = Object.keys(ent);
  const rebuys = Object.values(ent).reduce((a, b) => a + b, 0);
  const po = room.hadBots ? null : payout(L.fee, names.length, rebuys);
  if (!po) return null;
  const st = (room.standings || []).filter(x => x.name in ent);
  const p1 = st.find(x => x.place === 1) || st[0], p2 = st.filter(x => x !== p1).sort((a, b) => a.place - b.place)[0];
  const paid = {}; names.forEach(n => paid[n] = L.fee * (1 + ent[n]));
  const g = { at: Date.now(), fee: L.fee, n: names.length, rebuys, pot: po.pot, paid, w1: p1 ? { name: p1.name, amt: po.w1 } : null, w2: p2 ? { name: p2.name, amt: po.w2 } : null, label: room.event ? (room.event.type === "turneu" ? `${room.event.name} · jocul ${room.gameNo}` : room.event.name) : "Joc" };
  L.games.push(g); if (L.games.length > 2000) L.games.shift();
  ledgerVer++; saveApp();
  room.addLog(`💰 Taxa: ${po.pot} lei în pot. ${g.w1 ? `${g.w1.name} câștigă ${g.w1.amt} lei` : ""}${g.w2 ? `, ${g.w2.name} câștigă ${g.w2.amt} lei` : ""}.`);
  return g;
}
// informații în plus pentru fiecare telefon: cine e organizatorul, cine e online, banii, lista pentru gazdă
function decorate(vw, token, room) {
  vw.appVersion = APP_VERSION;
  const d = verify(token);
  vw.admin = isMainHost(d);
  vw.friendsRoom = room.code === FRIENDS_CODE;
  vw.mainRoom = room.code === PRESET.code;
  vw.simpleRoom = room.code === SIMPLE_CODE;
  vw.tableRoom = TABLES.includes(room.code);
  vw.roomLabel = roomLabel(room);
  vw.guest = friendGuest(d);
  vw.online = onlineList();
  vw.money = moneyView(room);
  const run = runningTable();
  vw.otherRunning = run && run !== room.code && TABLES.includes(room.code) ? roomLabel(run) : null;
  if (vw.admin) {
    cleanReqs(); vw.adminReqs = devReqs.size + [...accReqs.values()].filter(x => x.status === "pending").length;
    if (vw.tableRoom) vw.people = peopleNames().filter(n => n !== PRESET.host && !person(n).blocked).map(n => { const p = person(n); return { name: n, guest: p.kind === "guest", link: idLink(n), access: !!p.access[TKEY[room.code]], tblock: !!p.tblock[room.code], phones: p.devices.length }; });
  }
  return vw;
}
// ---------- ecranul principal (Home) ----------
const hubs = new Set(); // {res, name, admin, guest, token}
function hubState(h) {
  const n = canon(h.name);
  const st = { name: n, admin: h.admin, guest: isGuestName(n), appVersion: APP_VERSION, running: null, invites: [], adminReqs: 0, access: {} };
  st.access.live = liveAccess(n); st.access.mini = miniAccess(n); st.access.timer = timerAccess(n); TABLES.forEach(c => st.access[TKEY[c]] = hasTable(n, c));
  const run = runningTable();
  if (run) st.running = { code: run, label: roomLabel(run), canEnter: hasTable(n, run) };
  TABLES.forEach(c => {
    const room = rooms.get(c); if (!room || !room.inviteActive() || !hasTable(n, c)) return;
    const p = room.findByName(n);
    if (p && room.invitedPending(p.token)) st.invites.push({ code: c, label: roomLabel(c), by: room.invite.by, at: room.invite.at });
  });
  if (h.admin) { cleanReqs(); st.adminReqs = devReqs.size + [...accReqs.values()].filter(x => x.status === "pending").length; }
  return st;
}
let hubTimer = null;
function broadcastHubs() {
  for (const h of hubs) { try { h.res.write("data: " + JSON.stringify(hubState(h)) + "\n\n"); } catch (_) {} }
}
function scheduleHubs() { if (hubTimer) return; hubTimer = setTimeout(() => { hubTimer = null; broadcastHubs(); }, 500); }
// verifică un link: blocat, telefon neaprobat, fără acces la masă
function accessProblem(d, dev, code) {
  if (!d) return null;
  const prob = linkProblem(d); if (prob) return { status: 403, body: { error: prob, blocked: true } };
  if (friendGuest(d) && !deviceOk(d, dev)) {
    if (devDenied(d, dev)) return { status: 403, body: { error: "Gazda nu a aprobat intrarea de pe acest telefon.", blocked: true } };
    askDevice(d, dev); return { status: 403, body: { error: "Așteaptă aprobarea gazdei.", needApproval: true } };
  }
  if (TABLES.includes(code) && !hasTable(d.n, code)) return { status: 403, body: { error: `Nu ai acces la ${roomLabel(code)}.`, notInvited: true } };
  return null;
}
function broadcast(room) {
  if (TABLES.includes(room.code)) scheduleHubs();
  const set = streams.get(room.code);
  if (!set) return;
  const now = Date.now();
  for (const s of set) {
    try { const vw = decorate(room.view(s.token, now), s.token, room); s.res.write("data: " + JSON.stringify(vw) + "\n\n"); } catch (e) { console.error("broadcast", room.code, e.message); }
  }
}

function sendTo(room, token, event, data) {
  const set = streams.get(room.code);
  if (!set) return;
  const msg = "event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n";
  for (const s of set) if (s.token === token) { try { s.res.write(msg); } catch (_) {} }
}
// servere ICE pentru voce: STUN public gratuit; un releu TURN se poate adăuga din Render (TURN_URL, TURN_USER, TURN_PASS)
const ICE_SERVERS = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];
if (process.env.TURN_URL) ICE_SERVERS.push({ urls: process.env.TURN_URL.split(","), username: process.env.TURN_USER || "", credential: process.env.TURN_PASS || "" });

function serveStatic(req, res) {
  let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p === "/" || p === "/punctaj" || p === "/acces" || p.startsWith("/masa/")) p = "/index.html";
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); return res.end("Pagina nu există."); }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(buf);
  });
}

async function api(req, res, url) {
  const route = url.pathname.slice(5);
  const now = Date.now();

  if (req.method === "GET" && route === "defaults") return json(res, 200, DEFAULT_SETTINGS);

  if (req.method === "GET" && route === "official") {
    const d = verify(url.searchParams.get("token"));
    const ap = d ? accessProblem(d, url.searchParams.get("dev"), "LIVE") : null;
    if (ap) return json(res, ap.status, ap.body);
    if (!d || !liveAccess(d.n)) return json(res, 403, { error: "POKER LIVE se vede doar de jucătorii din lista lui. Cere gazdei acces." });
    const p = officialPayload();
    p.canEdit = isMainHost(d); p.me = canon(d.n);
    return json(res, 200, p);
  }
  if (req.method === "POST" && route === "official") {
    let body; try { body = await readBody(req); } catch (e) { return json(res, 400, { error: e.message }); }
    if (!isMainHost(verify(body.token))) return json(res, 403, { error: "Doar organizatorul poate modifica POKER LIVE." });
    const d = body.data;
    if (!d || typeof d !== "object" || typeof d.nights !== "object" || JSON.stringify(d).length > 400000) return json(res, 400, { error: "Date invalide." });
    try {
      if (OFFICIAL.data.finished) return json(res, 400, { error: "Turneul e încheiat (🏁 FINAL TURNEU). Pentru unul nou: 🏁 Turneu → 🔄 Turneu nou." });
      const data = Object.assign({}, OFFICIAL.data, { nights: d.nights });
      if (Number(d.seri) >= 20 && Number(d.seri) <= 60) data.seri = Math.round(Number(d.seri));
      // deblocare: perioada de blocare se închide azi (serile lipsă au primit deja varianta aleasă)
      if (body.unblock) { const m = officialMeta(body.unblock); delete m.blocked; (m.off || []).forEach(iv => { if (!iv[1]) iv[1] = today(); }); }
      const r = await OFFICIAL.save(data);
      broadcastOfficial();
      return json(res, 200, r);
    } catch (e) {
      broadcastOfficial();
      return json(res, 502, { error: e.message });
    }
  }
  // 🎲 MINI TURNEU LIVE
  if (req.method === "GET" && route === "mini") {
    const d = verify(url.searchParams.get("token"));
    const ap = d ? accessProblem(d, url.searchParams.get("dev"), "MINI") : null;
    if (ap) return json(res, ap.status, ap.body);
    if (!d || !miniAccess(d.n)) return json(res, 403, { error: "Nu ai acces la MINI TURNEU LIVE. Cere gazdei acces." });
    const p = miniPayload(); p.me = canon(d.n); p.canEdit = isMainHost(d);
    if (p.canEdit) { p.links = {}; A().mini.cur.players.forEach(x => { const q = person(x.name); p.links[x.name] = q ? { link: idLink(x.name), guest: q.kind === "guest", blocked: !!q.blocked } : null; }); }
    return json(res, 200, p);
  }
  if (req.method === "POST" && route === "mini") {
    let body; try { body = await readBody(req); } catch (e) { return json(res, 400, { error: e.message }); }
    if (!isMainHost(verify(body.token))) return json(res, 403, { error: "Doar organizatorul poate modifica MINI TURNEUL." });
    const c = A().mini.cur, d = body.data;
    if (c.finished) return json(res, 400, { error: "Mini turneul e încheiat. Pornește unul nou: 🏁 Mini turneu → 🔄 Mini turneu nou." });
    if (!d || !Array.isArray(d.games) || !Array.isArray(d.players) || JSON.stringify(d).length > 300000) return json(res, 400, { error: "Date invalide." });
    const num = v => v === null || v === "" || v === undefined ? null : (Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);
    c.miza = Math.max(0, num(d.miza) || 0);
    c.players = d.players.filter(x => x && x.name).map(x => ({ name: UP(x.name), on: !!x.on })).slice(0, 60);
    c.games = d.games.slice(0, 200).map(g => {
      const pres = {}, pts = {};
      Object.entries((g && g.pres) || {}).forEach(([k, v]) => { pres[UP(k)] = !!v; });
      Object.entries((g && g.pts) || {}).forEach(([k, v]) => { const n = num(v); if (n !== null) pts[UP(k)] = n; });
      return { pres, pts, w1: num(g && g.w1), w2: num(g && g.w2), fond: num(g && g.fond) };
    });
    try { await APPDATA.save(APPDATA.data); } catch (e) { broadcastMini(); return json(res, 502, { error: e.message }); }
    broadcastMini();
    return json(res, 200, { ok: true, savedAt: APPDATA.savedAt, storage: APPDATA.storage });
  }
  // ⏱ TIMER: îl văd toți cei cu POKER LIVE sau MINI TURNEU; comenzile le dă cine „ține ceasul”
  // butoanele din notificare (⏭ NEXT / ⏹ Oprește), apăsate de pe ecranul telefonului
  if (req.method === "POST" && route === "timerAct") {
    let body; try { body = await readBody(req); } catch (e) { return json(res, 400, { error: e.message }); }
    const d = timerActCheck(body.t), t = timerState();
    if (!d) return json(res, 403, { error: "Butonul nu mai este valabil." });
    if (d.h !== timerHolder()) return json(res, 409, { error: "Ceasul îl ține acum altcineva." });
    const op = body.op === "stop" ? "stop" : "next";
    if (op === "next" && d.s !== (t.seq || 0)) return json(res, 200, { ok: true, already: true }); // NEXT deja apăsat pentru alarma asta
    try { return json(res, 200, { ok: true, timer: timerCmd(op, {}, Date.now(), d.h) }); } catch (e) { return json(res, 400, { error: e.message }); }
  }
  if (req.method === "POST" && route === "timer") {
    let body; try { body = await readBody(req); } catch (e) { return json(res, 400, { error: e.message }); }
    const d = verify(body.token);
    const ap = d ? accessProblem(d, body.dev, "TIMER") : null; if (ap) return json(res, ap.status, ap.body);
    if (!d || !timerAccess(d.n)) return json(res, 403, { error: "Nu ai acces la timer." });
    try { return json(res, 200, { ok: true, timer: timerCmd(String(body.op || "get"), body, Date.now(), canon(d.n)) }); }
    catch (e) { return json(res, 400, { error: e.message }); }
  }
  if (req.method === "GET" && route === "roster") return json(res, 200, { names: peopleNames().filter(n => n !== PRESET.host && person(n).kind === "member" && !person(n).blocked) });
  if (req.method === "GET" && route === "accessStatus") {
    const r = accReqs.get(String(url.searchParams.get("id") || ""));
    if (!r) return json(res, 200, { status: "expired" });
    return json(res, 200, { status: r.status, url: r.status === "ok" ? idLink(r.name) : null });
  }
  if (req.method === "GET" && route === "fscore") {
    const people = peopleNames().filter(n => hasTable(n, FRIENDS_CODE));
    return json(res, 200, Object.assign({}, A().fscore, { people }));
  }
  // conturile unei mese (Taxa Participare): doar cine are acces la masă
  if (req.method === "GET" && route === "ledger") {
    const code = String(url.searchParams.get("code") || "").toUpperCase(), d = verify(url.searchParams.get("token"));
    if (!TABLES.includes(code) || !d) return json(res, 403, { error: "Fără acces." });
    const ap = accessProblem(d, url.searchParams.get("dev"), code); if (ap) return json(res, ap.status, ap.body);
    const L = ledger(code);
    return json(res, 200, { code, label: roomLabel(code), fee: L.fee, since: L.since, games: L.games, history: L.history, me: canon(d.n), canEdit: isMainHost(d), v: ledgerVer });
  }
  if (req.method === "GET" && route === "ice") return json(res, 200, { iceServers: ICE_SERVERS });
  if (req.method === "GET" && route === "vapid") return json(res, 200, { key: VAPID.publicB64 });
  if (req.method === "GET" && route === "pushmsg") {
    const msg = pushMsgs.get(String(url.searchParams.get("endpoint") || ""));
    return json(res, 200, msg && Date.now() - msg.at < 120000 ? msg : { title: "♠ POKER KY", body: "Se întâmplă ceva la masă.", url: "/" });
  }
  if (req.method === "GET" && route === "avatar") {
    const room = rooms.get(String(url.searchParams.get("code") || "").toUpperCase());
    const p = room && room.players.find(x => x.id === url.searchParams.get("id"));
    if (!p || !p.avatar) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "Content-Type": p.avatar.type, "Cache-Control": "public, max-age=86400" });
    return res.end(p.avatar.buf);
  }

  if (req.method === "GET" && route === "stream") {
    const code = String(url.searchParams.get("code") || "").toUpperCase();
    const token = String(url.searchParams.get("token") || "");
    const sd = verify(token);
    const ap = accessProblem(sd, url.searchParams.get("dev"), code); if (ap) return json(res, ap.status, ap.body);
    let room = rooms.get(code);
    let p = room && room.byToken(token);
    if (!p) { const r = fromSigned(token, code); if (r) { room = r.room; p = r.p; } }
    if (!p) return json(res, 404, { error: "Masa sau jucătorul nu există." });
    room.onConnect(p);
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.write("retry: 2000\n\n");
    const entry = { res, token };
    if (!streams.has(code)) streams.set(code, new Set());
    streams.get(code).add(entry);
    p.conns++;
    room.touched = now;
    const pname = p.name; presAdd(pname, 1);
    broadcast(room);
    if (sd && timerAccess(sd.n) && A().timer) res.write("event: timer\ndata: " + JSON.stringify(timerView()) + "\n\n");
    const ping = setInterval(() => { try { res.write(": ping\n\n"); } catch (_) {} }, 20000);
    req.on("close", () => {
      clearInterval(ping); presAdd(pname, -1);
      const set = streams.get(code); if (set) set.delete(entry);
      const pl = room.byToken(token); if (pl) pl.conns = Math.max(0, pl.conns - 1);
      broadcast(room);
    });
    return;
  }
  // ecranul principal: actualizări în timp real (cine joacă, invitații, cereri)
  if (req.method === "GET" && route === "hubstream") {
    const token = String(url.searchParams.get("token") || ""), d = verify(token);
    if (!d || !(d.c === PRESET.code || d.c === FRIENDS_CODE)) return json(res, 404, { error: "Linkul nu este valid.", blocked: true });
    const ap = accessProblem(d, url.searchParams.get("dev"), "HUB"); if (ap) return json(res, ap.status, ap.body);
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.write("retry: 3000\n\n");
    const h = { res, name: d.n, admin: isMainHost(d), guest: friendGuest(d), token };
    hubs.add(h); presAdd(d.n, 1);
    res.write("data: " + JSON.stringify(hubState(h)) + "\n\n");
    if (timerAccess(h.name) && A().timer) res.write("event: timer\ndata: " + JSON.stringify(timerView()) + "\n\n");
    const ping = setInterval(() => { try { res.write(": ping\n\n"); } catch (_) {} }, 20000);
    req.on("close", () => { clearInterval(ping); hubs.delete(h); presAdd(d.n, -1); });
    return;
  }

  if (req.method !== "POST") return json(res, 405, { error: "Metodă nepermisă." });
  let body;
  try { body = await readBody(req); } catch (e) { return json(res, 400, { error: e.message }); }

  try {
    // ---------- cereri fără masă: acces pierdut ----------
    if (route === "accessReq") {
      const name = UP(body.name);
      const pp = person(name);
      if (!pp || pp.kind !== "member" || pp.blocked || name === PRESET.host) throw new Error("Alege numele tău din listă.");
      cleanReqs();
      for (const [k, v] of accReqs) if (v.name === name && v.status === "pending") return json(res, 200, { id: k });
      if (accReqs.size > 40) accReqs.delete(accReqs.keys().next().value);
      const id = rid() + rid();
      accReqs.set(id, { name, at: now, status: "pending" });
      notifyHost("🔑 Cerere de acces", `${name} cere acces în aplicație. Deschide aplicația ca să accepți.`);
      return json(res, 200, { id });
    }
    // ---------- meniul organizatorului ----------
    if (route.startsWith("adm_")) {
      if (!isMainHost(verify(body.token))) return json(res, 403, { error: "Doar organizatorul poate face asta." });
      return json(res, 200, await adminRoute(route.slice(4), body, now));
    }
    if (route === "create") {
      const code = newCode();
      const room = wireRoom(new Room(code, null, body.settings));
      const name = String(body.name || "").trim().slice(0, 18) || "Gazda";
      const p = room.addPlayer(name, sign(code, name, true), true, true);
      room.hostToken = p.token;
      rooms.set(code, room);
      return json(res, 200, { code, token: p.token });
    }
    const codeIn = String(body.code || "").toUpperCase();
    const bd = body.token ? verify(body.token) : null;
    if (bd && !route.startsWith("hub")) { const ap = accessProblem(bd, body.dev, codeIn); if (ap) return json(res, ap.status, ap.body); }
    // ---------- ecranul principal ----------
    if (route.startsWith("hub")) {
      if (!bd || !(bd.c === PRESET.code || bd.c === FRIENDS_CODE)) return json(res, 403, { error: "Linkul nu este valid.", blocked: true });
      const ap = accessProblem(bd, body.dev, "HUB"); if (ap) return json(res, ap.status, ap.body);
      return json(res, 200, hubRoute(route.slice(3), bd, body, now));
    }
    let room = rooms.get(codeIn);
    if (body.token && (!room || !room.byToken(body.token))) { const r = fromSigned(body.token, codeIn); if (r) room = r.room; }
    if (!room && codeIn === PRESET.code) room = ensurePreset();
    if (!room && codeIn === FRIENDS_CODE) room = ensureFriends();
    if (!room && codeIn === SIMPLE_CODE) room = ensureSimple();
    if (!room) return json(res, 404, { error: "Masa nu mai există. Gazda poate crea una nouă sau poate trimite din nou linkurile." });
    room.touched = now;

    if (route === "join") {
      const existing = body.token && room.byToken(body.token);
      if (existing) { broadcast(room); return json(res, 200, { code: room.code, token: existing.token }); }
      if (room.practice) throw new Error("Aceasta este masa de antrenament a altui jucător.");
      if (TABLES.includes(room.code)) throw new Error("La această masă se intră doar cu linkul personal primit de la gazdă.");
      const name = String(body.name || "").trim().slice(0, 18);
      if (!name) throw new Error("Scrie-ți numele.");
      const same = room.findByName(name);
      if (same) {
        if (same.conns > 0) throw new Error("Numele „" + same.name + "” este deja folosit de cineva conectat. Alege alt nume.");
        broadcast(room);
        return json(res, 200, { code: room.code, token: same.token }); // își reia locul
      }
      const p = room.addPlayer(name, sign(room.code, name, false), false, true);
      broadcast(room);
      return json(res, 200, { code: room.code, token: p.token });
    }

    const p = room.byToken(body.token);
    if (!p) return json(res, 403, { error: "Nu ești la această masă." });
    const host = p.token === room.hostToken;
    const needHost = () => { if (!host) throw new Error("Doar gazda poate face asta."); };

    // o singură masă activă: POKER TOURNAMENT, POKER SIMPLE GAME sau Poker Friends
    const run = runningTable();
    if (TABLES.includes(room.code) && run && run !== room.code && (route === "start" || route === "restart" || (route === "event" && body.startNow)))
      throw new Error(`La ${roomLabel(run)} se joacă acum. Oprește întâi jocul de acolo.`);
    if (TABLES.includes(room.code) && ["addplayer", "rename"].includes(route)) throw new Error("Jucătorii se adaugă din 👑 Meniul gazdei.");
    if (TABLES.includes(room.code) && route === "bot" && ledger(room.code).fee > 0) throw new Error("Boții se pot adăuga doar când Taxa Participare este 0.");
    if (room.practice && ["restore", "settings", "event", "addplayer", "approve", "makehost", "rename", "setchips", "shuffle"].includes(route)) {
      if (route === "restore") return json(res, 200, { ok: true });
      throw new Error("La masa de antrenament setările sunt fixe: poți doar să joci și să adaugi boți.");
    }
    switch (route) {
      case "friendsEnter": {
        const d = verify(p.token);
        if (!d || !hasTable(d.n, FRIENDS_CODE)) throw new Error("Nu ai acces la POKER FRIENDS.");
        ensureFriends();
        return json(res, 200, { url: "/masa/" + FRIENDS_CODE + "/" + tableToken(FRIENDS_CODE, d.n) });
      }
      case "practice": {
        const d = verify(p.token);
        const name = d ? d.n : p.name;
        const code = practiceCode(name);
        const r = ensurePractice(code, name);
        return json(res, 200, { code, token: r.p.token, url: "/masa/" + code + "/" + r.p.token });
      }
      case "practiceStart": {
        needHost();
        if (!room.practice) throw new Error("Doar la masa de antrenament.");
        room.settings = require("./engine").sanitizeSettings({ ...DEFAULT_SETTINGS, rebuyUntilLevel: 60, rebuyMax: 20, maxPlayers: 8 });
        if (room.started && !room.finished) room.abortGame();
        if (room.players.filter(x => x.bot).length === 0) room.addBot();
        room.newEvent("simplu", false, 1, now);
        room.start(now);
        break;
      }
      case "invite": {
        needHost();
        if (room.practice || !TABLES.includes(room.code)) throw new Error("La această masă nu se trimit invitații de acest fel.");
        if (body.cancel) { room.cancelInvite(); break; }
        let only = null;
        if (body.name) { const t = room.findByName(body.name); if (!t) throw new Error("Jucătorul nu este la această masă."); only = [t.token]; }
        const list = room.sendInvite(p.name, now, only);
        list.forEach(x => pushTo(x.name, { title: `🃏 Hai la joc! ${roomLabel(room)}`, body: `${p.name} te invită la joc. Atinge aici și apasă „Particip”.`, tag: "invite-" + room.code, url: "/" }));
        break;
      }
      case "inviteReply": {
        room.answerInvite(p, !!body.ok);
        const host = room.byToken(room.hostToken);
        if (host && host !== p) try { room.notify(host, "answer", { title: body.ok ? `✅ ${p.name} participă` : `❌ ${p.name} nu poate`, body: "Răspuns la invitația ta.", tag: "answer-" + room.code }); } catch (_) {}
        break;
      }
      case "act": room.act(p.token, body.type, body.amount, now); break;
      case "chat": room.addChat(p, body.text); break;
      case "emoji": room.emoji(p, body.e, now); break;
      case "leave": room.removePlayer(p.token, now); break;
      case "rebuy": room.rebuy(p, now); break;
      case "seat": room.chooseSeat(p, body.seat); break;
      // blindurile jocului: din 500 în 500 (50.000 fise) sau din 1.000 în 1.000 (100.000 fise)
      case "blindStep": {
        needHost();
        if (room.started && !room.finished) throw new Error("Blindurile se aleg înainte de joc.");
        const step = Number(body.step) === 1000 ? 1000 : 500;
        const { sanitizeSettings } = require("./engine");
        room.settings = sanitizeSettings({ blindStep: step, stack: step * 100, structure: structureFor(step) }, room.settings);
        if (TABLES.includes(room.code)) { A().tset[room.code] = room.settings; saveApp(); }
        room.addLog(`Gazda a ales blindurile ${step === 1000 ? "1.000/2.000 cu 100.000 fise" : "500/1.000 cu 50.000 fise"}.`);
        break;
      }
      case "settings": {
        needHost();
        if (room.practice) throw new Error("La masa de antrenament setările sunt fixe.");
        const { sanitizeSettings } = require("./engine");
        room.settings = sanitizeSettings(body.settings, room.settings);
        if (TABLES.includes(room.code)) { A().tset[room.code] = room.settings; saveApp(); }
        room.addLog("Gazda a schimbat setările mesei" + (room.started && !room.finished ? " (se aplică de la mâna sau nivelul următor)." : "."));
        break;
      }
      case "start": needHost(); if (room.started && !room.finished) throw new Error("Jocul a început deja."); room.start(now); break;
      // 🏁 Joc încheiat: rezultatul se confirmă și banii intră în conturi
      case "stop": case "endgame": {
        needHost();
        if (!room.started || room.finished) throw new Error("Nu se joacă acum.");
        if (TABLES.includes(room.code)) { room.confirmEnd(now); settle(room); }
        else room.stopGame(now);
        break;
      }
      case "fee": {
        needHost();
        if (!TABLES.includes(room.code)) throw new Error("Taxa există doar la mesele grupului.");
        if (room.gameRunning()) throw new Error("Taxa nu se poate schimba în timpul jocului.");
        const fee = Math.round(Number(body.fee));
        if (!Number.isFinite(fee) || fee < 0 || fee > 100000) throw new Error("Scrie o sumă validă (0 = fără taxă).");
        if (fee > 0 && room.players.some(x => x.bot)) throw new Error("Scoate întâi boții: la jocul cu taxă nu se joacă cu boți.");
        ledger(room.code).fee = fee; ledgerVer++; saveApp();
        room.addLog(fee ? `Gazda a pus Taxa Participare: ${fee} lei de jucător, la fiecare joc.` : "Gazda a scos Taxa Participare (0 lei).");
        break;
      }
      case "ledgerReset": {
        needHost();
        if (!TABLES.includes(room.code)) throw new Error("Doar la mesele grupului.");
        if (room.gameRunning()) throw new Error("Resetul se face după ce se termină jocul.");
        const L = ledger(room.code);
        L.history.push({ from: L.since, to: now, games: L.games }); while (L.history.length > 20) L.history.shift();
        L.games = []; L.since = now; ledgerVer++; saveApp();
        room.addLog("Gazda a resetat conturile mesei (istoricul a fost păstrat).");
        break;
      }
      // gazda oprește microfonul unui jucător
      case "mute": {
        needHost();
        const target = room.players.find(x => x.id === body.playerId);
        if (!target) throw new Error("Jucătorul nu mai este la masă.");
        target.talking = false;
        sendTo(room, target.token, "mute", { by: p.name });
        room.addLog(`Gazda a oprit microfonul lui ${target.name}.`);
        break;
      }
      case "restart": needHost(); room.restart(now); break;
      case "bot": needHost(); if (room.players.length >= room.settings.maxPlayers || (room.practice && room.players.filter(x => x.bot).length >= 7)) throw new Error(room.practice ? "Poți avea cel mult 7 boți." : "Masa este plină."); room.addBot(); break;
      case "removebots": needHost(); room.removeBots(now); break;
      case "abort": needHost(); if (room.started && !room.finished) { room.abortGame(); room.addLog("Gazda a oprit jocul (fără rezultat) și s-a întors la meniul inițial."); } break;
      case "extra": room.extraTime(p.token, now); break;
      case "event": {
        needHost();
        const fixed = room.code === PRESET.code ? "turneu" : room.code === SIMPLE_CODE || room.code === FRIENDS_CODE ? "simplu" : null;
        const ev = room.newEvent(fixed || body.type, fixed === "simplu" ? false : body.scoring, body.totalGames, now);
        if (room.code === SIMPLE_CODE || room.code === FRIENDS_CODE) ev.rebuy = !!body.rebuy; // la Simple și Friends gazda alege: cu rebuy sau fără
        if (body.startNow) room.start(now);
        break;
      }
      case "avatar": {
        room.setAvatar(p, body.data);
        if (TABLES.includes(room.code) || room.practice) setGlobalAvatar(p.name, p.avatar);
        break;
      }
      case "sit": room.setSit(p, body.mode); break;
      case "push": {
        const sub = body.sub;
        if (sub && typeof sub.endpoint === "string" && /^https:\/\//.test(sub.endpoint)) { p.push = { endpoint: sub.endpoint, keys: sub.keys || {} }; pushSubs.set(low(p.name), p.push); }
        else p.push = null;
        return json(res, 200, { ok: true });
      }
      case "visible": p.visible = !!body.visible; return json(res, 200, { ok: true });
      case "talk": p.talking = !!body.on; break; // microfon pornit / oprit (se vede 🎤 la masă)
      case "rtc": {
        // mesajele de legătură pentru voce (offer / answer / ice / bye) merg direct la celălalt jucător
        const target = room.players.find(x => x.id === body.to);
        if (!target || !body.data || JSON.stringify(body.data).length > 20000) return json(res, 400, { error: "Mesaj invalid." });
        sendTo(room, target.token, "rtc", { from: p.id, data: body.data });
        return json(res, 200, { ok: true });
      }
      case "approve": {
        needHost();
        const target = room.players.find(x => x.id === body.playerId);
        if (target) room.approve(target, !!body.ok);
        break;
      }
      case "addplayer": {
        needHost();
        const name = String(body.name || "").trim().slice(0, 18);
        if (!name) throw new Error("Scrie numele jucătorului.");
        if (room.findByName(name)) throw new Error("Există deja un jucător cu numele acesta.");
        room.addPlayer(name, sign(room.code, name, false), false, true);
        break;
      }
      case "restore": {
        needHost();
        (Array.isArray(body.roster) && room.code !== PRESET.code && room.code !== FRIENDS_CODE ? body.roster.slice(0, 10) : []).forEach(n => {
          n = String(n || "").trim().slice(0, 18);
          if (n && !room.findByName(n) && room.players.length < room.settings.maxPlayers) room.addPlayer(n, sign(room.code, n, false), false, true);
        });
        if (body.settings && body.v === require("./engine").SETTINGS_VERSION && !(room.started && !room.finished)) room.settings = require("./engine").sanitizeSettings(body.settings, room.settings);
        break;
      }
      case "pause": needHost(); room.togglePause(now); break;
      case "shuffle": needHost(); if (room.started && !room.finished) throw new Error("Locurile se amestecă doar între jocuri."); room.shuffleSeats(); break;
      case "setchips": {
        needHost();
        const target = room.players.find(x => x.id === body.playerId);
        if (!target) throw new Error("Jucătorul nu mai este la masă.");
        room.setChips(target, body.chips);
        break;
      }
      case "kick": {
        needHost();
        const target = room.players.find(x => x.id === body.playerId);
        if (target && target.token !== room.hostToken) room.removePlayer(target.token, now);
        break;
      }
      case "makehost": {
        needHost();
        const target = room.players.find(x => x.id === body.playerId);
        if (target) { room.hostToken = target.token; room.addLog(`${target.name} este acum gazda mesei.`); }
        break;
      }
      case "rename": {
        const nm = String(body.name || "").trim().slice(0, 18);
        if (nm) p.name = nm;
        break;
      }
      default: return json(res, 404, { error: "Necunoscut." });
    }
    broadcast(room);
    return json(res, 200, { ok: true });
  } catch (e) {
    return json(res, 400, { error: e.message || "Eroare." });
  }
}

// ---------- ecranul principal: intrarea la mese, răspunsuri la invitații, setările mele ----------
function setGlobalAvatar(name, av) {
  if (av) avatars.set(low(name), av); else avatars.delete(low(name));
  for (const room of rooms.values()) {
    let ch = false;
    room.players.forEach(p => { if (!p.bot && low(p.name) === low(name) && p.avatar !== av) { p.avatar = av || null; p.avatarV++; ch = true; } });
    if (ch) broadcast(room);
  }
}
function hubRoute(cmd, d, body, now) {
  const admin = isMainHost(d), name = canon(d.n);
  if (cmd === "Go") {
    const t = String(body.target || "");
    if (t === "training") { const code = practiceCode(name); const r = ensurePractice(code, name); return { code, token: r.p.token }; }
    const code = Object.keys(TKEY).find(c => TKEY[c] === t);
    if (!code) throw new Error("Necunoscut.");
    if (!hasTable(name, code)) return { notInvited: true, label: roomLabel(code) };
    ensureTable(code);
    return { code, token: tableToken(code, name) };
  }
  if (cmd === "Answer") {
    const room = rooms.get(String(body.code || "")); if (!room || !TABLES.includes(room.code)) throw new Error("Invitația nu mai este valabilă.");
    const p = room.findByName(name); if (!p) throw new Error("Nu ești la această masă.");
    room.answerInvite(p, !!body.ok);
    pushTo(PRESET.host, { title: body.ok ? `✅ ${name} participă` : `❌ ${name} nu poate`, body: `Răspuns la invitația ta (${roomLabel(room)}).`, tag: "answer-" + room.code, url: "/" });
    broadcast(room);
    return { ok: true };
  }
  if (cmd === "Push") {
    const sub = body.sub;
    if (sub && typeof sub.endpoint === "string" && /^https:\/\//.test(sub.endpoint)) pushSubs.set(low(name), { endpoint: sub.endpoint, keys: sub.keys || {} });
    return { ok: true };
  }
  if (cmd === "Avatar") {
    if (body.data === null || body.data === "") { setGlobalAvatar(name, null); return { ok: true }; }
    const tmp = { avatarV: 0 }; Room.prototype.setAvatar.call(null, tmp, body.data);
    setGlobalAvatar(name, tmp.avatar);
    return { ok: true };
  }
  if (cmd === "State") return { ok: true };
  throw new Error("Necunoscut.");
}

// ---------- 👑 meniul organizatorului: fișa fiecărui jucător, POKER LIVE, cereri, copie de siguranță ----------
function balancesOf(n) {
  const out = {};
  TABLES.forEach(c => { let b = 0, g = 0; ledger(c).games.forEach(x => { if (n in x.paid) { g++; b -= x.paid[n]; } if (x.w1 && x.w1.name === n) b += x.w1.amt; if (x.w2 && x.w2.name === n) b += x.w2.amt; }); if (g) out[c] = { bal: b, games: g }; });
  return out;
}
function adminState() {
  cleanReqs();
  const fr = rooms.get(FRIENDS_CODE), main = rooms.get(PRESET.code);
  return {
    people: peopleNames().map(n => {
      const p = person(n);
      return { name: n, host: n === PRESET.host, guest: p.kind === "guest", link: idLink(n), online: presence.has(low(n)), blocked: !!p.blocked, tblock: p.tblock, note: p.note || "",
        access: { live: liveAccess(n), tournament: !!p.access.tournament, simple: !!p.access.simple, friends: !!p.access.friends, mini: miniAccess(n) }, inLive: inList(liveList(), n), phones: (p.devices || []).length, bal: balancesOf(n) };
    }),
    live: liveList().map(n => ({ name: n, blocked: !!(officialMeta0(n).off || []).some(iv => !iv[1]), hasPerson: !!person(n), link: person(n) ? idLink(n) : null })),
    devReqs: [...devReqs].map(([id, v]) => ({ id, name: v.name, at: v.at, first: v.first })),
    accReqs: [...accReqs].filter(([, v]) => v.status === "pending").map(([id, v]) => ({ id, name: v.name, at: v.at })),
    mainRunning: !!(main && main.gameRunning()), friendsRunning: !!(fr && fr.gameRunning()),
    storage: APPDATA.storage, error: APPDATA.lastError,
  };
}
const officialMeta0 = name => ((OFFICIAL.data.meta || {})[UP(name)] || {});
function newPerson(name, access) {
  const n = UP(name);
  if (!n || n.length < 2) throw new Error("Scrie numele (cel puțin 2 litere).");
  if (person(n) || A().alias[n]) throw new Error(`Numele ${n} există deja. Alege alt nume.`);
  A().people[n] = { kind: "guest", access: access || {}, blocked: false, tblock: {}, note: "", devices: [], ver: A().dver[n] || 0, at: Date.now() };
  return n;
}
function officialAddPlayer(name) {
  const d = OFFICIAL.data;
  if (!inList(d.players, name)) { d.players.push(name); d.players.sort((a, b) => a.localeCompare(b, "ro")); }
  const m = officialMeta(name);
  if (!m.since) m.since = today();
}
function officialRemove(name) {
  const d = OFFICIAL.data, lo = low(name);
  d.players = d.players.filter(n => low(n) !== lo);
  if (d.meta) Object.keys(d.meta).forEach(k => { if (low(k) === lo) delete d.meta[k]; });
  Object.values(d.nights || {}).forEach(nt => {
    ["absent", "paid", "blk", "pen"].forEach(k => { if (nt[k]) Object.keys(nt[k]).forEach(x => { if (low(x) === lo) delete nt[k][x]; }); });
    Object.values(nt.pts || {}).forEach(g => { Object.keys(g).forEach(x => { if (low(x) === lo) delete g[x]; }); });
  });
}
// redenumire: punctele, absențele, plățile și conturile trec pe numele nou; linkul vechi merge în continuare
function renameEverywhere(from, to) {
  const ren = obj => { if (obj && typeof obj === "object" && from in obj) { obj[to] = obj[from]; delete obj[from]; } };
  const ap = A();
  ap.people[to] = ap.people[from]; delete ap.people[from];
  Object.keys(ap.alias).forEach(k => { if (ap.alias[k] === from) ap.alias[k] = to; });
  ap.alias[from] = to; delete ap.alias[to];
  TABLES.forEach(c => { const L = ledger(c); L.games.concat(...L.history.map(h => h.games || [])).forEach(g => { ren(g.paid); if (g.w1 && g.w1.name === from) g.w1.name = to; if (g.w2 && g.w2.name === from) g.w2.name = to; }); });
  const fsd = ap.fscore || {};
  fsd.players = (fsd.players || []).map(n => n === from ? to : n);
  (fsd.games || []).forEach(g => ren(g.pts));
  const mm = ap.mini || {};
  [mm.cur].concat(mm.archive || []).forEach(c => { if (!c) return; (c.players || []).forEach(x => { if (x.name === from) x.name = to; }); (c.games || []).forEach(g => { ren(g.pres); ren(g.pts); }); });
  const od = OFFICIAL.data;
  od.players = (od.players || []).map(n => n === from ? to : n).sort((a, b) => a.localeCompare(b, "ro"));
  ren(od.meta || {});
  Object.values(od.nights || {}).forEach(nt => { ["absent", "paid", "blk", "pen"].forEach(k => ren(nt[k])); Object.values(nt.pts || {}).forEach(ren); });
  for (const room of rooms.values()) room.players.forEach(p => { if (!p.bot && p.name === from) p.name = to; });
  [pushSubs, avatars].forEach(mp => { if (mp.has(low(from))) { mp.set(low(to), mp.get(low(from))); mp.delete(low(from)); } });
  for (const v of devReqs.values()) if (v.name === from) v.name = to;
}
async function adminRoute(cmd, body, now) {
  const name = canon(body.name);
  TABLES.forEach(c => ensureTable(c));
  const done = (extra) => { saveApp(); broadcastAll("admin", { at: now }); syncTables(); return Object.assign({ ok: true, state: adminState() }, extra || {}); };
  const need = () => { const p = person(name); if (!p) throw new Error("Persoana nu există."); return p; };
  const notHost = () => { if (name === PRESET.host) throw new Error("Asta nu se poate face pentru gazdă."); };
  switch (cmd) {
    case "state": return { ok: true, state: adminState() };
    // persoană nouă (linkul merge doar pe telefonul ei, după ce o aprobi)
    case "pAdd": {
      const acc = {}; ["tournament", "simple", "friends"].forEach(k => acc[k] = !!(body.access || {})[k]);
      if ((body.access || {}).live) acc.live = true;
      if ((body.access || {}).mini === false) acc.mini = false;
      const n = newPerson(body.name, acc);
      if (acc.live) { officialAddPlayer(n); saveOfficial(); }
      return done({ link: idLink(n), name: n });
    }
    case "pAccess": {
      notHost(); const p = need(), k = String(body.key);
      if (!ACC_KEYS.includes(k)) throw new Error("Necunoscut.");
      p.access[k] = !!body.on;
      if (k === "live") { if (!body.on && inList(liveList(), name)) p.access.live = false; if (body.on) p.access.live = true; saveOfficial(); }
      const code = Object.keys(TKEY).find(c => TKEY[c] === k);
      if (code && !body.on) kickName(code, name, `Nu mai ai acces la ${roomLabel(code)}.`, "closed");
      if (code && body.on) pushTo(name, { title: `✅ Ai acces la ${roomLabel(code)}`, body: `${PRESET.host} ți-a dat acces. Deschide aplicația.`, tag: "acc-" + code, url: "/" });
      return done();
    }
    case "pBlock": {
      notHost(); const p = need();
      p.blocked = !!body.on;
      if (p.blocked) kickEverywhere(name, "Accesul tău a fost oprit de gazdă.");
      return done();
    }
    case "pTBlock": {
      notHost(); const p = need(), code = String(body.code || "");
      if (!TABLES.includes(code)) throw new Error("Masă necunoscută.");
      if (body.on) { p.tblock[code] = true; kickName(code, name, `Gazda te-a blocat la ${roomLabel(code)}.`, "closed"); }
      else { delete p.tblock[code]; p.access[TKEY[code]] = true; }
      return done();
    }
    case "pNote": { const p = need(); p.note = String(body.note || "").slice(0, 500); return done(); }
    case "pRename": {
      notHost(); need();
      const to = UP(body.to);
      if (!to || to.length < 2) throw new Error("Scrie numele nou (cel puțin 2 litere).");
      if (to === name) throw new Error("Numele este același.");
      if (person(to) && canon(to) !== name) throw new Error(`Numele ${to} există deja. Alege alt nume.`);
      for (const r of rooms.values()) if (TABLES.includes(r.code) && r.gameRunning() && r.findByName(name) && !r.findByName(name).spectator) throw new Error("Jucătorul e într-un joc acum. Redenumește-l după ce se termină jocul.");
      renameEverywhere(name, to); broadcastMini();
      saveOfficial();
      for (const room of rooms.values()) broadcast(room);
      return done({ link: idLink(to), name: to });
    }
    case "pDelete": {
      notHost(); const p = need();
      if (UP(body.confirm) !== name) throw new Error("Numele scris nu se potrivește. Nu am șters nimic.");
      kickEverywhere(name, "Linkul acesta nu mai este valabil.");
      A().dver[name] = (p.ver || 0) + 1;
      delete A().people[name];
      Object.keys(A().alias).forEach(k => { if (A().alias[k] === name) delete A().alias[k]; });
      for (const [k, v] of devReqs) if (v.name === name) devReqs.delete(k);
      if (inList(liveList(), name)) { officialRemove(name); saveOfficial(); }
      miniForget(name); broadcastMini();
      return done();
    }
    case "pResetDevices": {
      const p = need(); p.devices = [];
      for (const k of [...deniedDevs.keys()]) if (k.startsWith(name + "|")) deniedDevs.delete(k);
      kickEverywhere(name, "Gazda a resetat telefoanele aprobate. Deschide din nou linkul.");
      return done();
    }
    // ---------- 🏆 POKER LIVE ----------
    case "liveAdd": {
      let n = UP(body.name);
      if (!n || n.length < 2) throw new Error("Scrie numele (cel puțin 2 litere).");
      if (inList(liveList(), canon(n))) throw new Error(`${canon(n)} este deja în POKER LIVE.`);
      if (person(n)) { n = canon(n); const p = person(n); if (p.access.live === false) p.access.live = true; }
      else n = newPerson(n, { live: true });
      officialAddPlayer(n); saveOfficial();
      return done({ link: idLink(n), name: n });
    }
    case "liveRemove": {
      const n = liveList().find(x => low(x) === low(body.name)) || "";
      if (!n) throw new Error("Numele nu este în POKER LIVE.");
      if (n === PRESET.host) throw new Error("Nu te poți scoate pe tine.");
      if (UP(body.confirm) !== UP(n)) throw new Error("Numele scris nu se potrivește. Nu am scos nimic.");
      officialRemove(n);
      const p = person(n); if (p && p.access.live === true) delete p.access.live;
      saveOfficial();
      return done();
    }
    case "liveBlock": {
      const n = liveList().find(x => low(x) === low(body.name)) || "";
      if (!n) throw new Error("Numele nu este în POKER LIVE.");
      const m = officialMeta(n); m.off = m.off || [];
      if (!m.off.some(iv => !iv[1])) m.off.push([today(), null]);
      saveOfficial();
      return done();
    }
    // 🏁 FINAL TURNEU: turneul se închide și se păstrează integral în arhivă
    case "liveFinal": {
      const od = OFFICIAL.data, ar = od.archive = od.archive || [];
      if (od.finished) throw new Error("Turneul e deja încheiat.");
      if (UP(body.confirm) !== "FINAL") throw new Error("Scrie FINAL ca să confirmi.");
      ar.push(JSON.parse(JSON.stringify({ at: now, final: true, players: od.players, nights: od.nights || {}, meta: od.meta || {}, seri: od.seri || 20 })));
      od.finished = { at: now };
      await OFFICIAL.save(od).catch(e => { throw new Error(e.message); });
      broadcastOfficial();
      return done();
    }
    // 🔄 Turneu nou: de la zero, cu aceleași nume (se pot schimba apoi)
    case "liveNew": {
      const od = OFFICIAL.data;
      if (!od.finished) throw new Error("Apasă întâi 🏁 FINAL TURNEU, ca turneul de acum să se păstreze în arhivă.");
      if (UP(body.confirm) !== "NOU") throw new Error("Scrie NOU ca să confirmi.");
      od.nights = {}; const keep = {}; od.players.forEach(n => keep[n] = { since: today() }); od.meta = keep; od.seri = 20; delete od.finished;
      await OFFICIAL.save(od).catch(e => { throw new Error(e.message); });
      broadcastOfficial();
      return done();
    }
    // ---------- cereri ----------
    case "dev": {
      const rq = devReqs.get(String(body.id || "")); if (!rq) throw new Error("Cererea nu mai există.");
      devReqs.delete(String(body.id));
      const p = person(rq.name);
      if (body.ok && p) { p.devices = (p.devices || []).filter(x => x !== rq.dev).concat(rq.dev).slice(-5); deniedDevs.delete(rq.name + "|" + rq.dev); }
      if (!body.ok) deniedDevs.set(rq.name + "|" + rq.dev, Date.now());
      return done();
    }
    case "access": {
      const rq = accReqs.get(String(body.id || "")); if (!rq) throw new Error("Cererea nu mai există.");
      rq.status = body.ok ? "ok" : "no";
      return done();
    }
    case "fscore": {
      const d = body.data;
      if (!d || typeof d !== "object" || !Array.isArray(d.games) || JSON.stringify(d).length > 200000) throw new Error("Date invalide.");
      A().fscore = { players: (d.players || []).map(String).slice(0, 30), games: d.games.slice(0, 60), finals: (d.finals || []).slice(-20), scoring: d.scoring !== false };
      await APPDATA.save(APPDATA.data).catch(e => { throw new Error(e.message); });
      const set = streams.get(FRIENDS_CODE);
      if (set) for (const st of set) { try { st.res.write("event: fscore\ndata: " + JSON.stringify(A().fscore) + "\n\n"); } catch (_) {} }
      return { ok: true, savedAt: APPDATA.savedAt, storage: APPDATA.storage };
    }
    case "timer": return { ok: true, timer: timerCmd(String(body.op || "get"), body, now, PRESET.host) };
    case "miniAdd": {
      const c = A().mini.cur; if (c.finished) throw new Error("Mini turneul e încheiat.");
      let n = UP(body.name);
      if (!n || n.length < 2) throw new Error("Scrie numele (cel puțin 2 litere).");
      let created = false;
      if (person(n)) { n = canon(n); const p = person(n); if (p.access.mini === false) delete p.access.mini; }
      else { n = newPerson(n, { mini: true }); created = true; }
      const ex = c.players.find(x => x.name === n);
      if (ex) ex.on = true; else c.players.push({ name: n, on: true });
      await APPDATA.save(APPDATA.data).catch(e => { throw new Error(e.message); });
      broadcastMini();
      return done({ link: idLink(n), name: n, created });
    }
    case "miniFinal": {
      const m = A().mini, c = m.cur;
      if (c.finished) throw new Error("Mini turneul e deja încheiat.");
      if (UP(body.confirm) !== "FINAL") throw new Error("Scrie FINAL ca să confirmi.");
      c.finished = { at: now };
      m.archive.push(JSON.parse(JSON.stringify(c)));
      await APPDATA.save(APPDATA.data).catch(e => { throw new Error(e.message); });
      broadcastMini();
      return done();
    }
    case "miniNew": {
      const m = A().mini;
      if (!m.cur.finished) throw new Error("Apasă întâi 🏁 FINAL, ca mini turneul de acum să se păstreze în arhivă.");
      if (UP(body.confirm) !== "NOU") throw new Error("Scrie NOU ca să confirmi.");
      m.cur = newMini(m.cur.miza);
      await APPDATA.save(APPDATA.data).catch(e => { throw new Error(e.message); });
      broadcastMini();
      return done();
    }
    case "backup": return { ok: true, backup: { app: "POKER KY", at: new Date(now).toISOString(), date: today(), appData: A(), official: OFFICIAL.data } };
    default: throw new Error("Comandă necunoscută.");
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname.startsWith("/api/")) return api(req, res, url).catch(e => json(res, 500, { error: "Eroare de server." }));
  if (url.pathname === "/health") { res.writeHead(200); return res.end("ok"); }
  serveStatic(req, res);
});

// ---------- ⏱ TIMER (unul singur: îl văd toți cei cu POKER LIVE sau MINI TURNEU) ----------
// „Ține ceasul” o singură persoană: la ea sună alarma și ea dă comenzile. Dacă nu-l ține nimeni, sună la gazdă.
// Ceasul merge pe server: timpul e corect chiar dacă telefonul e blocat sau se pierde internetul.
// Niveluri 0–29 = blinduri, nivelul 30 = „ceas liber” (fără blinduri).
const TIMER_FREE = 30;
function timerState() {
  const t = A().timer = A().timer || {};
  t.step = t.step === 1000 ? 1000 : 500;
  t.min = Math.min(120, Math.max(1, Number(t.min) || 6));
  t.level = Math.min(TIMER_FREE, Math.max(0, Math.round(Number(t.level) || 0)));
  if (!t.running && !(t.leftMs >= 0)) t.leftMs = t.min * 60000;
  return t;
}
const timerBlinds = (t, lvl) => lvl >= TIMER_FREE ? null : [t.step * (lvl + 1), t.step * 2 * (lvl + 1)];
function timerView() {
  const t = timerState(), now = Date.now();
  return { step: t.step, min: t.min, level: t.level, free: t.level >= TIMER_FREE, running: !!t.running, endsAt: t.endsAt || 0, leftMs: t.running ? Math.max(0, t.endsAt - now) : Math.max(0, t.leftMs || 0),
    alarm: !!t.alarm, holder: timerHolder(), blinds: timerBlinds(t, t.level), next: t.level >= TIMER_FREE ? null : t.level + 1 >= TIMER_FREE ? "free" : timerBlinds(t, t.level + 1), serverNow: now };
}
function timerHolder() { const t = A().timer || {}; const h = t.holder && person(t.holder) && timerAccess(t.holder) ? canon(t.holder) : null; return h || PRESET.host; }
function broadcastTimer() {
  const msg = "event: timer\ndata: " + JSON.stringify(timerView()) + "\n\n";
  for (const h of hubs) if (timerAccess(h.name)) { try { h.res.write(msg); } catch (_) {} }
  for (const set of streams.values()) for (const s of set) { const d = verify(s.token); if (d && timerAccess(d.n)) { try { s.res.write(msg); } catch (_) {} } }
}
let timerSaveT = null;
function timerSave() { clearTimeout(timerSaveT); timerSaveT = setTimeout(saveApp, 1500); }
function timerStartLevel(t, lvl, now) {
  t.level = Math.min(TIMER_FREE, Math.max(0, lvl));
  t.running = true; t.endsAt = now + t.min * 60000; t.leftMs = t.min * 60000;
  t.alarm = false; t.pre5 = false; t.lastPush = 0; t.seq = (t.seq || 0) + 1;
}
// butoanele ⏭ NEXT / ⏹ Oprește din notificare: un bilet semnat, valabil doar pentru alarma respectivă
function timerActToken(t, holder) {
  const body = Buffer.from(JSON.stringify({ h: holder, s: t.seq || 0, e: Date.now() + 15 * 60000 })).toString("base64url");
  return body + "." + crypto.createHmac("sha256", SECRET).update("timer:" + body).digest("hex").slice(0, 24);
}
function timerActCheck(tok) {
  const [body, sig] = String(tok || "").split(".");
  if (!body || !sig || crypto.createHmac("sha256", SECRET).update("timer:" + body).digest("hex").slice(0, 24) !== sig) return null;
  try { const d = JSON.parse(Buffer.from(body, "base64url").toString()); return d.e > Date.now() ? d : null; } catch (_) { return null; }
}
const TIMER_ACTIONS = [{ action: "next", title: "⏭ NEXT" }, { action: "stop", title: "⏹ Oprește" }];
function timerCmd(op, body, now, who) {
  const t = timerState();
  who = canon(who || PRESET.host);
  const ctrl = ["start", "pause", "next", "prev", "fwd", "reset", "free", "newgame", "cfg"];
  if (ctrl.includes(op) && who !== timerHolder()) throw new Error(`Ceasul îl ține ${timerHolder()}. Apasă întâi „🔔 Eu țin ceasul”.`);
  switch (op) {
    case "get": break;
    case "hold": t.holder = who; break; // bifa se mută la cine a apăsat
    case "test": { // 🔔 test: o notificare peste 10 secunde, pe telefonul celui care a apăsat
      setTimeout(() => pushTo(who, { title: "🔔 Test notificare POKER KY", body: "Notificarea a ajuns. Dacă ai văzut-o pe ecranul stins, alarmele timerului vor apărea la fel.", tag: "timer-test-" + Date.now(), url: "/", timer: true }), 10000);
      return Object.assign(timerView(), { test: true });
    }
    case "stop": { // ⏹ OPREȘTE CEASUL: oricine; ceasul rămâne la nivelul la care era
      if (t.running) t.leftMs = Math.max(0, t.endsAt - now);
      t.running = false; t.alarm = false; t.pre5 = false;
      if (!(t.leftMs > 0)) t.leftMs = t.min * 60000;
      break;
    }
    case "start": if (t.alarm || t.running) break; t.running = true; t.endsAt = now + Math.max(1000, t.leftMs || t.min * 60000); t.pre5 = t.endsAt - now <= 5000; break;
    case "pause": if (!t.running) break; t.leftMs = Math.max(0, t.endsAt - now); t.running = false; break;
    case "next": timerStartLevel(t, t.level >= TIMER_FREE ? TIMER_FREE : t.level + 1, now); break; // la ceasul liber, NEXT îl pornește din nou
    case "prev": timerStartLevel(t, t.level - 1, now); break;
    case "fwd": timerStartLevel(t, t.level + 1, now); break;
    case "reset": timerStartLevel(t, t.level, now); break;
    case "free": timerStartLevel(t, TIMER_FREE, now); break;
    case "newgame": t.level = 0; t.running = false; t.alarm = false; t.leftMs = t.min * 60000; t.pre5 = false; break;
    case "cfg": {
      if (body.step === 500 || body.step === 1000) t.step = body.step;
      if (body.min !== undefined) { const m = Math.round(Number(body.min) * 2) / 2; if (!(m >= 1 && m <= 120)) throw new Error("Durata: între 1 și 120 de minute."); t.min = m; if (!t.running && !t.alarm) t.leftMs = t.min * 60000; }
      break;
    }
    default: throw new Error("Comandă necunoscută.");
  }
  if (op !== "get") { timerSave(); broadcastTimer(); }
  return timerView();
}
function timerLabel(t) { const b = timerBlinds(t, t.level); return b ? `Nivelul ${t.level + 1}: ${fmtN(b[0])} / ${fmtN(b[1])}` : "Ceas liber"; }
const fmtN = n => Number(n).toLocaleString("ro-RO");
// verificare la fiecare jumătate de secundă: notificare cu 5 secunde înainte, la final, apoi la fiecare 3 secunde până la NEXT
setInterval(() => {
  const t = A().timer; if (!t || (!t.running && !t.alarm)) return;
  const now = Date.now();
  if (t.running && !t.pre5 && t.endsAt - now <= 5000 && t.endsAt - now > 0) {
    t.pre5 = true; pushTo(timerHolder(), { title: "⏱ Mai sunt 5 secunde", body: timerLabel(t), tag: "timer-" + now, url: "/", timer: true, actions: TIMER_ACTIONS, act: timerActToken(t, timerHolder()) });
  }
  if (t.running && now >= t.endsAt) {
    t.running = false; t.leftMs = 0; t.alarm = true; t.lastPush = 0; timerSave(); broadcastTimer();
  }
  if (t.alarm && now - (t.lastPush || 0) >= 3000) {
    t.lastPush = now;
    const nx = t.level >= TIMER_FREE ? "Apasă NEXT ca să-l pornești din nou." : t.level + 1 >= TIMER_FREE ? "Apasă NEXT: urmează ceasul liber." : `Apasă NEXT: urmează ${fmtN(timerBlinds(t, t.level + 1)[0])} / ${fmtN(timerBlinds(t, t.level + 1)[1])}.`;
    pushTo(timerHolder(), { title: "⏰ TIMPUL A EXPIRAT!", body: `${timerLabel(t)}. ${nx}`, tag: "timer-" + now, url: "/", timer: true, actions: TIMER_ACTIONS, act: timerActToken(t, timerHolder()) });
  }
}, 500);
// Render (plan gratuit) oprește serverul după 15 minute fără vizite: cât timp merge timerul, îl ținem treaz
setInterval(() => {
  const t = A().timer, ext = process.env.RENDER_EXTERNAL_URL;
  if (!ext || !t || (!t.running && !t.alarm)) return;
  try { require("https").get(ext.replace(/\/$/, "") + "/health", r => r.resume()).on("error", () => {}); } catch (_) {}
}, 4 * 60 * 1000);

// game clock
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    try { if (room.tick(now)) broadcast(room); } catch (e) { console.error("tick", room.code, e); }
  }
}, 400);
// drop rooms idle for 12 hours
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    const watchers = streams.get(code);
    if ((!watchers || watchers.size === 0) && now - room.touched > (room.practice ? 10 * 60 * 1000 : 12 * 3600 * 1000)) { rooms.delete(code); streams.delete(code); }
  }
}, 10 * 60 * 1000);

ensurePreset();
server.listen(PORT, () => console.log("POKER KY pornit pe portul " + PORT));
module.exports = { server, rooms, sign, PRESET };
