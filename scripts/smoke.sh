#!/bin/sh
# The checks that need no browser: the portal answers, /status is JSON, a claim
# leads to a minted client link, the event log records it, and the claim is
# given back. Takes one session for a moment.
#
#   scripts/smoke.sh                  (BASE=http://127.0.0.1:8091 by default)
set -eu
BASE=${BASE:-http://127.0.0.1:8091}
T=${T:-smoke-$$}
die() { echo "FAIL: $*" >&2; exit 1; }
trap 'curl -s -o /dev/null -b "token=$T" "$BASE/release?t=$T" 2>/dev/null || true' EXIT

code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/") || die "portal unreachable"
[ "$code" = 200 ] || die "portal: HTTP $code"
curl -sf "$BASE/status" | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["sessions"]' \
	|| die "/status is not the expected JSON"

loc=$(curl -s -o /dev/null -w '%{redirect_url}' -b "token=$T" "$BASE/claim?t=$T")
case "$loc" in
	*/enter?t=*) ;;
	*) die "claim did not redirect to /enter ($loc)" ;;
esac

loc=$(curl -s -o /dev/null -w '%{redirect_url}' -b "token=$T" "$BASE/enter?t=$T" 2>/dev/null || true)
echo "$loc" | grep -q '/guacamole/?token=.*#/client/' || die "enter did not mint a client link ($loc)"

curl -s "$BASE/log" | grep -q '"action":"enter"' || die "the log has no enter event"
echo "ok: portal, /status, claim → enter → minted client link, log"
