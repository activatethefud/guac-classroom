# guac-classroom

A browser classroom on Apache Guacamole: **one button** that hands each student
the next free Linux session, or a fair queue with their position in it. No
credentials are typed and none reach the browser — the portal mints a sealed,
short-lived `guacamole-auth-json` payload per click, and Guacamole logs the
student straight into a session.

Built for the mixed case: half the class in a lab, half on Zoom, everyone in
the same image within seconds, and every click logged.

<p align="center">
  <img src="docs/portal.png" alt="The portal: one button and the number of free sessions" width="420">
  <img src="docs/queue.png" alt="No free session: position in the queue, entering by itself" width="420">
</p>

<p align="center">
  <img src="docs/session.png" alt="A session: the light Arc theme, Papirus icons, the lesson's launchers on the desktop" width="700">
</p>

<p align="center">
  <img src="docs/pool.png" alt="The shared pool, open in Thunar inside a session" width="440">
  <img src="docs/scratch.png" alt="Scratch (TurboWarp), offline, in a session" width="440">
</p>

<p align="center">
  <img src="docs/admin.png" alt="The admin session: a desktop with a browser in it, on the class site" width="440">
  <img src="docs/jupyterlite.png" alt="JupyterLite — Python notebooks in the session's browser, offline" width="440">
</p>

<p align="center">
  <img src="docs/dabblecad.png" alt="DabbleCAD — 3D design in the session, offline" width="700">
</p>

The interface is in English. A student needs one thing: the URL. The button
gives them a desktop with LibreOffice, GIMP, Inkscape, Scratch and a Python IDE,
and everything they save in `~/pool` is there in the next session too. All
screenshots are from the running bench in `docs/`.

