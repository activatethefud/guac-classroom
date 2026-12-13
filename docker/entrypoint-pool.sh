#!/bin/sh
# Mount the classroom's shared pool, then run the desktop's own entrypoint.
#
# The pool is a directory every session sees — a file written in one session is
# there in the next one, whichever machine the pool hands out — and the host
# sees it at ./pool. Two ways to provide it, tried in this order:
#
#   POOL_NFS=nfs:/pool   mount over NFS (a compose service, or another host):
#                        needs the nfsd module on the host and CAP_SYS_ADMIN
#                        in this container (docker-compose.yml).
#   otherwise            whichever directory is already mounted at $POOL_MOUNT
#                        (compose bind-mounts ./pool there), so a session comes
#                        up with a working pool even where nfsd is not loaded.
#
# A failed mount is not fatal: a lesson must not be blocked by a storage
# problem, and a local /mnt/pool is better than no desktop.
set -u

# A session is never root: the image's USER and docker-compose.yml's `user:` both
# say 1001, and this is the last line of defence.
if [ "$(id -u)" -eq 0 ]; then
	echo "pool: refusing to run the desktop as root (uid 0); use --user 1001:1001" >&2
	exit 1
fi

mnt=${POOL_MOUNT:-/mnt/pool}
mkdir -p "$mnt" 2>/dev/null || true

if [ -n "${POOL_NFS:-}" ]; then
	mounted() { grep -q " $mnt " /proc/mounts; }
	i=0
	while [ "$i" -lt 20 ] && ! mounted; do
		mount -t nfs4 -o "${POOL_OPTS:-vers=4.2,proto=tcp,soft,timeo=50,retrans=2}" "$POOL_NFS" "$mnt" 2>/dev/null ||
			mount -t nfs -o "${POOL_OPTS3:-vers=3,proto=tcp,soft,timeo=50,retrans=2}" "$POOL_NFS" "$mnt" 2>/dev/null ||
			{ i=$((i + 1)); sleep 1; }
	done
	if mounted; then
		echo "pool: $POOL_NFS on $mnt"
	else
		echo "pool: NFS ($POOL_NFS) did not answer; $mnt is the container's own" >&2
	fi
fi
ls -ld "$mnt" 2>/dev/null

# The pool is /mnt/pool on purpose (one path for every session and the host),
# and ~/pool is a link to it so it shows up in the file manager and `ls ~`.
ln -sfn "$mnt" "$HOME/pool" 2>/dev/null || true

# The look (theme, wallpaper, desktop launchers) goes on last, so ~/pool exists
# for the launcher that points at it.
/usr/local/bin/session-look.sh

exec "$@"
