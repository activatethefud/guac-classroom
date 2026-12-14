#!/bin/sh
# The 8:00 stampede. Every student clicks at the same instant; the pool must
# hand out each ready session exactly once, queue the rest, and never give two
# students one desktop. Then a stopped session must stay out of the pool.
#
#   N=60 scripts/race-check.sh
#
# It claims/releases sessions (touch nothing else) and stops one for a moment,
# starting it again at the end.
set -eu
BASE=${BASE:-http://127.0.0.1:8091}
N=${N:-60}
DIR=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
release_all() {
	i=0
	while [ "$i" -lt "$N" ]; do
		i=$((i + 1))
		curl -s -o /dev/null -b "token=r$i" "$BASE/release?t=r$i" 2>/dev/null || true
	done
}
started=""
cleanup() {
	release_all
	[ -n "$started" ] && docker start "$started" >/dev/null 2>&1 || true
	rm -rf "$tmp"
}
trap cleanup EXIT
die() { echo "FAIL: $*" >&2; exit 1; }

status() { curl -s "$BASE/status"; }
claimed_ids() { status | python3 -c "
import json,sys
d=json.load(sys.stdin)
print(' '.join(s['id'] for s in d['sessions'] if s['claim']))"; }
ready_count() { status | python3 -c "
import json,sys
print(sum(1 for s in json.load(sys.stdin)['sessions'] if s['ready']))"; }
queue_len() { status | python3 -c "
import json,sys
print(len(json.load(sys.stdin)['queue']))"; }

release_all
sleep 3
ready=$(ready_count)
[ "$ready" -gt 0 ] || die "no session is ready — is the stack up?"
# Sessions claimed by someone else before this ran (a lesson going on, or a
# test that just finished) must not be mistaken for duplicates.
before=$(claimed_ids)
before_n=$(echo "$before" | tr ' ' '\n' | grep -c . || true)
free_ready=$((ready - before_n))
[ "$free_ready" -gt 0 ] || die "no free session to test with ($ready ready, $before_n already claimed)"

# --- 1. the stampede ---------------------------------------------------------
i=0
while [ "$i" -lt "$N" ]; do
	i=$((i + 1))
	curl -s -o /dev/null -w "%{http_code}" -b "token=r$i" "$BASE/claim?t=r$i" > "$tmp/code.$i" &
done
wait

got=0
queued=0
for f in "$tmp"/code.*; do
	case "$(cat "$f")" in
		302) got=$((got + 1)) ;;
		200) queued=$((queued + 1)) ;;
		*) die "claim answered $(cat "$f")" ;;
	esac
done
[ "$got" -le "$free_ready" ] || die "$got sessions handed out, only $free_ready were free and ready"
[ "$((got + queued))" -eq "$N" ] || die "$((got + queued)) answers for $N claims"

ids=$(claimed_ids)
after_n=$(echo "$ids" | tr ' ' '\n' | grep -c . || true)
[ "$after_n" -eq "$((before_n + got))" ] || die "$got claims added $((after_n - before_n)) sessions: $ids"
distinct=$(echo "$ids" | tr ' ' '\n' | grep . | sort -u | wc -l)
[ "$distinct" -eq "$after_n" ] || die "a session is claimed twice: $ids"
[ "$(queue_len)" -eq "$queued" ] || die "queue is $(queue_len), $queued claimed a place"
echo "ok: $N clicks at once → $got distinct sessions, $queued queued, no session twice"

# --- 2. a stopped session is not handed out ---------------------------------
release_all
sleep 3
free_id=$(status | python3 -c "
import json,sys
d=json.load(sys.stdin)
print(next((s['id'] for s in d['sessions'] if s['ready'] and not s['claim']), ''))")
[ -n "$free_id" ] || die "no free session to stop"
container=$(status | python3 -c "
import json,sys
print('class-' + '$free_id')")
started=$container
docker stop "$container" >/dev/null
sleep 4   # the fleet snapshot is cached for 2.5 s
curl -s -o /dev/null -b "token=stopped" "$BASE/claim?t=stopped"
got_id=$(claimed_ids | tr ' ' '\n' | head -1)
[ "$got_id" != "$free_id" ] || die "the pool handed out $free_id while it was stopped"
case " $(claimed_ids) " in
	*" $free_id "*) die "$free_id was claimed although it is stopped" ;;
esac
echo "ok: $free_id stopped → not handed out ($got_id got a different one)"

# put it back and wait until it is ready again
docker start "$container" >/dev/null
i=0
while [ "$i" -lt 30 ]; do
	sleep 3
	i=$((i + 1))
	ready_now=$(status | python3 -c "
import json,sys
d=json.load(sys.stdin)
print(next((s['ready'] for s in d['sessions'] if s['id'] == '$free_id'), False))")
	[ "$ready_now" = "True" ] && break
done
[ "$ready_now" = "True" ] || echo "note: $free_id is still starting (it will be ready shortly)" >&2
started=""
echo "done"
