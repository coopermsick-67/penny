// A stand-in for the parts of Vercel the phone page uses, following the
// published API description. Nothing in the tests contacts Vercel.
// Self-contained: the desktop test also sends this function into the program.
export function standInVercel(createHash) {
  const v = { files: {}, sites: {}, deploys: 0, key: "vcp_test_key_0123456789abcdef", uploads: 0, down: false, protect: false, staged: false, added: [], forget: false, seen: [] };
  const reply = (status, body, type = "application/json") => new Response(type === "application/json" ? JSON.stringify(body) : body, { status, headers: { "content-type": type } });
  const no = (status, code, message, extra) => reply(status, { error: { code, message, ...extra } });
  v.sites["pennies.vercel.app"] = { project: "prj_1", files: { "index.html": '<meta name="application-name" content="PennyScope">old' } };
  // A temporary address stays on its first version. A long one may ask for a login.
  v.sites["first-try.tmp.now"] = { project: "prj_1", pinned: true, files: { ...v.sites["pennies.vercel.app"].files } };
  v.sites["pennies-owner.vercel.app"] = { project: "prj_1", login: true, files: {} };
  const live = project => Object.keys(v.sites).filter(k => v.sites[k].project === project && !v.sites[k].pinned);
  const show = (project, files) => { for (const k of live(project)) v.sites[k].files = files; };
  v.sites["other.vercel.app"] = { project: "prj_2", files: { "index.html": "<title>My bakery</title>" } };
  v.fetch = async (url, o = {}) => {
    const u = new URL(url), method = o.method || "GET", body = o.body == null ? Buffer.alloc(0) : Buffer.from(o.body);
    const h = Object.fromEntries(Object.entries(o.headers || {}).map(([k, x]) => [k.toLowerCase(), x]));
    if (v.down) throw Error("net::ERR_INTERNET_DISCONNECTED");
    if (u.hostname !== "api.vercel.com") {
      v.seen.push(u.href);
      if (h.authorization) throw Error("the key must only go to api.vercel.com");
      const site = v.sites[u.hostname];
      if (!site) throw Error("net::ERR_NAME_NOT_RESOLVED");
      if (v.protect || site.login) {
        // What the program sees at Vercel's login wall, recorded from the real one.
        if (o.redirect === "error") throw Error("Attempted to redirect, but redirect policy was 'error'");
        return reply(200, "<!DOCTYPE html><html><title>Login – Vercel</title></html>", "text/html");
      }
      const f = site.files[u.pathname.slice(1) || "index.html"];
      return f == null ? reply(404, "missing", "text/plain") : reply(200, f, "text/plain");
    }
    if (h.authorization !== "Bearer " + v.key) return no(403, "forbidden", "Not authorized", { invalidToken: true });
    const p = u.pathname;
    if (p === "/v2/teams") return no(403, "forbidden", "This key is limited to one project");
    if (p.startsWith("/v4/aliases/")) { const s = v.sites[p.split("/")[3]]; return s ? reply(200, { alias: p.split("/")[3], projectId: s.project }) : no(404, "not_found", "The alias was not found."); }
    if (/^\/v9\/projects\/[^/]+\/domains$/.test(p)) return v.nodomains ? no(403, "forbidden", "Not allowed") : reply(200, { domains: Object.keys(v.sites).filter(k => v.sites[k].project === p.split("/")[3] && !v.sites[k].login && !v.sites[k].pinned).map(name => ({ name, verified: true })) });
    if (p.startsWith("/v10/projects/") && p.includes("/promote/") && method === "POST") { const h = v.held; v.held = null; show(h.project, h.files); return reply(201, {}); }
    if (/^\/v10\/projects\/[^/]+\/domains$/.test(p) && method === "POST") {
      if (v.noadd) return no(403, "forbidden", "Not allowed");
      const { name } = JSON.parse(body.toString()), project = p.split("/")[3]; v.added.push(name);
      v.sites[name] = { project, files: v.lag ? {} : v.current || {}, pinned: !!v.lag }; return reply(200, { name, verified: true });
    }
    if (/^\/v2\/deployments\/[^/]+\/aliases$/.test(p) && method === "POST") { if (v.noalias) return no(403, "forbidden", "Not allowed"); const { alias } = JSON.parse(body.toString()); v.sites[alias].files = v.current; return reply(200, { alias }); }
    if (p.startsWith("/v9/projects/")) { const id = p.split("/")[3]; return reply(200, { id, name: "pennies", targets: { production: { alias: Object.keys(v.sites).filter(k => v.sites[k].project === id) } } }); }
    if (p === "/v10/projects") return reply(200, { projects: [] });
    if (p === "/v2/files" && method === "POST") {
      const sha = createHash("sha1").update(body).digest("hex");
      if (sha !== h["x-vercel-digest"] || String(body.length) !== h["x-now-size"]) return no(400, "bad_request", "Digest is not valid");
      v.files[sha] = body; v.uploads++; return reply(200, "", "text/plain");
    }
    if (p === "/v13/deployments" && method === "POST") {
      const d = JSON.parse(body.toString());
      if (v.forget) { v.files = {}; v.forget = false; }
      if (d.target !== "production" || !d.name || d.files.some(f => !v.files[f.sha])) return no(400, "missing_files", "Missing files");
      v.deploys++;
      const files = Object.fromEntries(d.files.map(f => [f.file, v.files[f.sha].toString("utf8")]));
      if (v.staged) v.held = { project: d.project, files }; else show(d.project, files);
      v.last = d.project; v.current = files;
      return reply(200, { id: "dpl_" + v.deploys, readyState: "QUEUED" });
    }
    if (p.startsWith("/v13/deployments/dpl_")) return reply(200, { id: p.split("/")[3], readyState: "READY", readySubstate: v.held ? "STAGED" : "PROMOTED", alias: live(v.last) });
    return no(404, "not_found", "Not found");
  };
  return v;
}
