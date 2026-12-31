// E-Bike World: internetserver. Bara den som har ADMIN_KEY kan bjuda in, och varje länk fungerar en gång.
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const KEY = process.env.ADMIN_KEY || "";
if (KEY.length < 8) { console.error("Sätt miljövariabeln ADMIN_KEY (minst 8 tecken)."); process.exit(1); }
const BOSS = crypto.createHmac("sha256", KEY).update("boss").digest("hex");
const rnd = () => crypto.randomBytes(18).toString("base64url");
const bonus = new Set();   // länk-id som har +5 % fartbonus (väljs av ägaren på /boss)
const BONUS = 1.05, bonusOf = sid => bonus.has(guests.get(sid)) ? BONUS : 1;
const invites = new Map(), guests = new Map();   // länk-id -> {name, used, tid}, spelar-id -> länk-id. Fylls på igen från telefonernas kvitton när servern har startat om.
// Signerade länkar och kvitton: servern känner igen sina egna även efter en omstart, utan databas.
// Nyckeln räknas fram långsamt ur ADMIN_KEY, så att ingen kan gissa koden utifrån en länk. Byts ADMIN_KEY slutar alla gälla.
const SIGN = crypto.scryptSync(KEY, "game-world-kvitto-1", 32, { N: 32768, r: 8, p: 1, maxmem: 67108864 });
const DYGN = 86400000, LANKTID = 7 * DYGN, KVITTOTID = 365 * DYGN;
const borttagna = new Set(); let allaBort = 0;     // gäller tills servern startar om
const sig = s => crypto.createHmac("sha256", SIGN).update(s).digest("base64url");
const stampla = (typ, id, namn, tid, lank) => { const s = [id, Buffer.from(namn).toString("base64url"), tid.toString(36), lank || "0"].join("."); return s + "." + sig(typ + "." + s); };
function las(typ, text, tidMax) {
  const d = String(text || "").split("."); if (d.length !== 5) return null;
  const a = Buffer.from(sig(typ + "." + d.slice(0, 4).join("."))), b = Buffer.from(d[4]);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const tid = parseInt(d[2], 36), lank = typ === "gast" ? d[3] : d[0];
  if (!(Date.now() - tid < tidMax) || tid <= allaBort || borttagna.has(lank)) return null;
  return { id: d[0], namn: clean(Buffer.from(d[1], "base64url").toString()), tid, lank };
}
function gast(req) {
  const g = las("gast", cookies(req).guest, KVITTOTID); if (!g) return null;
  if (!invites.has(g.lank)) invites.set(g.lank, { name: g.namn, used: true, tid: g.tid }); else invites.get(g.lank).used = true;
  guests.set(g.id, g.lank); return g;
}
const kvitto = (req, id, namn, lank) => setCookie(req, "guest", stampla("gast", id, namn, Date.now(), lank), 31536000);
// Den som spelar får ett förnyat kvitto högst en gång i veckan, så att det inte går ut.
const fornya = req => { const g = isBoss(req) ? null : gast(req); return g && Date.now() - g.tid > LANKTID ? { "Set-Cookie": kvitto(req, g.id, g.namn, g.lank) } : {}; };
let fails = 0, lockedUntil = 0;
const cookies = req => Object.fromEntries(String(req.headers.cookie || "").split(";").map(c => c.trim().split("=")).filter(c => c.length === 2));
const setCookie = (req, k, v, sek = 2592000) => `${k}=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${sek}${req.headers["x-forwarded-proto"] === "https" ? "; Secure" : ""}`;
const isBoss = req => cookies(req).boss === BOSS;
const who = req => isBoss(req) ? "boss" : (gast(req) || { id: null }).id;
const esc = s => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
let TITLE = "E-Bike World";
function page(res, body, status = 200, headers = {}) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", ...headers });
  res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${TITLE}</title>
