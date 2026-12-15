# The session desktop: accetto's Xfce/VNC image plus what a class actually
# needs — LibreOffice (Writer, Calc, Impress) with its GTK 3 UI, GIMP, and
# Thonny with tkinter so `import turtle` draws into the session (turtle needs
# Tk and a display) — and nfs-common, so the shared pool can be mounted.
#
# The base runs as uid 1001 ("headless") with tini as its entrypoint, on port
# 5901 (VNC) for guacd; nothing here changes that. The entrypoint wrapper only
# tries the NFS pool first and then hands over to accetto's startup unchanged.
# --- JupyterLite, built into a static site ------------------------------------
# JupyterLab's UI with Python running in the browser (Pyodide/WASM): no server,
# no kernel process, and nothing fetched at run time — the site and Pyodide's
# packages are baked here and served from 127.0.0.1 inside the session.
FROM python:3.12-slim AS jupyterlite
RUN pip install --no-cache-dir jupyterlite-core jupyterlite-pyodide-kernel jupyterlab
WORKDIR /build
RUN jupyter lite build --output-dir /site \
 && test -f /site/index.html
# Pyodide itself, from its own release, into the site: the built kernel points at
# a CDN by default and a classroom has no internet. The full distribution carries
# every package (numpy, pandas, scipy, matplotlib, sympy …), so `import numpy`
# works offline the first time, with no download.
RUN python - <<'PY'
import json, pathlib, re, shutil, tarfile, urllib.request
ver = "314.0.8"
url = f"https://github.com/pyodide/pyodide/releases/download/{ver}/pyodide-{ver}.tar.bz2"
dst = pathlib.Path("/site/pyodide")
tmp = pathlib.Path("/tmp/pyodide.tar.bz2")
print("fetching", url)
urllib.request.urlretrieve(url, tmp)
dst.mkdir(parents=True, exist_ok=True)
with tarfile.open(tmp) as t:
    for m in t.getmembers():
        parts = m.name.split("/", 1)
        if len(parts) == 2 and parts[1]:
            m.name = parts[1]
            t.extract(m, dst)
tmp.unlink()
# the kernel's default is the CDN; point it at the local copy instead
pat = re.compile(r"https://cdn\.jsdelivr\.net/pyodide/v[0-9.]+/full/")
n = 0
for f in pathlib.Path("/site").rglob("*"):
    if f.suffix in (".js", ".json", ".mjs") and f.is_file():
        t = f.read_text(errors="ignore")
        t2 = pat.sub("/pyodide/", t)
        if t2 != t:
            f.write_text(t2); n += 1
print("rewrote", n, "files; pyodide files:", len(list(dst.iterdir())))
assert (dst / "pyodide.mjs").exists() or (dst / "pyodide.js").exists()
assert (dst / "pyodide-lock.json").exists()
PY

# --- the session image --------------------------------------------------------
FROM accetto/ubuntu-vnc-xfce-g3:latest

