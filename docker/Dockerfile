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
      thonny python3-tk \
      nfs-common \
      papirus-icon-theme \
      xz-utils \
      fonts-dejavu-core fonts-liberation \
 && rm -rf /var/lib/apt/lists/*

# A theme from GitHub: Nordic (GPL-3.0), whose release carries GTK 3, GTK 4 and
# an xfwm4 theme — the window manager's title bars are half of "beautiful" in
# Xfce. It lives in /usr/share/themes/<name>, and the session's xfconf points
# at that name (session-look.sh).
ADD https://github.com/EliverLara/Nordic/releases/download/v2.2.0/Nordic-bluish-accent.tar.xz /tmp/nordic.tar.xz
RUN mkdir -p /usr/share/themes \
 && tar -xJf /tmp/nordic.tar.xz -C /usr/share/themes \
 && rm -f /tmp/nordic.tar.xz \
 && test -d /usr/share/themes/Nordic-bluish-accent/xfwm4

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
