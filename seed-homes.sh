#!/bin/sh
# Seed each session's bind-mounted home from the image, once.
#
# Why this exists: the desktop image's entrypoint does `mkdir $HOME/.config/tigervnc`
# (no -p), so an *empty* bind mount over /home/headless makes it exit 0 in a
# restart loop ("cannot create directory ... No such file or directory"). Docker
# would copy the image's home into a named volume automatically, but a named
# volume is not readable from the host, and reading the students' homes is the
# point. The images run as uid 1001 (user "headless"), hence the chown.
set -e
img=${IMAGE:-accetto/ubuntu-vnc-xfce-g3:latest}
for s in "$@"; do
	mkdir -p "homes/$s"
	if [ -d "homes/$s/.config" ]; then
		echo "homes/$s: already seeded"
		continue
	fi
	docker run --rm --user root -v "$PWD/homes/$s:/dest" --entrypoint sh "$img" \
		-c 'cp -a /home/headless/. /dest/ && chown -R 1001:1001 /dest'
	echo "homes/$s: seeded"
done
