FROM node:22-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM dependencies AS build
WORKDIR /app
COPY . .
RUN npm run build

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0
RUN useradd --system --uid 1001 appuser
COPY --from=build --chown=appuser:appuser /app/dist/standalone ./
USER appuser
EXPOSE 3000
CMD ["node", "server.js"]
