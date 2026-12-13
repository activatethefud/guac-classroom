// SPDX-License-Identifier: MIT
// The pool portal: ONE button. It hands you the next free session, or puts
// you in a fair queue and tells you where you are, entering you by itself the
// moment a session frees. Signed links are minted for guacamole-auth-json, so
// nothing is typed and no password reaches the browser.
//
//   node portal.mjs        env: JSON_SECRET_KEY, GUAC_URL, PORT, SESSIONS,
//                          VNC_PASSWORD, GRACE_MS, STATE_DIR, SESSIONS_FILE
//
// Three things make the pool honest, and each is a place the naive version
// breaks:
//  - allocation is atomic. Node's handler loop is single-threaded, so pick()
//    runs to completion without interleaving a second click: two students
//    can never be handed one session.
//  - occupancy is the guest's, not the click's. A session is in use while
//    guacd has a TCP connection to its VNC port (poller below); a click only
//    reserves it for GRACE_MS, the time that connection needs to appear. A
//    closed tab frees the session without a lease to rot.
//  - it is FIFO: a newcomer cannot jump the queue, and a waiter re-enters by
//    itself (the waiting page reloads /claim every 3 s).
import { createHmac, createCipheriv, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import net from "node:net";
import { appendFileSync, readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";

const KEY = Buffer.from(process.env.JSON_SECRET_KEY ?? "", "hex");
if (KEY.length !== 16) throw new Error("JSON_SECRET_KEY must be 32 hex digits");
const GUAC = process.env.GUAC_URL ?? "http://127.0.0.1:8090/guacamole";
const PORT = Number(process.env.PORT ?? 8091);
// Loopback when run from the checkout; 0.0.0.0 inside the container, where a
// published port reaches the container interface and never its loopback. Compose
// publishes 127.0.0.1:8091, so the host is still the only one that can reach it.
const HOST = process.env.HOST ?? "127.0.0.1";
const GRACE_MS = Number(process.env.GRACE_MS ?? 45_000);
// Where the two files it writes live: next to the script when run from the
// checkout, /state in the container (docker-compose.yml mounts ./state there),
// so the claims and the click log survive a container being recreated.
const STATE_DIR = process.env.STATE_DIR ?? new URL(".", import.meta.url).pathname;
const LOG = `${STATE_DIR.replace(/\/$/, "")}/events.jsonl`;
const STATE = `${STATE_DIR.replace(/\/$/, "")}/pool.json`;

// What the sessions are: id (a card's and the link's), the container to ask
// about, and the VNC address guacd should reach (a compose service name and
// the image's port). sessions.example.json is the shape.
const SESSIONS_FILE = process.env.SESSIONS_FILE ?? new URL("./sessions.json", import.meta.url).pathname;
const SESSIONS = process.env.SESSIONS
  ? JSON.parse(process.env.SESSIONS)
  : JSON.parse(readFileSync(SESSIONS_FILE, "utf8"));

// The teacher's own desktop: one container with a browser in it, never handed
// out by the pool — reached from /admin after a password. ADMIN_PASSWORD holds
// a scrypt hash (scripts/admin-password.sh writes it); empty means the page
// refuses to do anything rather than opening a desktop to anyone.
const ADMIN = {
	container: process.env.ADMIN_CONTAINER ?? "class-admin",
	vnc: process.env.ADMIN_VNC ?? "admin:5901",
	conn: "Admin",
	hash: (process.env.ADMIN_PASSWORD ?? "").trim(),
};

/** Compare a typed password against the stored scrypt hash, in constant time. */
function adminPasswordOk(pw) {
	// "scrypt:<saltHex>:<hashHex>" — colons, not dollars: .env is read by docker
	// compose, which expands $NAME in values and would nibble the hash.
	const [alg, salt, want] = ADMIN.hash.split(":");
	if (alg !== "scrypt" || !salt || !want) return false;
	const expected = Buffer.from(want, "hex");
	const got = scryptSync(pw.normalize("NFKC"), Buffer.from(salt, "hex"), expected.length);
	return got.length === expected.length && timingSafeEqual(got, expected);
}

// Five wrong passwords per address per ten minutes, then a wait: /admin is the
// only door with a secret behind it, so it gets the only throttle.
const attempts = new Map();
function throttled(ip) {
	const now = Date.now();
	const rec = attempts.get(ip);
	if (!rec || now - rec.at > 10 * 60_000) return false;
	return rec.n >= 5;
}
function noteAttempt(ip, ok) {
	const now = Date.now();
	if (ok) return attempts.delete(ip);
	const rec = attempts.get(ip);
	attempts.set(ip, !rec || now - rec.at > 10 * 60_000 ? { n: 1, at: now } : { n: rec.n + 1, at: rec.at });
}

// claims: session id -> { token, name, at, live }   (live: a TCP session exists)
// queue:  [{ token, name, at }] in arrival order
// A truncated pool.json (a crash mid-write, a full disk) must not stop the
// portal from booting: the claims are recoverable, the log is the truth.
let st = { claims: {}, queue: [] };
try {
	if (existsSync(STATE)) st = JSON.parse(readFileSync(STATE, "utf8"));
} catch (e) {
	console.error(`pool: ${STATE} is unreadable (${e.message}); starting empty`);
}
st.claims ??= {};
st.queue ??= [];
// Written to a temporary name and renamed: a reader (or a restart) never sees
// half a file, so a claim written before a crash is still there after it.
const save = () => {
	const tmp = `${STATE}.tmp`;
	writeFileSync(tmp, JSON.stringify(st, null, 2));
	renameSync(tmp, STATE);
};
const log = (e) => appendFileSync(LOG, JSON.stringify({ ts: new Date().toISOString(), ...e }) + "\n");

const sh = (cmd, args) =>
  new Promise((r) => execFile(cmd, args, { timeout: 4000 }, (err, out) => r(err ? "" : String(out))));

/**
 * Is this session's desktop actually there — container running *and* Xvnc
 * listening? A container is "running" seconds before its VNC server accepts, and
 * that gap is the one a class hits when everybody clicks at 8:00: the pool must
 * not hand out a desktop whose screen cannot be reached yet, and must not hand out
 * a stopped one at all.
 *
 * One `docker ps` for the whole fleet plus one TCP connect per running session,
 * cached for a couple of seconds, so page refreshes do not hammer the daemon and
 * pick() can stay synchronous.
 */
const fleet = new Map();   // id -> { state, ready }
let fleetAt = 0;

const portOpen = (host, port, ms = 800) =>
  new Promise((resolve) => {
    const sock = net.connect({ host, port });
    const done = (v) => { sock.destroy(); resolve(v); };
    sock.setTimeout(ms, () => done(false));
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
  });

async function refreshFleet() {
  if (Date.now() - fleetAt < 2500) return;
  fleetAt = Date.now();
  const out = await sh("docker", ["ps", "-a", "--format", "{{.Names}}\t{{.State}}"]);
  const states = new Map();
  for (const line of out.trim().split("\n")) {
    const [name, state] = line.split("\t").map((x) => (x ?? "").trim());
    if (name) states.set(name, state);
  }
  await Promise.all(
    SESSIONS.map(async (s) => {
      const state = states.get(s.container) ?? "missing";
      const [host, port] = s.vnc.split(":");
      const ready = state === "running" && (await portOpen(host, Number(port)));
      fleet.set(s.id, { state, ready });
    }),
  );
  fleet.set("admin", { state: states.get(ADMIN.container) ?? "missing", ready: true });
}

/** Ready to be handed out (the answer pick() uses). */
const ready = (id) => fleet.get(id)?.ready === true;

/**
 * Is anybody connected to this session's VNC port right now?
 *
 * Read from /proc/net/tcp{,6} inside the container instead of shelling out to
 * `ss`: the image has no iproute2, and a probe that silently answers "nothing"
 * makes every session look free — two students then land in one desktop. There
 * the port is hex and state 01 is ESTABLISHED.
 *
 * Returns null when the container cannot be asked at all (stopped, being
 * recreated); the caller keeps the claim in that case rather than freeing a
 * session somebody may be sitting in.
 */
const portHex = (vnc) => Number(String(vnc).split(":")[1]).toString(16).toUpperCase().padStart(4, "0");

async function occupied(s) {
	const p = portHex(s.vnc);
	const out = await sh("docker", [
		"exec", s.container, "sh", "-c",
		`awk -v p=${p} 'FNR>1 && $2 ~ ":"p"$" && $4 == "01" {n++} END {print n+0}' /proc/net/tcp /proc/net/tcp6 2>/dev/null`,
	]);
	const n = out.trim();
	return /^\d+$/.test(n) ? Number(n) > 0 : null;
}

async function poll() {
  await refreshFleet();
  await Promise.all(
    SESSIONS.map(async (s) => {
      const c = st.claims[s.id];
      if (!c) return;
      // A container that is not running cannot be asked: keep the claim.
      if (fleet.get(s.id)?.state !== "running") { c.live = true; return; }
      const live = await occupied(s);
      // Unknown (the container did not answer) counts as "in use": freeing a
      // session that somebody is sitting in is the bug this probe exists for.
      c.live = live === null ? true : live;
      if (live === false && Date.now() - c.at > GRACE_MS) {
        log({ action: "freed", sid: s.id, token: c.token, why: "no connection" });
        delete st.claims[s.id];
      }
    }),
  );
  save();
}
setInterval(() => poll().catch(() => {}), 3000);

/** The connection's name: ASCII only (see the README), and the client's link
 *  path once base64'd. */
const connName = (s) => `Session ${s.id.slice(1)}`;

/** The same minting, for the admin container: one connection, named "Admin". */
function adminPayload(token) {
	return {
		username: `admin-${String(token).slice(0, 8)}`,
		expires: Date.now() + 120_000,
		connections: {
			[ADMIN.conn]: {
				id: `admin-${String(token).slice(0, 8)}`,
				protocol: "vnc",
				parameters: {
					hostname: ADMIN.vnc.split(":")[0],
					port: ADMIN.vnc.split(":")[1],
					password: process.env.VNC_PASSWORD ?? "headless",
					"color-depth": "24",
					"enable-clipboard": "true",
				},
			},
		},
	};
}

/** What one click asks Guacamole for: a user named after the claim (never a
 *  student's name, which is the portal's business) and exactly one connection. */
const buildPayload = (s, c) => ({
  username: `pool-${String(c.token).slice(0, 8)}`,
  expires: Date.now() + 120_000,
  connections: {
    // ASCII only: Guacamole's client btoa()s this name, and a "č" in
    // "Učenik 01" throws InvalidCharacterError and blanks the whole page.
    [connName(s)]: {
      id: `${s.id}-${String(c.token).slice(0, 8)}`,
      protocol: "vnc",
      parameters: {
        hostname: s.vnc.split(":")[0],
        port: s.vnc.split(":")[1],
        password: process.env.VNC_PASSWORD ?? "headless",
        "color-depth": "24",
        "enable-clipboard": "true",
      },
    },
  },
});

/** guacamole-auth-json's wire format: HMAC-SHA256 over the JSON, prepended to
 *  it, AES-128-CBC with a zero IV, base64. */
const seal = (payload) => {
  const json = JSON.stringify(payload);
  const mac = createHmac("sha256", KEY).update(json).digest();
  const enc = createCipheriv("aes-128-cbc", KEY, Buffer.alloc(16));
  return Buffer.concat([enc.update(Buffer.concat([mac, Buffer.from(json)])), enc.final()]).toString("base64");
};

/**
 * The client identifier Guacamole's router expects (`#/client/<id>`): base64url
 * of `<connection identifier>\x00<type>\x00<data source>`, where the type is
 * "c" for a connection and a JSON-auth connection's identifier is its name.
 * Base64 of the name alone is not enough: the client then has no data source
 * ("GUAC_DATA_SOURCE=undefined") and the tunnel fails with
 * "an internal error has occurred within the Guacamole server".
 */
const clientId = (connection, dataSource) =>
  Buffer.from([connection, "c", dataSource].join("\u0000"), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/**
 * Turn a sealed payload into the URL that opens *that connection*, not
 * Guacamole's home screen with its connections list (which is where a plain
 * `#/?data=` link lands once the browser already holds a session, and what a
 * student reads as "the button did not let me in").
 *
 *   POST /api/tokens  { data }      → authToken          (the portal's doing)
 *   /?token=<authToken>#/client/<b64(connection name)>
 *
 * A JSON-auth connection's identifier *is* its name, so the client path is the
 * name base64'd — the same value the API reports for the connection.
 */
async function broker(s, payload, conn = connName(s)) {
  const data = seal(payload);
  const r = await fetch(`${GUAC}/api/tokens`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ data }).toString(),
  });
  if (!r.ok) throw new Error(`guacamole answered ${r.status} to /api/tokens`);
  const { authToken, dataSource } = await r.json();
  if (!authToken) throw new Error("guacamole gave no authToken");
  return `${GUAC}/?token=${encodeURIComponent(authToken)}#/client/${clientId(conn, dataSource ?? "json")}`;
}

