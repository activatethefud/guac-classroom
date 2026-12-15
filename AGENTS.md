# AGENTS.md

For whoever changes this repo next — a person or an agent. `README.md` explains
the product; this file is the map, the invariants, and the failure modes that
already bit us once.

## What it is

Three moving parts that must agree:

1. **`portal.mjs`** — one Node process, no dependencies: one button, a FIFO
   queue, a JSONL click log, and a Guacamole login minted per click
   (`guacamole-auth-json`: HMAC-SHA256 + AES-128-CBC with a zero IV).
2. **Guacamole** (`guacd` + webapp) — JSON auth only: no database, no login
   form. It receives a signed payload, returns an `authToken`, and the portal
   redirects to the session's client page.
3. **N Xfce desktops in containers** — VNC on 5901 to `guacd`, one home each
   (`./homes/<id>`), one shared pool (`./pool`), one wallpaper each.

## Map

| Path | What it is |
|---|---|
| `portal.mjs` | the whole portal: allocation, queue, pages, minting, logging, `/status`, `/log` |
| `docker/portal.Dockerfile` | the portal's image (`node:22-alpine` + `docker-cli`); the build context is the repo root, and `.dockerignore` keeps homes/, pool/ and docs/ out of it |
| `state/` | what the portal writes: `pool.json` (claims + queue) and `events.jsonl` (the click log); gitignored |
| `docker-compose.yml` | `x-desktop` anchor + sessions `s1…s22`, `guacd`, `guacamole`, `portal`, `admin`, `squid`, the optional `nfs` profile; networks `vncnet` (internal) and `guacnet` |
| `docker/squid.conf` | the only egress for sessions: `acl allowed_domains dstdomain …`, access log in the container |
| `docker/Dockerfile` | the session image: accetto Xfce/VNC + LibreOffice, GIMP, Inkscape, Thonny/tkinter, TurboWarp (Scratch, offline), DabbleCAD (3D design, Electron), epiphany (browser, for JupyterLite), numpy/pandas/matplotlib/scipy, JupyterLite+Pyodide from a builder stage, Arc (light) + Papirus, `nfs-common`; Thonny's SupportUkraine button is removed by a Dockerfile RUN (asserted); ends `USER 1001` |
| `docker/entrypoint-pool.sh` | refuses uid 0, mounts the pool (NFS or the bind mount), links `~/pool`, then hands over to accetto's startup |
| `docker/session-look.sh` | theme, wallpaper and desktop launchers, written before X starts |
| `docker/desktop/*.desktop` | the launchers (LibreOffice ×3, Python IDE, GIMP, Inkscape, Scratch, Shared folder, Browsers); `session-look.sh` skips any whose `Exec` is not installed in that image, and copies `browser.desktop` only when `ADMIN_SESSION=1` (the admin service), removing it from student desktops otherwise |
| `docker/wallpapers/` | four dark photographs (Commons; `CREDITS.md` carries author + licence), **unprocessed by request**; the icon labels are white with a shadow (`gtk.css`) so they read on a dark picture under a light theme |
| `seed-homes.sh` | copies the image's `/home/headless` into `./homes/<id>` when that home has no `.config` yet |
| `sessions.json` | the sessions the portal hands out: `id`, `container`, `vnc` (`host:port`) |
| `Makefile` | `key`, `up` (build+seed+compose), `seed`, `nfs`, `portal`, `status`, `log`, `down` |
| `scripts/smoke.sh` | the checks that need no browser |
| `scripts/occupancy-check.sh` | a real connection must show the session busy, and a second claim must get another one |
| `scripts/admin-password.sh` | writes the admin session's scrypt hash to `.env` |
| `scripts/race-check.sh` | the stampede: N simultaneous claims, distinct sessions, stopped sessions skipped |
| `scripts/shot.mjs` | headless-Chromium screenshot + console errors, for UI changes |
| `docs/*.png` | the README's screenshots: `portal`, `queue`, `session`, `pool`, `scratch` |
| runtime, gitignored | `.env` (the secret), `pool.json` (claims + queue), `events.jsonl`, `homes/`, `pool/` |

## Invariants

Each one is here because breaking it fails in a way that is hard to see.

