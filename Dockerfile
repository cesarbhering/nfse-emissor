# Node + Fastify + SQLite (better-sqlite3 compiles natively). Multi-stage:
# the build stage has the toolchain and runs the tests, the final image only
# carries the result.
FROM node:22-alpine AS build
RUN apk add --no-cache python3 make g++ libxml2-utils openssl
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm test
RUN npm prune --omit=dev

FROM node:22-alpine
RUN apk add --no-cache openssl tini
WORKDIR /app
COPY --from=build /app /app
ENV NODE_ENV=production
ENV PORT=3000
VOLUME ["/data"]
EXPOSE 3000
# Task 5 replaces this with: ["tini","--","sh","/app/entrypoint.sh"]
ENTRYPOINT ["tini","--","node","src/server.js"]
