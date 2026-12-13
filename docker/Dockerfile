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
      fonts-dejavu-core fonts-liberation \
 && rm -rf /var/lib/apt/lists/*

COPY entrypoint-pool.sh /usr/local/bin/entrypoint-pool.sh
RUN chmod 755 /usr/local/bin/entrypoint-pool.sh

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/entrypoint-pool.sh"]
CMD ["/dockerstartup/startup.sh"]