1. **`pick()` must stay synchronous.** No `await` between looking for a free
   session and claiming it — Node's handler loop is single-threaded, and that is
   the whole mutual-exclusion story. A second portal process would need a real
   lock (SQLite `BEGIN IMMEDIATE`, Redis `SETNX`).
2. **Occupancy comes from the guest, not the click.** A session is in use while
   `guacd` has an established TCP connection to its VNC port — read from
   `/proc/net/tcp{,6}` inside the container (`$4 == "01"`, the port in hex), *not*
   with `ss`: the image has no `iproute2`, and the probe then answered "nothing"
   for every session, every claim was dropped 45 s after it was made, and two
   students ended up in one desktop. A container that cannot be asked (`null`)
   counts as busy. A click only reserves the session for `GRACE_MS` (45 s), the
   time the tunnel needs to appear; do not replace this with a lease, because a
   closed tab must free the session by itself. `scripts/occupancy-check.sh`
   tests exactly this.
3. **`pick()` may only use the cached fleet.** It is synchronous by design, so
   the readiness answer (`docker ps` + a TCP connect per session, every 2.5 s in
   `refreshFleet()`) lives in a Map that `pick()` reads; never `await` there.
   "Ready" means Xvnc is *listening* — a container is `running` seconds before
   that, and handing such a session out is the 8:00 failure mode.
4. **FIFO.** A claim is granted only to the head of the queue. The waiting page
   reloads `/claim` every 3 s; entry is automatic. Newcomers may not jump.
5. **Connection names are ASCII.** Guacamole's client `btoa()`s the name; a
   `č` throws `InvalidCharacterError` and the page stays blank. Hence
   `Session N`, and human names stay in the portal only.
6. **The client path is `base64url(<id> \x00 c \x00 <dataSource>)`** — e.g.
   `Session 1` → `U2Vzc2lvbiAxAGMAanNvbg`. Base64 of the name alone leaves the
   client without a data source (`GUAC_DATA_SOURCE=undefined`) and the tunnel
   dies with *"an internal error has occurred within the Guacamole server"*.
7. **`?token=` is a real query parameter**, before the `#`: `/?token=…#/client/…`.
   Inside the fragment Guacamole answers `403`.
8. **A session is never root.** `Dockerfile` ends `USER 1001`, compose pins
   `user: "1001:1001"`, and the entrypoint exits on uid 0. `CAP_SYS_ADMIN` is
   for the NFS mount only, and does not need root.
9. **`/dockerstartup` belongs to uid 1001.** accetto's startup writes its logs
   there and normally starts as root just long enough to drop privileges; an
   image that starts as 1001 must own that directory (`chown -R 1001:1001`), or
   the container exits 0 in a restart loop with `vnc.log: Permission denied`.
10. **Homes are bind mounts and must be seeded.** The image's entrypoint runs
   `mkdir $HOME/.config/tigervnc` without `-p`, so an empty home exits 0 in a
   loop. `make seed` fills only homes with no `.config`; to re-seed one, delete
   `homes/<id>` first.
11. **The look is applied at every start, and only by `session-look.sh`.** It
    rewrites *every* `last-image` line (attribute order varies — a single
    sed on a fixed pattern once left a stale wallpaper winning), writes
    `xsettings.xml`, `xfwm4.xml` and `gtk-3.0`/`gtk-4.0` `settings.ini`, and
    copies the launchers into `~/Desktop`. Consequence: **after changing the
    image's theme, wallpapers or launchers, restart the sessions** — nothing is
    re-applied to a running desktop.
12. **The interface is English** (the project's classroom is not, but the UI
    is), and the portal's strings live in the `page(...)` calls in
    `portal.mjs` — no template files.
13. **Nothing secret in git.** `JSON_SECRET_KEY` lives in `.env` (mode 600,
    gitignored) and in the Guacamole container's environment; it never goes into
    a log line (`enter` logs the claim, never the authToken or the payload).
14. **No dependencies in the portal.** `node:http`, `node:crypto`,
    `node:child_process`, `node:fs` and `fetch`; Node 20+. Keep it that way —
    the whole point is `git clone && make portal`.