<style>body{font:17px system-ui;background:#081426;color:#fff;max-width:420px;margin:0 auto;padding:24px;text-align:center}input,button{font:inherit;width:100%;box-sizing:border-box;padding:12px;margin:6px 0;border-radius:12px;border:1px solid #2a6fb0;background:#17304f;color:#fff}button{background:#19a7ff;font-weight:700}a{color:#5ef2ff}li{list-style:none;margin:14px 0}ul{padding:0}</style><h1>${TITLE}</h1>${body}`);
}
const go = (res, to, headers = {}) => { res.writeHead(303, { Location: to, ...headers }); res.end(); };
function readBody(req, done) { let b = ""; req.on("data", c => { b += c; if (b.length > 2000) req.destroy(); }); req.on("end", () => done(new URLSearchParams(b))); }

function lobby(req, res, url) {
  const worldB = url.pathname === "/worldboss";
  const skiB = url.pathname === "/skiboss"; if (skiB) url.pathname = "/boss";
  const bossPath = worldB ? "/worldboss" : (skiB ? "/skiboss" : "/boss"); TITLE = worldB ? "GAME WORLD BOSS" : (skiB ? "Ski World" : "E-Bike World");
  const ski = url.searchParams.get("g") === "ski";
  const invite = url.pathname.match(/^\/i\/([A-Za-z0-9_.-]{20,300})$/);
  if (invite) {
    const g = gast(req), l = las("lank", invite[1], LANKTID), nr = invite[1].split(".")[0];
    if (l && !invites.has(l.id)) invites.set(l.id, { name: l.namn, used: false, tid: l.tid });
    const v = l && invites.get(l.id);
    // Samma telefon som redan gått med släpps in igen, andra inte.
    if (g && g.lank === nr) return go(res, "https://game-world.ylberdullovi.workers.dev/"), true;
    if (!v || v.used) return page(res, "<p>Länken är redan använd eller gäller inte längre. Be om en ny.</p>", 410), true;
    // Bara knappen (POST) förbrukar länken, så att förhandsvisningar i chattappar inte gör det.
    if (req.method !== "POST") return page(res, `<p>Hej ${esc(v.name)}! Välkommen till GAME WORLD.</p><p>Välj vilket spel du vill gå in i:</p><form method="post"><button name="game" value="ebike">🚴 E-Bike World</button><button name="game" value="ski">⛷️ Ski World</button><button name="game" value="sky">✈️ Sky World</button><button name="game" value="jet">🌊 Jetski World</button></form>`), true;
    return readBody(req, f => { v.used = true; const sid = rnd(); guests.set(sid, l.id); const target = { ski: "/ski", sky: "/sky", jet: "/jet" }[f.get("game")] || (ski ? "/ski" : "/"); go(res, target, { "Set-Cookie": kvitto(req, sid, v.name, l.id) }); }), true;
  }
  if (url.pathname === "/boss" || (worldB && url.pathname === "/worldboss")) {
    if (req.method === "POST") return readBody(req, f => {
      TITLE = skiB ? "Ski World" : "E-Bike World";
      if (Date.now() < lockedUntil) return page(res, "<p>För många försök. Vänta en minut.</p>", 429);
      if (f.has("code")) {
        const a = crypto.createHash("sha256").update(f.get("code")).digest(), b = crypto.createHash("sha256").update(KEY).digest();
        if (!crypto.timingSafeEqual(a, b)) { if (++fails >= 5) { fails = 0; lockedUntil = Date.now() + 60000; } return page(res, "<p>Fel kod.</p><a href='" + bossPath + "'>Försök igen</a>", 403); }
        fails = 0; return go(res, bossPath, { "Set-Cookie": setCookie(req, "boss", BOSS) });
      }
      if (!isBoss(req)) return go(res, bossPath);
      if (f.has("bonus")) {
        const t = f.get("bonus"); if (invites.has(t)) { bonus.has(t) ? bonus.delete(t) : bonus.add(t); guests.forEach((link, sid) => { if (link === t) players.forEach(p => { if (p.sid === sid) send(p.res, "bonus", bonusOf(sid)); }); }); }
      }
      else if (f.has("reset")) { allaBort = Date.now(); bonus.clear(); invites.clear(); guests.clear(); players.forEach((p, id) => { p.res.end(); players.delete(id); }); skidor.kasta(); sky.kasta(); jet.kasta(); }
      else if (f.has("remove")) {   // tar bort en person: länken, inloggningen och platsen i teamet
        const t = f.get("remove"); borttagna.add(t); invites.delete(t); bonus.delete(t);
        guests.forEach((link, sid) => { if (link !== t) return; guests.delete(sid); players.forEach((p, id) => { if (p.sid === sid) { p.res.end(); players.delete(id); } }); skidor.kasta(sid); sky.kasta(sid); jet.kasta(sid); });
      }
      else if (invites.size < 50) invites.set(rnd(), { name: clean(f.get("name")), used: false, tid: Date.now() });
      go(res, bossPath);
    }), true;
    if (!isBoss(req)) return page(res, `<form method="post"><input type="password" name="code" placeholder="Din hemliga kod" required><button>Logga in</button></form>`), true;
    const base = `${req.headers["x-forwarded-proto"] || "http"}://${esc(String(req.headers.host))}`;
    const lank = (t, v) => `${base}/i/${stampla("lank", t, v.name, v.tid)}`;
    const list = [...invites].reverse().map(([t, v]) => `<li><b>${esc(v.name)}</b>: ${v.used ? "har gått med" : `<input readonly value="${lank(t, v)}" onfocus="this.select()"><button type="button" onclick="navigator.clipboard.writeText('${lank(t, v)}')">Kopiera länk</button>`}<form method="post"><button name="remove" value="${t}">Ta bort ${esc(v.name)}</button></form></li>`).join("");
    const active = worldB ? `<h2>Spelare online</h2><p>🚴 E-Bike: ${[...players.values()].map(p=>esc(p.state.name)).join(", ") || "Ingen"}</p><p>⛷️ Ski: ${skidor.namn()}</p><p>✈️ Sky: ${sky.namn()}</p><p>🌊 Jetski: ${jet.namn()}</p>` : "";
    return page(res, `<h2>GAME WORLD</h2><p><a href="https://game-world.ylberdullovi.workers.dev/">🌍 Öppna GAME WORLD</a></p><hr><h2>Bjud in spelare</h2><form method="post"><input name="name" placeholder="Barnets namn" required maxlength="12"><button>Skapa personlig GAME WORLD-länk</button></form><p style="font-size:14px;color:#b9cfe6">Länken gäller i 7 dagar. Den som har gått med behöver ingen ny länk, även om servern startar om.</p><ul>${list}</ul>${active}<form method="post"><button name="reset" value="1">Ta bort alla inbjudningar och koppla bort alla spelare</button></form><p style="font-size:14px;color:#b9cfe6">Borttagna spelare kan komma in igen efter att servern startat om. Vill du stänga ute någon helt byter du ADMIN_KEY på Render, då behöver alla nya länkar.</p>`), true;
  }
  // Portalen är öppen. Själva spelen skyddas av personliga inbjudningar.
  return false;
}
const PORT = Number(process.env.PORT) || 8080, MAX = 12;
const FILES = { "/": ["index.html", "text/html; charset=utf-8"], "/three.min.js": ["three.min.js", "text/javascript"], "/ski": ["ski.html", "text/html; charset=utf-8"], "/sky": ["sky.html", "text/html; charset=utf-8"], "/jet": ["jet.html", "text/html; charset=utf-8"], "/foto.js": ["foto.js", "text/javascript; charset=utf-8"], "/fotobil.js": ["fotobil.js", "text/javascript; charset=utf-8"] };
// Stadens bilder och modeller: bara filer som finns i mappen foto när servern startar går att hämta. Webbläsaren sparar dem i en vecka.
const FOTOTYP = { ".js": "text/javascript; charset=utf-8", ".jpg": "image/jpeg", ".png": "image/png", ".fbx": "application/octet-stream", ".bin": "application/octet-stream", ".json": "application/json", ".txt": "text/plain; charset=utf-8" };
try { for (const f of fs.readdirSync(path.join(__dirname, "foto"))) { const t = FOTOTYP[path.extname(f)]; if (t) FILES["/foto/" + f] = ["foto/" + f, t, "public, max-age=604800"]; } } catch (e) { console.error("Mappen foto saknas, spelet startar i enkelt läge."); }
const players = new Map();          // id -> {res, state}
let results = [], startAt = 0;
// cupen: CUP lopp i rad, 5/3/2/1 poäng efter målordning. Loppet stängs senast WAIT ms efter första målet.
const CUP = Number(process.env.CUP_RACES) || 6, WAIT = Number(process.env.WAIT_MS) || 45000;
let cup = { n: 0, table: new Map(), over: false, counted: false, first: 0 };
const cupData = () => ({ n: cup.n, total: CUP, over: cup.over, table: [...cup.table].map(([id, v]) => ({ id, ...v })).sort((a, b) => b.pts - a.pts) });
function cupCheck() {
  if (!cup.first) return;
  if (Date.now() - cup.first > WAIT) players.forEach(q => { q.state.racing = false; });
  if (!cup.over && cup.n >= CUP && ![...players.values()].some(q => q.state.racing)) {
    cup.over = true; const t = cupData().table; champs.clear();
    t.filter(q => q.pts === t[0].pts).forEach(q => champs.add(q.id)); all("cup", cupData());
  }
}
setInterval(cupCheck, 500);
const send = (res, type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
const all = (type, data) => players.forEach(p => send(p.res, type, data));
const roster = () => [...players].map(([id, p]) => ({ id, ...p.state, champ: champs.has(id) }));
const champs = new Set();          // förra cupens vinnare, bär krona tills nästa cup är vunnen
const clean = s => String(s || "").replace(/[^\p{L}\p{N} _-]/gu, "").slice(0, 12) || "Förare";


/* ---------- rundor: vem som kör, vem som väntar och vilken bana som kommer härnäst ---------- */
const int = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.floor(Number(v)) || 0));
// Den som kommer mitt i en runda tittar på och är med i nästa. När alla är i mål startar nästa runda av sig själv om minst två vill köra.
const blanda = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const k = crypto.randomInt(i + 1); [a[i], a[k]] = [a[k], a[i]]; } return a; };
const rorelse = p => { const s = p.state; if (!p.plats || Math.hypot(s.x - p.plats[0], s.z - p.plats[1]) > 1) { p.plats = [s.x, s.z]; p.ror = Date.now(); } };
// Poängen följer tiderna, så att guldet och flest poäng alltid går till samma person.
const poang = (tabell, lista) => lista.forEach((q, i) => { const rad = tabell.get(q.id); if (rad) rad.pts = (rad.bas || 0) + ([5, 3, 2][i] || 1); });
function runda(P, o) {
  const EFTER = 60000, MAXTID = 300000, STILLA = 30000, FRIST = 60000;
  let on = false, ids = [], klara = new Set(), t0 = 0, forst = 0, next = 0, val = null, nval = null, mix = false, pase = [], cup = null;
  const vill = () => [...P].filter(([, p]) => p.state.med !== false).map(([id]) => id);
  // En telefon som laddar banan långsamt räknas med i upp till FRIST. När den väl kört iväg räknas den bort om den slutar eller står still.
  const kor = () => ids.filter(id => { const p = P.get(id), nu = Date.now(); return p && !klara.has(id) && p.state.med !== false && (p.igang ? p.state.racing && nu - p.ror < STILLA : nu - t0 < FRIST); });
  const tabell = () => [...cup.table.values()].sort((a, b) => b.pts - a.pts);
  function beratta() {
    const k = on ? kor() : [], d = { on, ids: k, kvar: k.map(id => P.get(id).state.name), val, nval, next: next ? Math.max(0, next - Date.now()) / 1000 : null, mix, cup: cup && { n: cup.n, total: o.varldar.length, over: cup.over, table: tabell() } };
    P.forEach(p => send(p.res, "runda", d));
  }
  function starta(v, vilka) {
    val = v; nval = null; next = 0; on = true; ids = vilka.filter(id => P.has(id)); klara = new Set(); t0 = Date.now(); forst = 0;
    pase = pase.filter(w => w !== o.varld(v));
    if (o.cup && mix) { if (!cup || cup.over) cup = { n: 0, over: false, table: new Map() }; cup.n++; cup.table.forEach(q => { q.bas = q.pts; }); } else cup = null;
    ids.forEach(id => { const p = P.get(id); p.igang = false; p.state.med = true; });
    o.starta(ids, v); beratta();
  }
  function valjNasta() {
    if (!mix) return val;
    if (!pase.length) { pase = blanda(o.varldar); if (pase[0] === o.varld(val)) pase.push(pase.shift()); }
    return o.nasta(val, pase[0]);
  }
  function slut() {
    on = false; if (cup && cup.n >= o.varldar.length) cup.over = true;
    if (klara.size && vill().length > 1) { nval = valjNasta(); next = Date.now() + o.paus(); }
  }
  setInterval(() => {
    if (!P.size) { if (on || next || cup) { on = false; next = 0; nval = null; cup = null; pase = []; } return; }
    const nu = Date.now();
    if (on && nu - t0 > 3000) ids.forEach(id => { const p = P.get(id); if (p && !p.igang && p.state.racing) { p.igang = true; p.ror = nu; } });
    if (on && (!kor().length || (forst && nu - forst > EFTER) || nu - t0 > MAXTID)) slut();
    if (next && vill().length < 2) { next = 0; nval = null; }
    if (next && nu >= next) return starta(nval, vill());
    beratta();
  }, 500);
  return {
    // Någon trycker på start. Falskt svar = andra kör redan, så den som tryckte får titta på.
    be(id, v, m, nu) {
      if (on && kor().some(q => q !== id)) return false;
      if (nu && next && nval) { starta(nval, [...new Set([...vill(), id])]); return true; }
      if (m && (!mix || !cup && o.cup || cup && cup.over)) pase = blanda(o.varldar.filter(w => w !== o.varld(v)));
      if (!m) pase = [];
      mix = m; starta(v, [...P.keys()]); return true;
    },
    mal(id, namn, lista) {
      if (!on || !ids.includes(id) || klara.has(id)) return;
      klara.add(id); if (!forst) forst = Date.now();
      if (cup) { const rad = cup.table.get(id) || { id, name: namn, pts: 0, bas: 0 }; rad.name = namn; cup.table.set(id, rad); poang(cup.table, lista); }
    }
  };
}

