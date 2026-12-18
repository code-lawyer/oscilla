FROM node:24-alpine AS builder

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:24-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3333
ENV DB_PATH=/app/data/oscilla.db

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist
COPY public ./public
COPY PROTOCOL.md SKILL.md seeds.json LICENSE ./

RUN mkdir -p /app/data && chown node:node /app/data && chmod 0700 /app/data
USER node
VOLUME ["/app/data"]
EXPOSE 3333

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + Number(process.env.PORT) + '/health', {redirect:'error', signal:AbortSignal.timeout(3000)}).then(r => r.ok && r.json()).then(v => process.exit(v?.ok === true ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "dist/server.js"]