/**
 * The allocation itself: no await inside, so it is atomic against another
 * request. A session is free when nobody holds it, or when its holder's
 * connection never appeared and the grace period is over.
 */
function pick(token, now) {
  for (const s of SESSIONS) {
    // Running and accepting VNC, or it is not a session yet (a stopped or
    // booting one stays out of the pool; the student queues instead of landing
    // on an error page).
    if (!ready(s.id)) continue;
    const c = st.claims[s.id];
    if (c && (c.live || now - c.at <= GRACE_MS)) continue;
    if (c) log({ action: "freed", sid: s.id, token: c.token, why: "grace over" });
    delete st.claims[s.id];
    return s;
  }
  return null;
}

const head = (token) => st.queue.length > 0 && st.queue[0].token === token;
const dropFromQueue = (token) => {
  const i = st.queue.findIndex((w) => w.token === token);
  if (i >= 0) st.queue.splice(i, 1);
};

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const page = (title, body) => `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title>
<style>
 body{font:16px system-ui;background:#0b0f19;color:#e6e9ef;margin:0;padding:56px 32px;text-align:center}
 h1{font-size:22px;margin:0 0 8px;font-weight:600}
 p{color:#9aa4b2;margin:6px 0}
 a.btn,button.btn{display:inline-block;margin-top:22px;padding:14px 28px;border-radius:12px;border:0;
   background:#2563eb;color:#fff;font:600 17px system-ui;text-decoration:none;cursor:pointer}
 .muted{color:#5b6577;font-size:13px;margin-top:28px}
 .pos{font-size:44px;font-weight:700;color:#8ab4ff;margin:18px 0 2px}
</style>${body}`;

