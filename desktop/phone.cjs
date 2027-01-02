// Keeps the owner's own PennyScope web page up to date, so a phone only has to
// open it. After a scan the deals are locked with a key that exists on this
// computer and in the owner's private link, and a new version of the page is
// published to the owner's own Vercel project.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const API = "https://api.vercel.com";
const GAP = 15 * 60000;       // Vercel's free plan allows 100 updates a day.
const sleep = ms => new Promise(r => setTimeout(r, ms));
const b64url = b => Buffer.from(b).toString("base64url");

// The page opens this again in app/model.js.
function lock(payload, key) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", Buffer.from(key, "base64url"), iv);
  const data = Buffer.concat([c.update(zlib.gzipSync(JSON.stringify(payload))), c.final(), c.getAuthTag()]);
  return JSON.stringify({ v: 1, at: payload.at, iv: b64url(iv), data: b64url(data) });
}
// Scores and dates drift by themselves and are no reason to publish again.
const fingerprint = (payload, version) => crypto.createHash("sha1").update(JSON.stringify([version, payload.stores, payload.lists, payload.rows.map(({ score, clue, why, ...r }) => r)])).digest("hex");

function createPhone({ file, folder, config, version, safe, fetch, pace = { poll: 3000, polls: 100, retry: 10 * 60000, gap: GAP } }) {
  let state = {}, setting = false, busy = null, next = null, timer = null, phase = "";
  try { state = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* not set up */ }
  const save = () => fs.writeFileSync(file, JSON.stringify(state), { mode: 0o600 });
  const token = () => { try { return safe.decryptString(Buffer.from(state.token, "base64")); } catch { throw Error("The saved Vercel key cannot be read on this computer. Turn this off and set it up again."); } };
  const status = () => ({ on: !!state.project, site: state.site || "", link: state.project ? state.site + "?k=" + state.key : "", at: state.at || 0, dealsAt: state.dealsAt || "", error: state.error || "", busy: !!busy, phase: busy ? phase : "", waiting: !!timer });

  async function call(auth, method, route, { team, json, raw, headers } = {}) {
    const url = API + route + (team ? (route.includes("?") ? "&" : "?") + "teamId=" + encodeURIComponent(team) : "");
    let res;
    try { res = await fetch(url, { method, headers: { authorization: "Bearer " + auth, ...(json ? { "content-type": "application/json" } : {}), ...headers }, body: json ? JSON.stringify(json) : raw }); }
    catch { throw Error("Vercel could not be reached. Check the internet connection."); }
    const text = await res.text();
    let out = {}; try { out = JSON.parse(text); } catch { /* an empty answer is normal for uploads */ }
    if (res.ok) return out;
    const e = out.error || {};
    throw Object.assign(Error(res.status === 401 || e.invalidToken ? "Vercel did not accept the key. It may be mistyped, expired or deleted." :
      res.status === 429 ? "Vercel's daily limit is used up. It works again tomorrow." : "Vercel said: " + String(e.message || "error " + res.status).slice(0, 200)),
      { status: res.status, code: e.code || "", missing: e.missing, fatal: res.status === 401 || !!e.invalidToken });
  }

  async function page(url) {
    // The program's fetch does not say where a redirect ended, so ask for it to
    // stop there first. Vercel's login wall is a redirect to its own login page.
    let res, moved = false;
    const get = redirect => fetch(url, { cache: "no-store", credentials: "omit", redirect });
    try { res = await get("error").catch(e => { if (!/redirect/i.test(e.message)) throw e; moved = true; return get("follow"); }); } catch { throw Error("That web address did not open. Check it for typing mistakes."); }
    return { ok: res.ok, status: res.status, moved, text: await res.text() };
  }
  const protectedPage = p => p.status === 401 || p.status === 403 || (p.moved && /<title>[^<]*Vercel[^<]*<\/title>/i.test(p.text));
  const PROTECTED = "Your site asks visitors to log in to Vercel. In the project's Settings, open Deployment Protection and turn off Vercel Authentication, then try again.";

  // Finds the project behind the address. Refuses anything that is not PennyScope.
  async function findProject(auth, host) {
    const tries = [""];
    const ask = async (route, team) => { try { return await call(auth, "GET", route, { team }); } catch (e) { if (e.fatal || !e.status) throw e; return null; } };
    const teams = await ask("/v2/teams?limit=50");
    for (const t of (teams && teams.teams) || []) tries.push(t.id);
    for (const team of tries) {
      const alias = await ask("/v4/aliases/" + host, team);
      let id = alias && alias.projectId;
      if (!id) { const d = await ask("/v13/deployments/" + host, team); id = d && d.projectId; }
      if (!id) {
        const list = await ask("/v10/projects?limit=100", team);
        const hit = ((list && list.projects) || []).find(p => (p.alias || []).some(a => (a.domain || a) === host) || (((p.targets || {}).production || {}).alias || []).includes(host));
        id = hit && hit.id;
      }
      if (id) { const p = await ask("/v9/projects/" + id, team); return { id, team, name: (p && p.name) || host.split(".")[0], names: (((p && p.targets) || {}).production || {}).alias || [] }; }
    }
    throw Error("This key cannot see the project at " + host + ". Create a key that includes your PennyScope project.");
  }

  function appFiles() {
    const out = [];
    const walk = (dir, name) => { for (const f of fs.readdirSync(dir)) { const full = path.join(dir, f), as = name ? name + "/" + f : f; if (fs.statSync(full).isDirectory()) walk(full, as); else out.push([as, fs.readFileSync(full)]); } };
    walk(folder, "");
    out.push(["vercel.json", Buffer.from(JSON.stringify({ ...JSON.parse(fs.readFileSync(config, "utf8")), outputDirectory: "." }))]);
    return out;
  }

  async function deploy(payload) {
    const auth = token(), team = state.team;
    const files = appFiles();
    if (payload) files.push(["deals.json", Buffer.from(lock(payload, state.key))]);
    const list = files.map(([name, data]) => ({ file: name, sha: crypto.createHash("sha1").update(data).digest("hex"), size: data.length, data }));
    const upload = async f => { await call(auth, "POST", "/v2/files", { team, raw: f.data, headers: { "content-type": "application/octet-stream", "x-vercel-digest": f.sha, "x-now-size": String(f.size) } }); };
    const known = new Set(state.sent || []);
    phase = "Sending";
    for (const f of list) if (!known.has(f.sha)) await upload(f);
    const create = () => call(auth, "POST", "/v13/deployments?skipAutoDetectionConfirmation=1", { team, json: { name: state.name, project: state.project, target: "production",
      files: list.map(({ file, sha, size }) => ({ file, sha, size })), projectSettings: { framework: null, buildCommand: "", installCommand: "", outputDirectory: "." } } });
    let d;
    try { d = await create(); } catch (e) {
      // Vercel drops files it has not used for a while. Send everything again, once.
      if (e.status !== 400 || !known.size) throw e;
      for (const f of list) await upload(f);
      d = await create();
    }
    state.sent = list.filter(f => f.file !== "deals.json").map(f => f.sha);
    phase = "Publishing";
    for (let i = 0; d.readyState !== "READY"; i++) {
      if (["ERROR", "CANCELED", "BLOCKED"].includes(d.readyState)) throw Error("Vercel could not publish the page (" + d.readyState.toLowerCase() + ").");
      if (i >= pace.polls) throw Error("Vercel is taking too long to publish the page.");
      await sleep(pace.poll);
      d = await call(auth, "GET", "/v13/deployments/" + d.id, { team });
    }
    // After a rollback Vercel holds new versions back until they are promoted.
    if (d.readySubstate === "STAGED") await call(auth, "POST", "/v10/projects/" + state.project + "/promote/" + d.id, { team });
    // Trust only what a phone would see. A temporary address keeps showing the
    // version it was made for, so during setup also try the addresses Vercel
    // gave this version. After setup the address stays, because phones use it.
    phase = "Checking";
    let hosts = [new URL(state.site).host], locked = 0, added = "";
    for (let i = 0; i < 20; i++) {
      if (payload && !state.at) hosts = [...new Set([hosts[0], ...(added ? [added] : []), ...await addresses(auth, d.id)])];
      locked = 0;
      for (const host of hosts) {
        let p; try { p = await page("https://" + host + "/deals.json?t=" + Date.now()); } catch (e) { if (hosts.length === 1) throw e; continue; }
        if (protectedPage(p)) { locked++; continue; }
        if (!payload) { if (p.status === 404) return; continue; }
        try { if (JSON.parse(p.text).at === payload.at) { state.site = "https://" + host + "/"; return; } } catch { /* not switched over yet */ }
      }
      // The wall covers every address Vercel makes up itself, but not one that
      // was added to the project. Add a free one, once.
      if (locked && payload && !state.at && !added && !hosts.some(h => h.startsWith("pennyscope-"))) {
        added = await addAddress(auth);
        if (added) { i = -1; continue; }
      }
      if (locked === hosts.length) throw Error(PROTECTED);
      // An address that does not follow by itself is pointed at this version.
      const own = added || (state.at || hosts[0].startsWith("pennyscope-") ? hosts[0] : "");
      if (i === 5 && own) try { await call(auth, "POST", "/v2/deployments/" + d.id + "/aliases", { team, json: { alias: own } }); } catch (e) { if (e.fatal) throw e; }
      await sleep(pace.poll);
    }
    throw Error("The page was sent, but the new deals do not show at " + hosts.slice(0, 4).join(", ") + "." + (locked ? " " + PROTECTED : ""));
  }
  async function addAddress(auth) {
    const name = "pennyscope-" + crypto.randomBytes(4).toString("hex") + ".vercel.app";
    try { await call(auth, "POST", "/v10/projects/" + state.project + "/domains", { team: state.team, json: { name } }); return name; }
    catch (e) { if (e.fatal || !e.status) throw e; return ""; }
  }
  // Where Vercel shows this version, lasting project addresses first.
  async function addresses(auth, id) {
    const ask = async route => { try { return await call(auth, "GET", route, { team: state.team }); } catch (e) { if (e.fatal) throw e; return {}; } };
    const own = ((await ask("/v9/projects/" + state.project + "/domains?production=true")).domains || []).filter(x => x.verified !== false && !x.redirect).map(x => x.name);
    const given = [...((await ask("/v13/deployments/" + id)).alias || [])].sort((a, b) => a.length - b.length);
    return [...own, ...given].filter(x => /^[a-z0-9.-]+$/i.test(x) && !x.startsWith("*")).slice(0, 8);
  }

  // One update at a time. A newer scan replaces one that is still waiting.
  function run(payload, tries = 0) {
    clearTimeout(timer); timer = null;
    if (busy) { next = payload; return busy; }
    busy = (async () => {
      let out;
      try {
        await deploy(payload);
        Object.assign(state, { at: Date.now(), dealsAt: payload.at, print: fingerprint(payload, version), error: "" });
        out = { ok: true };
      } catch (e) {
        state.error = e.message; out = { ok: false, reason: e.message };
        if (!e.fatal && tries < 3 && state.project) { timer = setTimeout(() => run(payload, tries + 1), pace.retry); if (timer.unref) timer.unref(); }
      }
      if (state.project) { state.tried = Date.now(); save(); }
      busy = null;
      if (next) { const p = next; next = null; publish(p); }
      return out;
    })();
    return busy;
  }
  function publish(payload) {
    if (!state.project || setting) return { ok: false, reason: "off" };
    if (!payload || !payload.rows.length) return { ok: false, reason: "No deals yet." };
    if (!state.error && state.print === fingerprint(payload, version)) return { ok: true, same: true };
    if (busy) { next = payload; return { ok: true, waiting: true }; }
    const wait = (state.tried || 0) + pace.gap - Date.now();
    if (wait <= 0) return run(payload);
    clearTimeout(timer); timer = setTimeout(() => run(payload), wait); if (timer.unref) timer.unref();
    return { ok: true, waiting: true };
  }

  async function connect(setup) {
    if (setting) throw Error("Setup is already running.");
    setting = true;
    try { return await link(setup); } finally { setting = false; }
  }
  async function link({ site, key, payload }) {
    if (busy) throw Error("An update is running. Try again in a minute.");
    let u; try { u = new URL(String(site).trim()); } catch { /* handled below */ }
    if (!u || u.protocol !== "https:" || u.username) throw Error("Use the full web address, starting with https.");
    const auth = String(key || "").trim();
    if (!/^[\w-]{20,200}$/.test(auth)) throw Error("That does not look like a Vercel key. Copy it again.");
    if (!payload || !payload.rows.length) throw Error("There are no deals to send yet. Run a scan first.");
    const home = u.origin + "/", p = await page(home);
    if (protectedPage(p)) throw Error(PROTECTED);
    if (!p.ok || !p.text.includes('name="application-name" content="PennyScope"')) throw Error("The page at " + u.host + " is not PennyScope, so nothing was changed there.");
    const project = await findProject(auth, u.host);
    // An address that belongs to one old version never changes. Use the project's lasting one.
    const host = !project.names.length || project.names.includes(u.host) ? u.host : [...project.names].sort((a, b) => a.length - b.length)[0];
    const old = state;
    state = { site: "https://" + host + "/", project: project.id, name: project.name, team: project.team, token: safe.encryptString(auth).toString("base64"),
      key: old.project === project.id && old.key ? old.key : b64url(crypto.randomBytes(32)) };
    const out = await run(payload);
    if (!out.ok) { clearTimeout(timer); timer = null; state = old; if (old.project) save(); else fs.rmSync(file, { force: true }); throw Error(out.reason); }
    return status();
  }
  async function disconnect() {
    if (setting) throw Error("Setup is already running.");
    setting = true;
    let removed = false;
    try {
      clearTimeout(timer); timer = null; next = null;
      if (busy) await busy;
      clearTimeout(timer); timer = null;
      if (state.project) try { await deploy(null); removed = true; } catch { /* the key may be gone already */ }
      state = {}; fs.rmSync(file, { force: true });
    } finally { setting = false; }
    return { ...status(), removed };
  }
  return { status, connect, disconnect, publish, update: payload => state.project ? run(payload) : { ok: false, reason: "off" } };
}
module.exports = { createPhone, lock };