/* ---------- Ski, Sky och Jetski World: samma inbjudan, var sitt rum ---------- */
function rum(bas, sorter) {
  const P = new Map(); let res = [];     // id -> {res, sid, state}
  const alla = (type, data) => P.forEach(p => send(p.res, type, data));
  setInterval(() => alla("players", [...P].map(([id, p]) => ({ id, ...p.state }))), 80);
  const R = runda(P, { varldar: [0, 1, 2, 3], cup: true, varld: v => v.mi, nasta: (v, w) => ({ mi: w, si: v.si }), paus: () => 8000,
    starta(ids, v) {
      res = []; alla("results", res);
      ids.forEach((id, i) => { const q = P.get(id); q.state.racing = true; send(q.res, "start", { slot: i, n: ids.length, mi: v.mi, si: v.si, wait: ids.length > 1 ? 12 : 9 }); });
    } });
  function route(req, r, url, sid) {
    if (!url.pathname.startsWith(bas + "/")) return false;
    const vad = url.pathname.slice(bas.length + 1);
    if (req.method === "GET" && vad === "events") {
      const id = clean(url.searchParams.get("id"));
      if (P.has(id) ? P.get(id).sid !== sid : P.size >= 12) { r.writeHead(503); r.end(); return true; }
      r.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no", Connection: "keep-alive" });
      P.set(id, { res: r, sid, state: { name: clean(url.searchParams.get("name")) } });
      send(r, "results", res);
      req.on("close", () => { if (P.get(id)?.res === r) P.delete(id); });
      return true;
    }
    if (req.method !== "POST") { r.writeHead(404); r.end(); return true; }
    let body = "";
    req.on("data", c => { body += c; if (body.length > 2000) req.destroy(); });
    req.on("end", () => {
      let m; try { m = JSON.parse(body); } catch { m = null; }
      if (!m || typeof m !== "object") { r.writeHead(400); return r.end(); }
      const p = P.get(m.id)?.sid === sid ? P.get(m.id) : null;
      if (p && vad === "state") {
        const n = k => Math.round((Number(m[k]) || 0) * 100) / 100;
        p.state = { name: clean(m.name), x: n("x"), y: n("y"), z: n("z"), h: n("h"), v: n("v"), kind: sorter.includes(m.kind) ? m.kind : sorter[0],
          look: String(m.look || "210").replace(/[^0-7]/g, "").slice(0, 3).padEnd(3, "0"), hat: int(m.hat, 0, 8), gog: int(m.gog, 0, 5), glv: int(m.glv, 0, 4),
          mi: int(m.mi, 0, 3), si: int(m.si, 0, 2), playing: !!m.playing, racing: !!m.racing, air: !!m.air, cr: !!m.cr, pose: int(m.pose, 0, 2), med: m.med !== false };
        rorelse(p);
      }
      if (p && vad === "start") {
        const ok = R.be(m.id, { mi: int(m.mi, 0, 3), si: int(m.si, 0, 2) }, !!m.mix, !!m.nu);
        r.writeHead(200, { "Content-Type": "application/json" }); return r.end(JSON.stringify(ok ? { ok: true } : { busy: true }));
      }
      if (p && vad === "finish") {
        if (!res.some(q => q.id === m.id)) {
          res.push({ id: m.id, name: p.state.name, t: Math.max(1, Number(m.t) || 0) });
          res.sort((a, b) => a.t - b.t); alla("results", res); p.state.racing = false; R.mal(m.id, p.state.name, res);
        }
        r.writeHead(200, { "Content-Type": "application/json" });
        return r.end(JSON.stringify({ place: res.findIndex(q => q.id === m.id) + 1 }));
      }
      r.writeHead(204); r.end();
    });
    return true;
  }
  const kasta = sid => P.forEach((p, id) => { if (sid === undefined || p.sid === sid) { p.res.end(); P.delete(id); } });
  return { route, kasta, namn: () => [...P.values()].map(p => esc(p.state.name)).join(", ") || "Ingen", lobby: () => [...P.values()].map(p => ({ name: p.state.name, playing: !!p.state.playing })) };
}
const skidor = rum("/ski", ["ski", "mini", "board"]), sky = rum("/sky", ["prop", "dubbel", "jet"]), jet = rum("/jet", ["sport", "stunt", "turbo"]);
/* ---------- E-Bike World: rundorna. Cupen över sex lopp sköts högre upp ---------- */
const BANOR = ["city", "forest", "grand", "snow", "desert", "beach"];
const cykelR = runda(players, { varldar: BANOR, varld: v => v.track, nasta: (v, w) => ({ track: w }), paus: () => cup.n >= CUP ? 20000 : 8000,
  starta(ids, v) {
    results = []; startAt = Date.now(); all("results", results);
    if (cup.n >= CUP) cup = { n: 0, table: new Map(), over: false, counted: false, first: 0 };
    cup.table.forEach(q => { q.bas = q.pts; }); cup.counted = false; cup.first = 0; all("cup", cupData());
    players.forEach(q => { q.state.racing = false; });
    ids.forEach((id, i) => { const q = players.get(id); q.state.racing = true; send(q.res, "start", { slot: i, track: v.track }); });
  } });

