# The portal, containerised: one button, the FIFO queue, the click log, and the
# guacamole-auth-json logins minted per click.
#
# It needs the docker CLI for two questions it can only ask the host: whether a
# session's container is running, and how many established connections its VNC
# port has (/proc/net/tcp inside that container). Hence the socket mount in
# docker-compose.yml — the portal never touches a session's files.
FROM node:22-alpine

RUN apk add --no-cache docker-cli

WORKDIR /app
COPY portal.mjs ./portal.mjs
COPY sessions.json ./sessions.json

ENV NODE_ENV=production
EXPOSE 8091
CMD ["node", "portal.mjs"]