const cookies = (req) => Object.fromEntries((req.headers.cookie ?? "").split(";").map((c) => c.trim().split("=").map(decodeURIComponent)).filter((p) => p[0]));
const tokenOf = (req, url) => {
  const t = url.searchParams.get("t") ?? cookies(req).token;
  if (t) return t;
  const fresh = randomUUID();
  return fresh;
};

function home(token) {
  const mine = Object.entries(st.claims).find(([_, c]) => c.token === token);
  const queued = st.queue.find((w) => w.token === token);
  if (mine) {
    const [sid] = mine;
    return page("Session", `<h1>You are in session ${esc(sid.toUpperCase())}</h1>
      <p>The session is in its own tab; this page is just the status.</p>
      <a class="btn" href="/enter?t=${token}">Resume →</a>
      <a class="btn" style="background:#334155" href="/release?t=${token}">Release</a>`);
  }
  if (queued) return waiting(token);
  const freeCount = SESSIONS.filter((s) => ready(s.id) && !st.claims[s.id]).length;
  return page("Enter", `<h1>Free sessions: ${freeCount}/${SESSIONS.length}</h1>
    <p>The button takes the first free session. If none is free you join a queue and enter by yourself the moment one frees up.</p>
    <a class="btn" href="/claim?t=${token}">Enter →</a>
    <p class="muted">guacamole-auth-json: no username, no password, nothing to type.
    · <a style="color:#5b6577" href="/admin">admin</a></p>`);
}

