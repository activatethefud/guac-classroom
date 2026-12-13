#!/bin/sh
# Set (or replace) the admin session's password. It is stored in .env as a
# scrypt hash — the portal compares with timingSafeEqual, and nothing ever holds
# the password itself. The format is scrypt:<salt>:<hash>, with colons because
# docker compose expands $NAME inside .env values and would eat a dollar sign.
#
#   scripts/admin-password.sh          (then: docker compose up -d --force-recreate portal)
set -eu
cd "$(dirname "$0")/.."
[ -f .env ] || cp .env.example .env
printf 'admin password for %s/admin: ' "${BASE:-https://skola.home.kg}"
stty -echo 2>/dev/null || true
IFS= read -r pw || true
stty echo 2>/dev/null || true
printf '\n'
[ -n "$pw" ] || { echo "empty password, nothing changed" >&2; exit 1; }

hash=$(node -e '
const { scryptSync, randomBytes } = require("node:crypto");
const salt = randomBytes(16);
const hash = scryptSync(process.argv[1].normalize("NFKC"), salt, 64);
console.log(`scrypt:${salt.toString("hex")}:${hash.toString("hex")}`);
' "$pw")

if grep -q '^ADMIN_PASSWORD=' .env; then
	sed -i "s|^ADMIN_PASSWORD=.*|ADMIN_PASSWORD=$hash|" .env
else
	printf 'ADMIN_PASSWORD=%s\n' "$hash" >> .env
fi
chmod 600 .env
echo ".env: ADMIN_PASSWORD set (scrypt, 16-byte salt, 64-byte hash)"
echo "apply it:  docker compose up -d --force-recreate portal"
