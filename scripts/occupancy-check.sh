#!/bin/sh
# The one check that keeps two students out of one desktop: a real TCP
# connection to a session's VNC port must make the portal call that session
# busy, and a second claim must then get a different one.
#
#   scripts/occupancy-check.sh          (BASE=http://127.0.0.1:8091)
#
# It takes two sessions for a few seconds and runs one throwaway `busybox` on the
# compose network to hold the connection (the portal reads /proc/net/tcp inside
# the session, so nothing needs to be installed there).
set -eu
BASE=${BASE:-http://127.0.0.1:8091}
DIR=$(cd "$(dirname "$0")/.." && pwd)
# The sessions live on the internal network (vncnet), not on the one
# guacamole is on: the helper has to sit next to the session it talks to.
NET=${NET:-$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}' class-s1)}
die() { echo "FAIL: $*" >&2; exit 1; }
cleanup() {
	docker rm -f smoke-hold >/dev/null 2>&1 || true
	for t in holdA holdB; do curl -s -o /dev/null -b "token=$t" "$BASE/release?t=$t" 2>/dev/null || true; done
}
trap cleanup EXIT
[ -n "$NET" ] || die "cannot find the compose network (is guacamole running?)"
command -v docker >/dev/null || die "docker not on PATH"

claim() { curl -s -o /dev/null -b "token=$1" "$BASE/claim?t=$1"; }
claimed() { curl -s "$BASE/status" | python3 -c "
import json,sys
d=json.load(sys.stdin)
print(' '.join((s['id'] + ':' + ('live' if s['claim']['live'] else 'grace')) for s in d['sessions'] if s['claim']))"; }

ids() { claimed | tr ' ' '\n' | sed 's/:.*//' | grep . | sort; }
# newid BEFORE AFTER: the session that appeared between the two lists.
newid() {
	printf '%s\n' "$2" | while IFS= read -r id; do
		[ -n "$id" ] || continue
		printf '%s\n' "$1" | grep -qx "$id" || { echo "$id"; break; }
	done | head -1
}
before=$(ids)
claim holdA
afterA=$(ids)
first=$(newid "$before" "$afterA")
[ -n "$first" ] || die "the first claim got no session"

docker rm -f smoke-hold >/dev/null 2>&1 || true
docker run -d --name smoke-hold --network "$NET" busybox sh -c "sleep 25 | nc $first 5901" >/dev/null ||
	die "could not open a connection to $first"
sleep 6

case " $(claimed) " in
	*" $first:live "*) ;;
	*) die "the portal does not see $first as busy: $(claimed)" ;;
esac

claim holdB
afterB=$(ids)
echo "$afterB" | grep -qx "$first" || die "the first claim was lost"
other=$(newid "$afterA" "$afterB")
[ -n "$other" ] || die "the second claim got no session at all"
[ "$other" != "$first" ] || die "the second claim landed in $first as well"
echo "ok: $first busy through a real connection, second claim took $other"
