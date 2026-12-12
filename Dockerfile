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

VOLUME ["/app/data"]
EXPOSE 3333

CMD ["node", "dist/server.js"]