function waiting(token) {
  const i = st.queue.findIndex((w) => w.token === token);
  const pos = i + 1;
  return page(
    "Waiting",
    `<meta http-equiv="refresh" content="3">
     <h1>No free session</h1>
     <div class="pos">${pos}</div>
     <p>in the queue — this page refreshes itself and enters you automatically.</p>
     <a class="btn" style="background:#334155" href="/leave?t=${token}">Leave the queue</a>
     <p class="muted">${st.queue.length} waiting · ${SESSIONS.length} sessions</p>`,
  );
}

const http = await import("node:http");
http
  .createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const ip = req.headers["x-forwarded-for"]?.toString().split(",")[0] ?? req.socket.remoteAddress ?? "?";
    const token = tokenOf(req, url);
    const setToken = { "set-cookie": `token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax` };
    const send = (code, body, headers = {}) =>
      res.writeHead(code, { "content-type": "text/html; charset=utf-8", ...setToken, ...headers }).end(body);

    if (url.pathname === "/") {
      // The single button: if this browser already holds a session, go to it.
      const mine = Object.entries(st.claims).find(([_, c]) => c.token === token);
      if (mine) return send(302, "", { location: `/enter?t=${token}` });
      return send(200, home(token));
    }

    if (url.pathname === "/claim") {
      const now = Date.now();
      // Already in? Do not take a second session.
      const mine = Object.entries(st.claims).find(([_, c]) => c.token === token);
      if (mine) return send(302, "", { location: `/enter?t=${token}` });
      // FIFO: a newcomer waits behind anyone already waiting.
      if (st.queue.length > 0 && !head(token)) {
        if (!st.queue.some((w) => w.token === token)) {
          st.queue.push({ token, at: now });
          log({ action: "queued", token, pos: st.queue.length, ip });
          save();
        }
        return send(200, waiting(token));
      }
      const s = pick(token, now);
      if (!s) {
        if (!st.queue.some((w) => w.token === token)) {
          st.queue.push({ token, at: now });
          log({ action: "queued", token, pos: st.queue.length, ip });
          save();
        }
        return send(200, waiting(token));
      }
      dropFromQueue(token);
      st.claims[s.id] = { token, at: now, live: false };
      save();
      log({ action: "claim", sid: s.id, token, ip });
      return send(302, "", { location: `/enter?t=${token}` });
    }

    if (url.pathname === "/enter") {
      const mine = Object.entries(st.claims).find(([_, c]) => c.token === token);
      if (!mine) return send(302, "", { location: "/" });
      const [sid] = mine;
      const s = SESSIONS.find((x) => x.id === sid);
      const payload = buildPayload(s, mine[1]);
      let location;
      try {
        location = await broker(s, payload);
      } catch (e) {
        log({ action: "error", sid, token, ip, why: String(e.message ?? e) });
        return send(502, page("Error", `<h1>Guacamole is not responding</h1><p>${esc(e.message ?? e)}</p>
          <a class="btn" href="/">Back</a>`));
      }
      log({ action: "enter", sid, token, ip });   // never the token itself
      return send(302, "", { location });
    }

    if (url.pathname === "/release" || url.pathname === "/leave") {
      dropFromQueue(token);
      for (const [sid, c] of Object.entries(st.claims)) {
        if (c.token === token) {
          delete st.claims[sid];
          log({ action: url.pathname === "/release" ? "release" : "leave", sid, token, ip });
        }
      }
      save();
      return send(302, "", { location: "/" });
    }

    // The admin session: a password, then a desktop with a browser in it.
    if (url.pathname === "/admin" && req.method === "GET") {
      if (!ADMIN.hash) return send(503, page("Admin", `<h1>The admin session has no password</h1>
        <p>Set one with <code>make admin-password</code> and recreate the portal.</p>`));
      return send(200, page("Admin", `<h1>Admin session</h1>
        <p>A desktop of your own, with a browser in it. Not one of the students' sessions.</p>
        <form method="post" action="/admin" style="margin-top:22px">
          <input name="password" type="password" autofocus placeholder="password"
                 style="padding:14px 18px;border-radius:12px;border:1px solid #26304a;background:#111827;color:#e6e9ef;font:16px system-ui">
          <button class="btn" type="submit" style="margin-left:8px">Enter →</button>
        </form>`));
    }
    if (url.pathname === "/admin" && req.method === "POST") {
      if (!ADMIN.hash) return send(503, page("Admin", `<h1>The admin session has no password</h1>`));
      if (throttled(ip)) {
        log({ action: "admin-throttled", ip });
        return send(429, page("Admin", `<h1>Too many attempts</h1>
          <p>Wait ten minutes.</p><a class="btn" href="/">Back</a>`));
      }
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 4096) break;
      }
      const pw = new URLSearchParams(body).get("password") ?? "";
      const ok = adminPasswordOk(pw);
      noteAttempt(ip, ok);
      log({ action: ok ? "admin-enter" : "admin-fail", ip });
      if (!ok) {
        return send(401, page("Admin", `<h1>Wrong password</h1>
          <a class="btn" href="/admin">Try again</a>`));
      }
      await refreshFleet();
      if (fleet.get("admin")?.state !== "running") {
        return send(503, page("Admin", `<h1>The admin desktop is not running</h1>
          <p><code>docker compose up -d admin</code> starts it.</p><a class="btn" href="/">Back</a>`));
      }
      try {
        const location = await broker({ vnc: ADMIN.vnc, id: "admin" }, adminPayload(token), ADMIN.conn);
        return send(302, "", { location });
      } catch (e) {
        log({ action: "error", sid: "admin", token, ip, why: String(e.message ?? e) });
        return send(502, page("Error", `<h1>Guacamole is not responding</h1><p>${esc(e.message ?? e)}</p>
          <a class="btn" href="/">Back</a>`));
      }
    }

    if (url.pathname === "/status") {
      await refreshFleet();
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify(
          {
            sessions: SESSIONS.map((s) => ({
              id: s.id,
              ready: ready(s.id),
              state: fleet.get(s.id)?.state ?? "unknown",
              claim: st.claims[s.id] ?? null,
            })),
            queue: st.queue.map((w, i) => ({ pos: i + 1, token: w.token.slice(0, 8) })),
            you: {
              claim: Object.entries(st.claims).find(([_, c]) => c.token === token)?.[0] ?? null,
              queued: st.queue.findIndex((w) => w.token === token) + 1 || null,
            },
          },
          null, 2),
      );
      return;
    }

    if (url.pathname === "/log") {
      const lines = existsSync(LOG) ? readFileSync(LOG, "utf8").trim().split("\n").slice(-30).reverse() : [];
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end(lines.join("\n") || "(empty)");
      return;
    }
    res.writeHead(404).end("not found");
  })
  .listen(PORT, HOST, () => console.log(`pool: http://${HOST}:${PORT}/   guacamole: ${GUAC}`));
