# memorial-api (F3/T3.1): runtime HTTP do Memorial 005.
# Build só do servidor (tsc -p tsconfig.server.json); o runtime usa apenas
# a biblioteca padrão do Node (node:sqlite exige Node >= 22.5).
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.server.json ./
COPY server ./server
RUN npm run build:server

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    MEMORIAL_DB_PATH=/data/memorial.db \
    MEMORIAL_ARTIFACT_DIR=/data/artifacts
COPY --from=build /app/dist-server ./dist-server
RUN mkdir -p /data && chown -R node:node /data /app
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "dist-server/server/src/server.js"]
