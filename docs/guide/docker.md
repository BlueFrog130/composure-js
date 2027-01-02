---
title: "Run a Discord bot in Docker"
description: "A small Docker image for a composurejs bot on Node or Bun: Dockerfile, Compose file, secrets, health check, and time to finish work on shutdown."
---

# Docker

A bot built for Node or Bun is one file without dependencies, so the image needs only the runtime and `dist/`:

```dockerfile
# Dockerfile
FROM node:24-slim AS build
WORKDIR /bot
RUN npm install --global pnpm@12
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
# Fail when this build would break buttons already sent (composure.handlers.json)
ENV CI=true
RUN pnpm build

FROM node:24-slim
WORKDIR /bot
ENV NODE_ENV=production
COPY --from=build /bot/package.json ./
COPY --from=build /bot/dist ./dist
USER node
EXPOSE 3000
HEALTHCHECK CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/index.js"]
```

```txt
# .dockerignore
node_modules
dist
.git
.env*
```

- **npm**: drop the `npm install --global pnpm` line, copy `package-lock.json`, and run `npm ci` and `npm run build`.
- **Bun**: start both stages from `oven/bun:1-slim`, copy `bun.lock`, run `bun install --frozen-lockfile` and `bun run build`, and use `USER bun` and `bun` in the last two commands.
- `package.json` comes along because it says that `dist/index.js` is an ES module.
- Keep `CMD` in the `["node", "dist/index.js"]` form. Started through a shell or `pnpm start`, the bot may never get the signal to stop.

## Run it

```sh
docker build -t my-bot .
docker run -d -p 3000:3000 --env-file .env.production.local --stop-timeout 35 my-bot
```

or with Compose:

```yaml
# compose.yaml
services:
  bot:
    build: .
    env_file: .env.production.local
    ports: ["3000:3000"]
    stop_grace_period: 35s
    restart: unless-stopped
```

**Secrets** are given when the container starts. `.dockerignore` keeps the env files out of the image, where anyone who can pull it could read them. `docker run` takes each line literally, so write the values without quotes.

**Stopping.** Docker sends SIGTERM and kills the container 10 seconds later. The Default Server uses that signal to finish [deferred answers](./deferring), for up to 30 seconds, so give it more than that as above, or lower [`shutdownGrace`](./platforms#your-own-server).

**HTTPS.** Discord only calls an `https` URL, and the bot speaks HTTP. Put a reverse proxy with a certificate in front (Caddy, nginx, Traefik, or your host's load balancer), then set the [endpoint](./deploying#the-endpoint). If the proxy reuses connections, raise [`keepAliveTimeout`](./platforms#your-own-server).

The image has no CLI: run `composure sync` from your machine or from [CI](./github-actions).