**Live:** <https://skola.home.kg> — the stack runs here, in Docker; the server
only points at it (see [Deployed](#deployed-https-skolahomekg)).

```
            ┌──────────────┐   /  /claim  /release  /status  /log
  student → │   portal     │  (Node, no deps) ── SQLite-free JSON state + JSONL log
            └──────┬───────┘
                   │ 302 → /guacamole/?token=…#/client/<id>
            ┌──────▼───────┐        guacamole-auth-json: HMAC-SHA256 +
            │  Guacamole   │        AES-128-CBC(0 IV), 120 s expiry
            │   (guacd)    │
            └──────┬───────┘
        VNC/RDP    │  one connection per claimed session
        ┌──────────┼──────────┐
   ┌────▼───┐ ┌────▼───┐ ┌────▼───┐
   └────────┘ └────────┘ └────────┘   … s1 … s20: one Xfce desktop each,
                                      one home each (./homes/<id>)
```

## Quick start

```sh
cp .env.example .env && make key     # a random 128-bit JSON_SECRET_KEY
make up                              # build the desktop image, seed homes, start everything
make portal                          # starts the portal container, http://127.0.0.1:8091/  — the button
make status                          # who holds what, and the queue
make log                             # the click log
make down                            # stop it all
```

`make up` builds `docker/Dockerfile` (5.9 GB: Xfce, LibreOffice, GIMP, Inkscape, Thonny, TurboWarp, DabbleCAD, epiphany, JupyterLite+Pyodide, numpy/pandas/matplotlib/scipy)
and seeds `./homes/<id>` from it; `docker compose build` alone rebuilds it.

`make` on NixOS: `nix shell nixpkgs#gnumake`; everything it calls is plain
`docker compose`, `node` and `sh`, so you can run those by hand.

Open the portal in four tabs to see the queue: three tabs get a desktop, the
fourth is told to wait, and enters by itself as soon as one frees.

## The pool, and why it is written this way

Three details decide whether a pool is honest or a toy:

1. **Allocation is atomic.** `pick()` in `portal.mjs` runs with no `await`
   inside, and Node's handler loop is single-threaded, so two clicks cannot be
   handed one session. With more than one portal process you need a real lock
   (SQLite `BEGIN IMMEDIATE`, Redis `SETNX`) — see Roadmap.
2. **Occupancy is the guest's, not the click's.** A session is "in use" while
   guacd has an established TCP connection to its VNC port — read from
   `/proc/net/tcp{,6}` *inside* the container (hex port, state `01`), because the
   image has no `iproute2`: a probe that shells out to `ss` answers zero there,
   and zero means "free", which put two students in one desktop once. A click only *reserves*
   it for `GRACE_MS` (45 s), the time that connection needs to appear. So a
   closed tab, a crash or a dropped network frees the session within one poll —
   there is no lease to rot, and no "phantom busy" all lesson.
3. **It is FIFO.** A claim is granted only when you are the head of the queue,
   so a newcomer cannot jump ahead; the waiting page reloads `/claim` every 3 s
   and enters by itself. No refresh race, no "try again" button.
4. **Only a desktop that is actually there is handed out.** One `docker ps` plus
   one TCP connect per running session (cached for 2.5 s) says whether Xvnc is
   *listening* — "running" is not enough, a container accepts VNC seconds later,
   and that gap is exactly what a class hits at 8:00. A stopped or booting
   session stays out of the pool, so a student queues instead of landing on an
   error page.
5. **The state file is written atomically** (`pool.json.tmp` + rename) and a
   truncated one is not fatal at startup: a claim recorded before a crash is still
   there after it.

`N=60 scripts/race-check.sh` is the stampede test: sixty clicks at the same
instant must produce as many *distinct* sessions as are free and ready, and a place
in the queue for everyone else,
and a session that is stopped must not be handed out. Current run:

```
ok: 60 clicks at once → 20 distinct sessions, 40 queued, no session twice
ok: s1 stopped → not handed out (s2 got a different one)
```

## The credential model

Nothing is hashed into the page, because there is nothing to hash: the portal
holds the secret, Guacamole holds the same secret, and the browser gets an
opaque blob.

```js
const json = JSON.stringify({ username, expires: Date.now() + 120_000, connections: { … } });
const mac  = createHmac("sha256", KEY).update(json).digest();          // 1. sign
const enc  = createCipheriv("aes-128-cbc", KEY, Buffer.alloc(16));     // 2. seal
const data = Buffer.concat([enc.update(Buffer.concat([mac, Buffer.from(json)])), enc.final()]).toString("base64");
// → 302 to /guacamole/#/?data=<data>                                    (3. spend)
```

Verify it against a running Guacamole at any time:

```sh
curl -s -X POST --data-urlencode "data=$DATA" http://127.0.0.1:8090/guacamole/api/tokens
# → {"username":"…","authToken":"…"}   means the sign+seal is right
```

The RDP/SSH variants carry the backend credential **inside** that sealed blob,
so for `xrdp` the Linux password lives on the server (encrypt it at rest; a
hash cannot be replayed to PAM) and never reaches the browser. What *can* be
hashed: the portal's own login or a per-student PIN.

## The desktop image (`docker/`)

`accetto/ubuntu-vnc-xfce-g3` plus what a lesson needs:

| Package | Why |
|---|---|
| `libreoffice-writer` `-calc` `-impress` `-gtk3` | the suite, with the GTK 3 UI so it is a client of the session's own display, plus `libreoffice-l10n-sr` and `hunspell-sr` for Serbian UI and spell checking |
| `gimp` | image editing |
| `epiphany-browser` | the light browser: JupyterLite runs in it, and it is the only app that needs one |
| `python3-numpy` `-pandas` `-matplotlib` `-scipy` | native Python for scripts, matplotlib and turtle (`python3-tk` was already there) |
| JupyterLite + Pyodide (`/opt/jupyterlite`, `jupyterlite.desktop`) | offline notebooks in the browser; the site and packages are baked into the image |
| **DabbleCAD** 2.7.0 (`/opt/dabblecad`, `dabblecad.desktop`) | 3D design / 3D printing, a Tinkercad alternative, offline. An Electron AppImage unpacked at build time and run with `--no-sandbox` and the SwiftShader flags TurboWarp needs (Xvnc has no GLX) |
| `inkscape` | vector graphics: SVG, PDF, diagrams |
| `thonny`, `python3-tk` | a Python IDE **and tkinter**, so `import turtle` draws into the session (`turtle` needs Tk and a display) — verified in a session: `python3 -c 'import turtle'` and Thonny's first-run window. Thonny ships a **“Support Ukraine” toolbar button**; the build removes that command from `thonny/workbench.py` (with an assert, so a Thonny update fails loudly instead of silently putting the button back) — a classroom with students of many nationalities carries no political message of its own |
| TurboWarp (`/opt/turbowarp`, from its GitHub release) | **Scratch offline**: the editor and player, `.sb3` projects open and run without a network. Its wrapper passes `--no-sandbox` (Electron in a container) and `--use-gl=angle --use-angle=swiftshader`, because Xvnc has no GLX and the app otherwise greets you with *"System is not supported"* |
| `nfs-common` | mounting the pool (below) |
| `fonts-dejavu-core` `fonts-liberation` | documents on screen match paper |

The image keeps accetto's tini entrypoint and uid 1001; only a wrapper is
prepended (`docker/entrypoint-pool.sh`).

## Testing

Two scripts, both without a browser (the first takes one session for a second,
the second takes two):

| script | what it proves |
|---|---|
| `scripts/smoke.sh` | the portal answers, `/status` is the expected JSON, a claim redirects to `/enter`, `/enter` mints a `/guacamole/?token=…#/client/…` link, the click log records it, and the claim is given back |
| `scripts/occupancy-check.sh` | a **real TCP connection** to a session's VNC port makes the portal call that session busy, and a second claim then gets a different one — the invariant that keeps two students out of one desktop |
| `scripts/race-check.sh` | the stampede: `N` claims at once give distinct sessions and queue the rest, and a stopped session is never handed out |

For the UI, `scripts/shot.mjs URL OUT.png [WAIT_MS] [WIDTH]` renders a page in
headless Chromium, writes a screenshot and prints the page's text and console
errors — that is how the screenshots in `docs/` are made.

## The look

| What | Where it comes from |
|---|---|
| **Theme** | [Arc](https://github.com/jnsh/arc-theme) light (GPL-3.0), from Ubuntu's `arc-theme`: GTK 2, GTK 3 **and xfwm4**, so the title bars match the rest |
| **Icons** | Papirus (`papirus-icon-theme`) |
| **Wallpapers** | **four dark photographs from Wikimedia Commons** — Tokyo at night, a moonlit lake, fog at night, Elephant Island from space — vendored in `docker/wallpapers/` **exactly as published, no processing** (`CREDITS.md` has author and licence, which CC BY requires); one per session, `WALLPAPER=/usr/share/backgrounds/class/<name>.jpg`. Because they are dark and the theme is light, the desktop's icon labels are forced white with a shadow (`gtk.css`, `session-look.sh`) |
| **Desktop launchers** | LibreOffice Writer/Calc/Impress, Python IDE (Thonny), GIMP, Inkscape, Scratch (TurboWarp) and the shared pool — `docker/desktop/`, copied to `~/Desktop` at every start |

All of it is written by `docker/session-look.sh` **before** the X session
starts, so it is deterministic and needs no running D-Bus: `xsettings.xml`
(GTK + icon theme), `xfwm4.xml` (window manager), `gtk-3.0`/`gtk-4.0`
`settings.ini` (for apps that prefer the file to XSETTINGS), `gtk.css` (the
white icon labels), the wallpaper in `xfce4-desktop.xml` (every `last-image`
line, whatever the attribute order), and the launchers. It runs at every start, so an existing bind-mounted home picks a
new look up too.

Changing a session's wallpaper is one line in `docker-compose.yml`; the pictures
are already in the image (`city`, `lake`, `fog`, `island`). The labels' white
colour lives in `gtk-3.0/gtk.css`, written by the same script.

## Deployed: https://skola.home.kg

The classroom runs **here**, in Docker, on the teacher's machine — nothing of it
lives on the server. The server only points at it:

```
 student ──https──▶ skola.home.kg  (Caddy on computer.home.kg, TLS)
                        │
                        │  ssh reverse tunnel, opened from here
                        ▼
                127.0.0.1:5011 ──▶ portal  :8091  (this machine, node)
                127.0.0.1:5012 ──▶ Guacamole :8090 (docker compose here)
                                        └─▶ guacd ─▶ VNC ─▶ the sessions
```

**Here** (the frontend is a container like the rest; only the tunnel is a systemd
*user* unit — `Linger=yes` + `enabled`, so it comes back at boot without a login
and stays up by itself):

| unit | what |
|---|---|
| `skola-tunnel.service` | `autossh -M 0 -N -R 127.0.0.1:5011:127.0.0.1:8091 -R 127.0.0.1:5012:127.0.0.1:8090 ubuntu@computer.home.kg`, key `~/.ssh/skola_tunnel` (installed on the server with `no-pty,no-agent-forwarding,no-X11-forwarding` and `permitlisten`). **Enabled, lingering, and meant to stay up**: keepalives every 15 s (3 misses ≈ 45 s to notice a dead link), `ExitOnForwardFailure=yes`, `Restart=always`, `RestartSec=5`, `StartLimitIntervalSec=0` — it is safe to leave running when nothing is using it, and the domain answers `502` only while its forwards are gone |
| `portal` (a **compose service**, `class-portal`) | build from `docker/portal.Dockerfile`: `node portal.mjs` with `PORT=8091`, `HOST=0.0.0.0` (a published port never reaches a container's loopback) and **`GUAC_URL=https://skola.home.kg/guacamole`** — the public base, or the browser would look for Guacamole on the student's own machine. It reads `./sessions.json` and writes `./state/{pool.json,events.jsonl}`; the docker socket is mounted so it can ask whether a session's container runs and whether its VNC port has a connection |

**There** (130.162.39.105, Ubuntu, Caddy in a container on host networking):

- DNS is FreeDNS (`ns1-4.afraid.org`); `skola.home.kg` is an `A` record to that
  IP — no API, no token, it was already there.
- Caddy terminates TLS (Let's Encrypt, automatic) and routes
  `skola.home.kg/guacamole*` → `localhost:5012`, everything else → `localhost:5011`.
  Its Caddyfile is `/etc/caddy/Caddyfile` *inside the container*
  (`docker exec eloquent_fermi cat /etc/caddy/Caddyfile`); reload with
  `docker exec eloquent_fermi caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile`.
  The host copy at `/home/ubuntu/caddy_config/Caddyfile` is the reference —
  the container does not bind-mount it, so a container that is *removed* (not
  restarted) comes back with whichever Caddyfile the image was built with.
- ufw allows 80/443 only; 5011/5012 are not allowed from outside, so Caddy is the
  only door to the tunnel.

Verified end to end: `https://skola.home.kg/` serves the portal, `/claim`
redirects to `/enter`, `/enter` mints
`https://skola.home.kg/guacamole/?token=…#/client/…`, and a browser there gets a
session's desktop (the Guacamole WebSocket goes back through the same tunnel).

**Security**: the URL is public and the portal has no login of its own — anyone
with the link can take a free session. That is fine for a class link that is
handed out and rotated; if it should not be, put basic auth or Cloudflare Access
in front of it on the server (`Caddyfile`: `basicauth`), or stop the tunnel
between lessons (`systemctl --user stop skola-tunnel` — it is meant to run
otherwise; `systemctl --user start skola-tunnel` brings it back, no root).

## What a session can reach

Sessions sit on an **internal** docker network (`vncnet`): no route out, no public
DNS. The only way to the internet is **squid**, which is the one container on
both networks and applies a domain allowlist:

```
vncnet (internal)  ← sessions s1…s22, guacd, portal, squid
guacnet (egress)   ← guacd, portal, guacamole, admin, squid
```

- Sessions get `HTTP(S)_PROXY=http://squid:3128` (upper and lower case) and nothing else.
  Anything that ignores the proxy simply fails; nothing can bypass it, because
  there is no other route.
- **The allowlist is `docker/squid.conf`**: `acl allowed_domains dstdomain .example.com example.org`.
  Add a domain there and `docker compose restart squid`. HTTPS needs no TLS
  interception — squid sees the hostname in `CONNECT`.
- Every request is logged: `docker exec class-squid tail -f /var/log/squid/access.log`
  (`make squid-log`), allowed or refused.
- **The admin session is not affected**: it is on `guacnet` only, has no proxy
  variables, and goes out directly.

Checked from inside a session and from the admin, live:

| | result |
|---|---|
| `urllib.urlopen("https://example.com")` from `class-s1` | **200** (allowlisted, via squid) |
| `urllib.urlopen("https://neverssl.com")` from `class-s1` | **403 Forbidden** (squid) |
| the same with the proxy variables removed | `URLError: Temporary failure in name resolution` |
| `urllib.urlopen("https://example.com")` from `class-admin` | **200**, direct, no proxy in its env |

## JupyterLite: notebooks, offline, in the browser

The image carries a **static JupyterLite** site with a full **Pyodide**
(WebAssembly Python) distribution and the light browser to run it:

- `/opt/jupyterlite` (site + Pyodide + every Pyodide package) — the kernel's
  default CDN URL is rewritten to the local copy, so nothing is fetched.
- The **Notebooks** launcher serves it on `127.0.0.1:8888` (`python3 -m http.server`)
  and opens epiphany on it. No server process, no kernel, no network. It also
  drops epiphany's HTTP and service-worker caches first (`~/.cache/epiphany/…`,
  the service-worker dir), because the browser profile lives in the home and
  survives an image update: a cached old piplite index otherwise leaves a
  notebook sitting at *“No Kernel”* — the notebooks themselves (site storage)
  are untouched.
- `import numpy` works the first time because the packages are already there:
  verified with all external DNS blackholed — `numpy 2.4.6`, `pandas 3.0.2`,
  `scipy 1.18.0`, `matplotlib 3.10.8`, Python 3.14.2.
- **Two things had to be fixed for the kernel to work offline**, both by the
  build (see `docker/Dockerfile`): the kernel builds its Pyodide URL in a
  template literal (`v${version}`), so rewriting only the literal URL left it
  fetching the CDN — and `pyodide-kernel` *requires* `comm`, which the wheel
  index shipped with it lacks, so piplite fell back to `pypi.org/simple/comm/`
  and the kernel spun forever with no route out. The build now downloads the
  `comm` wheel (pure Python; its dep `traitlets` is in Pyodide) into the local
  index. Verified by driving the real notebook UI: type
  `import numpy as np; print('SUM', int(np.arange(10).sum()))`, Shift+Enter,
  output `SUM 45`, kernel status `Python (Pyodide) | Idle`.
- It cannot do `turtle` (no tkinter in WASM) or `pip install` — for that the
  session also has **native** Python 3 with numpy, pandas, matplotlib and scipy
  (`python3 -c "import turtle, numpy"`) and **Thonny**.
- The browser is **epiphany** (WebKitGTK, ~120 MB): the ~20 MB browsers
  (netsurf, dillo) have no WebAssembly at all and cannot run JupyterLite. Like
  TurboWarp, it needs its sandbox disabled inside the container
  (`WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1`, wrapped in `/usr/local/bin/browser`).

## The admin session

The portal's footer has an **admin** link (`/admin`). It is a desktop of the
teacher's own — **not** one of the students' sessions, never in the pool — and it
is the one the image gives a **browser** (the twenty-five student sessions have none
on purpose):

- `docker compose` builds it from the same `docker/Dockerfile` with
  `BROWSER=1`: `epiphany-browser`, wrapped in `/usr/local/bin/browser` with
  `WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1` — WebKitGTK's bubblewrap sandbox
  cannot `pivot_root` inside a container, and the container is the boundary here.
- It has its own home (`./homes/admin`), shares the pool, and gets
  `WALLPAPER=island.jpg` so it is recognisable at a glance.
- `/admin` asks for a password. `make admin-password` sets it (typed twice-safe:
  `stty -echo`), and stores only a **scrypt hash** in `.env` as
  `scrypt:<saltHex>:<hashHex>` — colons, not dollars, because docker compose
  expands `$NAME` inside `.env` values and would eat a `$`-separated hash.
  Then `docker compose up -d --force-recreate portal`.
- Five wrong passwords per address per ten minutes, then `429`. Every attempt is
  in the click log (`admin-enter` / `admin-fail`), and the minted login is the
  same 120-second sealed payload the students get.
- With `ADMIN_PASSWORD` empty the page answers `503` and mints nothing; if the
  container is not running it says so (`docker compose up -d admin`).

The **Browsers** tile is the admin desktop's own: `session-look.sh` puts it only
where `ADMIN_SESSION=1` (the admin service sets it) and takes it back out of the
student sessions' desktops — those still have the browser itself for JupyterLite,
but no shortcut to it. Any other launcher whose `Exec` is not installed in the
image is skipped too, so no broken icons appear.

## Twenty-two sessions, and what they cost

`docker-compose.yml` defines s1…s22, all from the one image (5.9 GB on disk,
shared), each with its own home and its `mem_limit: 1g` so a runaway session is
killed inside its container instead of taking the machine down. Measured on this
host: **~135–200 MB per idle session, ~3.0 GB for all twenty-two**, plus guacamole
(240 MB) and guacd (16 MB).

A classroom does not need twenty-two desktops running for a lesson that uses eight.
Both directions are one command:

```sh
docker compose stop s15 s16 s17 s18 s19 s20   # free ~1 GB, the portal shows them unavailable
docker compose start s15                      # back when someone needs one
docker compose up -d --scale s=0              # (not used: the sessions are named services)
```

The pool skips what is not running (it asks `docker inspect` before handing a
session out), so a stopped session never appears on a card the button would pick.
If the machine is tight, keep the count honest in the compose file rather than
lowering `mem_limit`: VNC + Xfce needs the room.

## A session is never root

Three independent guarantees, because privilege creep in a container image is
easy:

1. `docker/Dockerfile` installs as root and then `USER 1001` — the desktop user
   of the base image. `pid 1`, `Xvnc`, `xfce4-session` and every app a student
   starts run as `headless` (uid 1001).
2. `docker-compose.yml` pins `user: "1001:1001"` on every session, so a future
   image cannot silently bring root back.
3. `docker/entrypoint-pool.sh` refuses to run at all as uid 0:
   `refusing to run the desktop as root`.

`CAP_SYS_ADMIN` is still there for mounting the NFS pool; a capability does not
need uid 0.

Check it from the host at any time:

```sh
docker exec -u 0 class-s1 ps -o user=,cmd= -C Xvnc,xfce4-session
# headless  /usr/bin/Xvnc :1 -depth 24 …
# headless  xfce4-session
```

## The shared pool

Every session sees the same directory at `/mnt/pool`, and `~/pool` is a link to
it (made by the entrypoint), so it shows in the file manager and in `ls ~`:

- **Bind mount** (`./pool` on the host): works everywhere, no kernel module, and
  the teacher reads/writes the same files. This is what a single-host setup
  should use.
- **NFS** (`POOL_NFS=nfs:/pool`): for sessions spread over several hosts. Ship
  it with the compose but keep it off by default, because the *server* needs the
  host's `nfsd` module:

  ```sh
  sudo modprobe nfsd                     # once; NixOS: boot.kernelModules = [ "nfsd" ];
  docker compose --profile nfs up -d     # the erichough/nfs-server export of ./pool
  # then in .env:  POOL_NFS=nfs:/pool   and  make up
  ```

  With `POOL_NFS` set, the entrypoint mounts it over the bind mount (20 tries,
  then falls back) so a storage problem never blocks a lesson.

Because the pool is *shared*, one student can read — and delete — another's
files. That is the point of a pool (handouts in, hand-ins out) and it is also
its risk: the directory is 0777, so treat it as a public classroom shelf. If you
need private per-student space, that is a different feature: a directory per
student (`~/pool/<student>`, best-effort identity from the portal's cookie) or
one export per student.

Note where each thing lives:

| | Path | Follows |
|---|---|---|
| home | `./homes/<id>` → `/home/headless` | the **machine**: in a pool, a student gets a different one next click |
| pool | `./pool` → `/mnt/pool`, `~/pool` | the **class**: every session, and the host, sees the same files |

So course material and hand-ins belong in the pool; a student's own scratch work
belongs in the home only if they will get the same session again (or if you add
network homes — Roadmap).

## Landmines this repo already stepped on

- **Connection names must be ASCII.** Guacamole's client `btoa()`s the
  connection name; a `č` in `"Učenik 01"` throws `InvalidCharacterError` and
  the page stays blank. Use `"Session 1"` in the payload, keep the human name in
  the portal's UI.
- **The Docker image's context path is `/guacamole/`** — the API is
  `/guacamole/api/tokens`, and links go to `/guacamole/#/?data=…`.
- **Bind-mounted homes must be seeded first.** The desktop image's entrypoint
  runs `mkdir $HOME/.config/tigervnc` without `-p`, so an empty bind mount makes
  it exit 0 in a restart loop. `make up` seeds them (`seed-homes.sh`), and the
  image runs as **uid 1001**, hence the `chown`.
- **`VNC_PW=headless`** is the desktop image's default; `VNC_PASSWORD` in `.env`
  overrides what the portal sends.
- **Starting as the desktop user needs `/dockerstartup` writable by it.** The
  base image's startup writes `vnc.log` there and normally starts as root just
  long enough to drop privileges; our image starts as 1001 from the first
  instruction, so the Dockerfile `chown -R 1001:1001 /dockerstartup`. Without it
  the container exits 0 in a restart loop with
  `vnc_startup.rc: /dockerstartup/vnc.log: Permission denied`.
- **`#/?data=…` opens Guacamole's connection list, not the session.** The
  payload authenticates, and once the browser already holds a session (a second
  click, a reload) the client ignores it and shows the home screen — which reads
  as "the button did not let me in". The portal therefore *brokers*:

  ```
  POST /guacamole/api/tokens  { data }   → authToken        (server-side)
  /guacamole/?token=<authToken>#/client/<base64(connection name)>
  ```

  The path segment is **not** base64 of the name. Guacamole's router wants
  `base64url(<connection id> \x00 <type> \x00 <data source>)` — type `c` for a
  connection, data source `json` here — i.e. `"Session 1"` becomes
  `U2Vzc2lvbiAxAGMAanNvbg`. Base64 of the name alone leaves the client with no
  data source and the tunnel fails with *"an internal error has occurred within
  the Guacamole server"* (the log shows `GUAC_DATA_SOURCE=undefined&GUAC_ID=`).
  And `?token=` must be a real query parameter, not part of the fragment
  (`#/client/x?token=` gets 403).

## Configuration

- `sessions.json` — one entry per session: `id` (card/link name), `container`
  (what the portal asks about), `vnc` (`host:port` guacd connects to).
  Add `s4…` and the matching compose service to scale.
- `.env` — `JSON_SECRET_KEY` (required), `VNC_PASSWORD`, `PORT`, `GRACE_MS`.

## Switching the sessions to RDP / your host's xrdp

The pool does not care what the protocol is; the payload does. In
`portal.mjs`:

```js
protocol: "rdp",
parameters: { hostname: "host.docker.internal", port: "3389",
              username: "u07", password: "…", "ignore-cert": "true", security: "any",
              "recording-path": "/recordings",
              "recording-name": "u07-${GUAC_DATE}-${GUAC_TIME}" },
```

Then add `extra_hosts: ["host.docker.internal:host-gateway"]` to the guacd
service, create the Linux users (`u01…uNN`, one home each, quota), and swap the
occupancy probe from "TCP to the VNC port" to `loginctl list-sessions` — real
X sessions, real `/home`, ready for `recording-path` and for sharing
(`join` + `read-only` in the payload lets the teacher watch a session).

## Roadmap

- **Teacher view** (`/admin`): who is in which session, for how long, the queue,
  and a "free this session" button. The event log already has the data.
- **Spawn on demand** so homes follow the *student*, not the machine: the pool
  means "any free desktop", so per-student state needs a network home or a
  container started per claim (`docker run -v homes/<student> …`).
- **Recording + shadowing** for grading and remote help (above).
- **TLS and auth in front**: Caddy with WebSocket passthrough, the portal behind
  a class password or per-student links, `cache-control: no-store` on `/claim`.
- **Queue estimate**: average session length from `events.jsonl` (enter →
  freed) gives "≈3 min", which is what a waiting student actually wants to know.

## License

MIT.