USER root
ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libreoffice-writer libreoffice-calc libreoffice-impress libreoffice-gtk3 \
      libreoffice-l10n-sr hunspell-sr \
      gimp \
      inkscape \
      # Electron's runtime (TurboWarp dlopen()s these, so ldd does not show them)
      libasound2t64 libnss3 libgbm1 libcups2t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 \
      libxkbcommon0 libdrm2 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 \
      thonny python3-tk \
      # the light browser: JupyterLite runs in it, and it is the only app that
      # needs one (Epiphany is WebKitGTK, ~120 MB; the ~20 MB browsers cannot
      # run WebAssembly at all)
      epiphany-browser \
      # the notebooks' Python: native, works with turtle and files, unlike the
      # WASM Python in JupyterLite which keeps to itself
      python3-numpy python3-pandas python3-matplotlib python3-scipy \
      nfs-common \
      papirus-icon-theme \
      arc-theme \
      fonts-dejavu-core fonts-liberation \
 && rm -rf /var/lib/apt/lists/*

# The light theme: Arc (GPL-3.0), from Ubuntu's archive. It ships GTK 2, GTK 3
# and an xfwm4 theme — the title bars are half of what "the theme" means in Xfce
# — in /usr/share/themes/Arc, which is the name session-look.sh points at.

# TurboWarp: the Scratch editor and player, offline — the projects (.sb3) open
# and run without a network, which is the point. Its tarball is portable (every
# library it needs is in the base image: `ldd` resolves cleanly), so it needs no
# apt package; Electron inside a container does need --no-sandbox, which is what
# the wrapper is for, and its icon comes from the tarball's resources/.
ADD https://github.com/TurboWarp/desktop/releases/download/v1.17.1/TurboWarp-linux-x64-1.17.1.tar.gz /tmp/turbowarp.tar.gz
RUN mkdir -p /opt/turbowarp \
 && tar -xzf /tmp/turbowarp.tar.gz -C /opt/turbowarp --strip-components=1 \
 && rm -f /tmp/turbowarp.tar.gz \
 && mkdir -p /usr/local/share/icons/hicolor/256x256/apps \
 && cp /opt/turbowarp/resources/icon.png /usr/local/share/icons/hicolor/256x256/apps/turbowarp.png \
 && printf '%s\n' '#!/bin/sh' \
      '# TurboWarp (Scratch, offline). Electron in a container cannot use its' \
      '# setuid sandbox, hence --no-sandbox; /dev/shm is small under Docker.' \
      '# SwiftShader (bundled with the app) because Xvnc has no GLX: without' \
      '# it TurboWarp opens with "System is not supported — requires WebGL".' \
      'exec /opt/turbowarp/turbowarp-desktop --no-sandbox --disable-dev-shm-usage --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader "$@"' \
      > /usr/local/bin/turbowarp \
 && chmod 755 /usr/local/bin/turbowarp \
 && test -x /opt/turbowarp/turbowarp-desktop

# WebKitGTK sandboxes every page with bubblewrap, which cannot pivot_root inside
# a container ("bwrap: pivot_root: Operation not permitted") — the browser dies on
# start without this. The container is the boundary.
RUN printf '%s\n' '#!/bin/sh' \
      'export WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1' \
      'exec /usr/bin/epiphany "$@"' > /usr/local/bin/browser \
 && chmod 755 /usr/local/bin/browser

# JupyterLite (built above) and the launcher that serves it on loopback and
# opens it: `python3 -m http.server` on 127.0.0.1:8888, then the browser.
COPY --from=jupyterlite /site /opt/jupyterlite
RUN printf '%s\n' '#!/bin/sh' \
      '# Serve the baked JupyterLite site on loopback and open it in the browser.' \
      'cd /opt/jupyterlite || exit 1' \
      'python3 -m http.server 8888 --bind 127.0.0.1 >/tmp/jupyterlite.log 2>&1 &' \
      'srv=$!' \
      'trap "kill $srv 2>/dev/null" EXIT' \
      'sleep 1' \
      '/usr/local/bin/browser http://127.0.0.1:8888/' \
      > /usr/local/bin/jupyterlite \
 && chmod 755 /usr/local/bin/jupyterlite \
 && test -f /opt/jupyterlite/index.html

# Space wallpapers (NASA, public domain: wallpapers/CREDITS.md) and the
# classroom's desktop launchers.
COPY wallpapers/ /usr/share/backgrounds/class/
COPY desktop/ /usr/local/share/class/desktop/

COPY session-look.sh /usr/local/bin/session-look.sh
COPY entrypoint-pool.sh /usr/local/bin/entrypoint-pool.sh
RUN chmod 755 /usr/local/bin/entrypoint-pool.sh /usr/local/bin/session-look.sh

# accetto's startup writes its logs into /dockerstartup (root-owned in the base
# image, which is fine for it because it starts as root and drops). We never
# start as root, so hand that directory to the desktop user instead.
RUN chown -R 1001:1001 /dockerstartup

# Back to the base image's desktop user: everything the session runs (Xvnc,
# Xfce, LibreOffice, a shell in the file manager) is uid 1001 and never root.
# apt above is the only step that needs root, and it is over.
USER 1001

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/entrypoint-pool.sh"]
CMD ["/dockerstartup/startup.sh"]
