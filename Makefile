# Everything a lesson needs, from one directory.
SESSIONS ?= $(shell seq -f 's%g' 1 22 | tr '\n' ' ')   # 22 sessions: see docker-compose.yml

.PHONY: key up build seed admin-password nfs down portal status log squid-log
key:            ## make key: a fresh 128-bit JSON_SECRET_KEY (into .env)
	@[ -f .env ] || cp .env.example .env
	@sed -i "s/^JSON_SECRET_KEY=.*/JSON_SECRET_KEY=$$(openssl rand -hex 16)/" .env
	@echo ".env: $$(grep JSON_SECRET_KEY .env)"

up: build seed  ## build the image, seed the homes, start guacd, guacamole and the desktops
	docker compose up -d
	@echo "done: guacamole on http://127.0.0.1:8090/guacamole  ·  make portal for the button"

build:          ## the session image: Xfce + LibreOffice + GIMP + Thonny/tkinter
	docker compose build

nfs:            ## the pool over NFS instead of the bind mount (needs: sudo modprobe nfsd)
	docker compose --profile nfs up -d nfs

seed:           ## copy the image's home into ./homes/<id> where it is missing
	./seed-homes.sh $(SESSIONS) admin

admin-password: ## set the admin session's password (ADMIN_PASSWORD in .env, scrypt)
	./scripts/admin-password.sh

down:           ## stop everything, the portal included
	docker compose down

portal:         ## the one button + queue, http://127.0.0.1:8091/ (the container)
	@[ -f .env ] || { echo "no .env: run make key"; exit 1; }
	docker compose up -d portal
	docker compose logs -f portal

status:         ## who holds which session, and the queue
	@curl -s http://127.0.0.1:8091/status || echo "(portal is not running)"

log:            ## the click log, newest last (written by the portal container)
	@tail -n 20 state/events.jsonl 2>/dev/null || echo "(no events yet)"

squid-log:      ## what the sessions asked the internet for, allowed or refused
	@docker exec class-squid tail -n 20 /var/log/squid/access.log 2>/dev/null || echo "(no requests yet)"