The session image is **3.7 GB** (TurboWarp alone is ~470 MB extracted); Docker's
own root filled up during one build here, so if `docker compose build` fails with
`no space left on device`, `docker builder prune -af` first.

## Run it

```sh
cp .env.example .env && make key    # 32 hex digits; the same key in compose + portal
make up                             # build the image, seed homes, start everything
make portal                         # http://127.0.0.1:8091/
make status; make log; make down
```

`make nfs` instead of the bind mount needs the host's `nfsd` (`sudo modprobe
nfsd`, NixOS: `boot.kernelModules = [ "nfsd" ]`) and `POOL_NFS=nfs:/pool` in
`.env`; the desktop mounts it over `/mnt/pool`, with the bind mount as fallback.

## Verify a change

```sh
scripts/smoke.sh                                   # portal, /status, claim→enter→link, log
scripts/occupancy-check.sh                         # a live connection marks the session busy
N=60 scripts/race-check.sh                         # the 8:00 stampede, and a stopped session
node scripts/shot.mjs "http://127.0.0.1:8091/" /tmp/portal.png 4000
node scripts/shot.mjs "$(curl -s -o /dev/null -w '%{redirect_url}' -b token=dk \
  'http://127.0.0.1:8091/enter?t=dk')" /tmp/session.png 12000   # after a claim
```

Inside a session (what the student sees, without the browser):

```sh
docker exec -u 0 class-s1 ps -o user=,cmd= -C Xvnc,xfce4-session   # must say headless
docker exec -u 1001 class-s1 sh -c 'ls ~/Desktop; grep -o "class/[a-z]*-\?[0-9]*\.jpg" ~/.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-desktop.xml'
docker exec -u 1001 class-s1 sh -c 'dbus-run-session -- xfconf-query -c xfsettings -p /Net/ThemeName 2>/dev/null; \
  dbus-run-session -- xfconf-query -c xfwm4 -p /general/theme 2>/dev/null'
```

The minting itself, without a browser:

```sh
curl -s -X POST --data-urlencode "data=$DATA" \
  http://127.0.0.1:8090/guacamole/api/tokens      # → {"username":…,"authToken":…}
