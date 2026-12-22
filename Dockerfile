# syntax=docker/dockerfile:1
# Hub — image de production. Node 24 (Argon2id natif), aucune dépendance npm.
# L'image de base est épinglée par empreinte (index multi-architecture) : une
# étiquette peut être déplacée, une empreinte non.
ARG NODE_IMAGE=node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
# Go, pour construire le plugin compose (étape « compose » plus bas).
ARG GO_IMAGE=golang:1.27.5-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa

# Renouvellement du certificat HTTPS local (conteneur hub-certificat) : openssl
# seul, hors de l'image du Hub, qui n'en a pas besoin.
FROM ${NODE_IMAGE} AS certificat
RUN apk add --no-cache openssl

# Compteurs de la machine (conteneur hub-mesure) : sh et /proc, rien d'autre.
FROM ${NODE_IMAGE} AS mesure
# Paquets du système à jour, et pas de npm, npx, corepack ni yarn : le service
# n'a aucune dépendance npm, ils n'ont rien à faire dans l'image.
RUN apk upgrade --no-cache && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg
RUN addgroup -S -g 1001 hub && adduser -S -G hub -u 1001 hub \
 && mkdir -p /run/mesure && chown hub:hub /run/mesure
COPY outils/mesure-hote.sh /opt/mesure-hote.sh
USER hub
ENTRYPOINT ["sh", "/opt/mesure-hote.sh"]

# Plugin compose construit ici : celui d'Alpine (et la dernière version publiée)
# embarque klauspost/compress 1.20.0 (GO-2026-6865, haute), otel 1.46.0 et
# golang.org/x/net 0.60.0 (GO-2026-7051, GO-2026-7052).
# Même source, épinglée par son commit, dépendances corrigées, Go à jour.
FROM ${GO_IMAGE} AS compose
ARG COMPOSE_VERSION=v5.8.0
ARG COMPOSE_COMMIT=4bbc81a2b578ee0cf287b95bd3453725389a75a3
ENV CGO_ENABLED=0 GOFLAGS=-mod=mod
RUN apk add --no-cache git \
 && git clone --quiet --filter=blob:none https://github.com/docker/compose.git /src \
 && cd /src && git checkout --quiet "$COMPOSE_COMMIT" \
 && go get golang.org/x/net@v0.64.0 github.com/klauspost/compress@v1.20.2 go.opentelemetry.io/otel@v1.47.0 go.opentelemetry.io/otel/sdk@v1.47.0 go.opentelemetry.io/otel/trace@v1.47.0 \
 && go mod tidy \
 && go build -trimpath -ldflags "-s -w -X github.com/docker/compose/v5/internal.Version=${COMPOSE_VERSION}" -o /out/docker-compose ./cmd \
 && /out/docker-compose version

FROM ${NODE_IMAGE} AS hub
# Paquets du système à jour, et pas de npm, npx, corepack ni yarn : le service
# n'a aucune dépendance npm, ils n'ont rien à faire dans l'image.
RUN apk upgrade --no-cache && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg

# CLI docker + plugin compose : le Hub pilote Docker par le proxy de socket
# (DOCKER_HOST), jamais par le socket lui-même. Même utilisateur qu'avant
# (1001) : le volume de données existant reste lisible.
COPY --from=compose /out/docker-compose /usr/libexec/docker/cli-plugins/docker-compose
RUN apk add --no-cache docker-cli tini \
 && docker compose version \
 && addgroup -S -g 1001 hub && adduser -S -G hub -u 1001 hub \
 && mkdir -p /data /run/mesure && chown hub:hub /data /run/mesure && chmod 700 /data

WORKDIR /app
COPY --chown=hub:hub package.json nouveautes.json ./
COPY --chown=hub:hub socle ./socle
COPY --chown=hub:hub server ./server
COPY --chown=hub:hub web ./web
COPY --chown=hub:hub docs ./docs
COPY --chown=hub:hub registry-local ./registry-local

ENV NODE_ENV=production \
    HUB_HOST=0.0.0.0 \
    HUB_PORT=8100 \
    HUB_DATA=/data \
    HUB_REGISTRY_LOCAL=/app/registry-local \
    HOME=/data

USER hub
VOLUME ["/data"]
EXPOSE 8100
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8100/api/status').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--disable-warning=ExperimentalWarning", "server/entree.js"]

# Outils d'abonnement (conteneur hub-outils-ia) : Claude Code et Codex,
# lancés par le pont (outils-ia/pont.mjs) avec le compte connecté une fois
# dans le conteneur. Les versions suivent npm : ces outils changent souvent.
# Après l'étape du Hub : le constructeur classique (mise à jour depuis
# l'interface, server/maj-hub.js) construit toutes les étapes qui précèdent
# sa cible, et le Hub n'a pas besoin de celle-ci.
FROM ${NODE_IMAGE} AS outils-ia
RUN apk add --no-cache git ripgrep util-linux-misc \
 && npm install -g --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code @openai/codex \
 && claude --version && codex --version \
 && npm cache clean --force \
 && addgroup -S -g 1002 outil && adduser -S -G outil -u 1002 -h /home/outil outil \
 && mkdir -p /home/outil && chown outil:outil /home/outil \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg
COPY --chown=outil:outil outils-ia/pont.mjs /opt/pont.mjs
ENV HOME=/home/outil PONT_PORT=7110
USER outil
WORKDIR /home/outil
VOLUME ["/home/outil"]
EXPOSE 7110
CMD ["node", "/opt/pont.mjs"]