http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (lobby(req, res, url)) return;
  const sid = who(req);
  if (url.pathname === "/api/lobby" && req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400"
    });
    return res.end();
  }
  if (req.method === "GET" && url.pathname === "/api/lobby") {
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*"
    });
    return res.end(JSON.stringify({
      ebike: [...players.values()].map(p => ({ name: p.state.name, playing: !!p.state.playing })),
      ski: skidor.lobby(), sky: sky.lobby(), jet: jet.lobby()
    }));
  }
  const gamePath = url.pathname === "/" || url.pathname === "/ski" || url.pathname === "/events" || url.pathname === "/state" || url.pathname === "/start" || url.pathname === "/finish" || url.pathname.startsWith("/ski/") || /^\/(sky|jet)(\/|$)/.test(url.pathname);
  if (gamePath && !sid) { res.writeHead(303, { Location: "https://game-world.ylberdullovi.workers.dev/" }); return res.end(); }
  if (skidor.route(req, res, url, sid) || sky.route(req, res, url, sid) || jet.route(req, res, url, sid)) return;
  if (req.method === "GET" && FILES[url.pathname]) {
    const [file, type, cache] = FILES[url.pathname];
    res.writeHead(200, { "Content-Type": type, "Cache-Control": cache || "no-store", ...(type.startsWith("text/html") ? fornya(req) : {}) });
    return fs.createReadStream(path.join(__dirname, file)).pipe(res);
  }
  if (req.method === "GET" && url.pathname === "/events") {
    const id = clean(url.searchParams.get("id"));
    if (players.has(id) ? players.get(id).sid !== sid : players.size >= MAX) { res.writeHead(503); return res.end(); }
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no", Connection: "keep-alive" });
    players.set(id, { res, sid, state: { name: clean(url.searchParams.get("name")) } });
    send(res, "bonus", bonusOf(sid));
    send(res, "results", results);
    send(res, "cup", cupData());
    send(res, "players", roster());
    req.on("close", () => { if (players.get(id)?.res === res) players.delete(id); });
    return;
  }
  if (req.method === "POST") {
    let body = "";
    req.on("data", c => { body += c; if (body.length > 2000) req.destroy(); });
    req.on("end", () => {
      let m; try { m = JSON.parse(body); } catch { res.writeHead(400); return res.end(); }
      const p = players.get(m.id)?.sid === sid ? players.get(m.id) : null;
      if (p && url.pathname === "/state") {
        const n = k => Number(m[k]) || 0;
        p.state = { name: clean(m.name), x: n("x"), y: n("y"), z: n("z"), h: n("h"), veh: ["sco", "mx", "hy"].includes(m.veh) ? m.veh : "mtb", playing: !!m.playing, pose: [1, 2].includes(m.pose) ? m.pose : 0, gold: !!m.gold, emo: [1, 2, 3].includes(m.emo) ? m.emo : 0, hat: [1, 2, 3, 4, 5, 7, 8].includes(m.hat) ? m.hat : 0, skin: Number.isInteger(m.skin) && m.skin >= 0 && m.skin <= 10 ? m.skin : 0, look: /^[0-7]{3}$/.test(m.look) ? m.look : "002", off: !!m.off, rx: n("rx"), ry: n("ry"), rz: n("rz"), rh: n("rh"), racing: !!p.state.racing && (!!m.playing || Date.now() - startAt < 1500), med: m.med !== false };
        rorelse(p);
      }
      if (p && url.pathname === "/start") {
        const ok = cykelR.be(m.id, { track: BANOR.includes(m.track) ? m.track : "city" }, !!m.mix, !!m.nu);
        res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify(ok ? { ok: true } : { busy: true }));
      }
      if (p && url.pathname === "/finish" && !results.some(r => r.id === m.id)) {
        results.push({ id: m.id, name: p.state.name, t: Number(m.t) || 0 });
        results.sort((a, b) => a.t - b.t); all("results", results);
        if (!cup.over) {
          if (!cup.counted) { cup.counted = true; cup.n++; cup.first = Date.now(); }
          const row = cup.table.get(m.id) || { name: p.state.name, pts: 0 };
          row.name = p.state.name; cup.table.set(m.id, row); poang(cup.table, results);
          all("cup", cupData());
        }
        p.state.racing = false; cykelR.mal(m.id, p.state.name, results);
      }
      res.writeHead(204); res.end();
    });
    return;
  }
  res.writeHead(404); res.end();
}).listen(PORT, () => {
  console.log("E-Bike World igång på port " + PORT);
});
setInterval(() => all("players", roster()), 66);