```

`guacd`'s log (`docker logs class-guacd…`) is where a failed VNC handshake shows
up; `docker logs` of a session shows the startup's own errors.

## Failure modes we have already hit

| Symptom | Cause | Fix |
|---|---|---|
| Guacamole: *"an internal error … connection has been terminated"* | client identifier built from the name only | invariant 5 |
| Guacamole page blank, `InvalidCharacterError` in the console | non-ASCII connection name | invariant 4 |
| `403` on `/api/tokens` | payload expired (ms!) or the two sides' keys differ | same `JSON_SECRET_KEY`, `expires: Date.now() + 120_000` |
| Session restarts with `/dockerstartup/vnc.log: Permission denied` | that directory is root-owned | invariant 8 |
| Session restarts with `mkdir: cannot create directory '/home/headless/.config/tigervnc'` | unseeded bind-mounted home | invariant 9 |
| A session looks busy with nobody in it | detector/grace mismatch — check the poller's `docker exec … /proc/net/tcp` line | invariant 2 |
| A session is **not** busy with somebody in it (two students in one desktop) | the probe returned 0 — `ss` is missing from the image, so a detector that shells out fails silently | invariant 2, then `scripts/occupancy-check.sh` |
| Theme/launchers/wallpaper did not change | the container was not restarted after the image change | invariant 10 |
| Panels keep an old colour after a theme change | an older look left `gtk-3.0/settings.ini` behind | `session-look.sh` writes it every start |
| JupyterLite after an image update: notebook says *"No Kernel"* | the home keeps epiphany's profile, so its HTTP/service-worker cache still serves the old `all.json` (without the wheels the kernel needs) | the launcher clears `~/.cache/epiphany/WebKitCache`, `CacheStorage` and `serviceworkers` before opening; site storage (the notebooks) is kept |
| JupyterLite: kernel spins forever, no output | the kernel's Pyodide URL is built in a template literal (`v${version}`), so a rewrite of the literal URL alone left it on the CDN — and `pyodide-kernel` needs `comm`, missing from the shipped wheel index, so piplite fell back to `pypi.org/simple/comm/` | the build rewrites both URL forms and adds the `comm` wheel to the static piplite index |
| TurboWarp: *"System is not supported — requires WebGL"* | Xvnc has no GLX and Electron's GPU init fails | the wrapper passes `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`; keep them on one line, a wrapped `exec` silently drops them |
| `class-nfs` restarts instantly | host has no `nfsd` module | `sudo modprobe nfsd`, then `make nfs` |
| Student bounced back to the portal after clicking | the tunnel took longer than `GRACE_MS` | raise `GRACE_MS` |

## Adding a session

1. `docker-compose.yml`: copy the `s22` block, give it `container_name:
   class-s23`, its own `WALLPAPER`, and the two volumes (`./homes/s23`,
   `./pool`).
2. `sessions.json` (and `sessions.example.json`): `{ "id": "s23", "container":
   "class-s23", "vnc": "s23:5901" }`.
3. `make seed && make up` — `SESSIONS` in the Makefile lists what to seed, keep
   it in step.
4. Restart the portal (`docker compose up -d --force-recreate portal`): it
   reads `sessions.json` once, at startup.
5. Watch the memory: twenty-two idle sessions are ~3.0 GB; `mem_limit: 1g` is a
   limit, not a reservation, and the pool ignores containers that are stopped, so
   `docker compose stop sN` is the cheap way to shrink a class.

## Where it runs

Everything is **here**, in Docker, including the frontend: `docker compose up -d`
brings up guacd, guacamole, the `portal` (class-portal) and the sessions. Only
the tunnel is a systemd *user* unit on this machine (`Linger=yes`, enabled, and
intended to always be up — autossh + `Restart=always` + no start limit):
`skola-tunnel` (autossh, `-R 5011:8091 -R 5012:8090` to
`ubuntu@computer.home.kg`). The portal listens on `0.0.0.0:8091` **inside** its
container — a published port never reaches a container's loopback — and compose
publishes it on `127.0.0.1:8091` only. It needs `/var/run/docker.sock` for its
two questions (is the session's container running? does its VNC port have an
established connection?) and nothing else of the host. The server
(130.162.39.105) runs Caddy in a container on host networking; its Caddyfile
lives *inside* that container, so reload it there and keep
`/home/ubuntu/caddy_config/Caddyfile` as the reference. The portal is public and
has no auth — see the README's deployment section before changing that.

## The network: sessions cannot reach out except through squid

`vncnet` is `internal: true` and holds the sessions, `guacd`, `portal` and
`squid`; `guacnet` is the normal network and holds `guacd`, `portal`, `guacamole`,
`admin` and `squid`. `guacd` is on both because it must reach the sessions' VNC
and the admin's; `portal` is on both because its broker call goes to
`https://skola.home.kg` (egress) while its TCP readiness probe reaches
`sN:5901` (vncnet). Sessions get `HTTP(S)_PROXY=http://squid:3128` and the
proxy's allowlist is `docker/squid.conf` — editing it is the only supported way
to open a domain. The admin has no proxy variables and is on `guacnet` only: it
keeps the open internet. A session on `guacnet` would bypass everything, so
never give one both networks.

## The admin session is not in the pool

`ADMIN_CONTAINER`/`ADMIN_VNC`/`ADMIN_PASSWORD` describe one container
(`class-admin`, the image built with `BROWSER=1`) that `pick()` never sees: it is
reached only from `/admin`, which verifies a password against
`scrypt:<salt>:<hash>` (`scryptSync` + `timingSafeEqual`, five tries per address
per ten minutes) before minting. Two traps are recorded in the README because
both were hit: the hash must not contain `$` (compose expands `.env` values),
and the minted client identifier has to carry the *connection's* name — `broker()`
takes it as an argument for exactly this reason.

## Deliberately not done

Teacher admin view (who is in what, kick, free), spawn-on-demand so homes follow
the student, session recording and read-only shadowing via Guacamole's `join`,
TLS/auth in front of the portal, and a queue ETA from `events.jsonl`. The README
lists them as the roadmap; do not half-build one of them without changing both
files.

## Conventions

Tabs in shell and JS, a header comment on every file saying what it is and why,
commits in the form `<area>: <what changed>` (the README's own history is the
example), and English in code, comments, UI and docs.
