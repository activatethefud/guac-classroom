# The session desktop: accetto's Xfce/VNC image plus what a class actually
# needs — LibreOffice (Writer, Calc, Impress) with its GTK 3 UI, GIMP, and
# Thonny with tkinter so `import turtle` draws into the session (turtle needs
# Tk and a display) — and nfs-common, so the shared pool can be mounted.
#
# The base runs as uid 1001 ("headless") with tini as its entrypoint, on port
# 5901 (VNC) for guacd; nothing here changes that. The entrypoint wrapper only
# tries the NFS pool first and then hands over to accetto's startup unchanged.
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
      nfs-common \
      papirus-icon-theme \
      arc-theme \
      fonts-dejavu-core fonts-liberation \
 && rm -rf /var/lib/apt/lists/*

# The light theme: Arc (GPL-3.0), from Ubuntu's archive. It ships GTK 2, GTK 3
# and an xfwm4 theme — the title bars are half of what "the theme" means in Xfce
# — in /usr/share/themes/Arc, which is the name session-look.sh points at.

# A browser, for the admin session only: docker-compose.yml builds the `admin`
# service with BROWSER=1, and the twenty student sessions stay without one (a
# browser inside a classroom desktop is a distraction, not a feature).
ARG BROWSER=0
RUN if [ "$BROWSER" = "1" ]; then \
      apt-get update \
      && apt-get install -y --no-install-recommends epiphany-browser \
      && rm -rf /var/lib/apt/lists/* \
      && printf '%s\n' '#!/bin/sh' \
        '# WebKitGTK sandboxes every page with bubblewrap, which cannot pivot_root' \
        '# inside a container ("bwrap: pivot_root: Operation not permitted"), so the' \
        '# browser dies on start. The container itself is the boundary here.' \
        'export WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1' \
        'exec /usr/bin/epiphany "$@"' > /usr/local/bin/browser \
      && chmod 755 /usr/local/bin/browser; \
    fi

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
