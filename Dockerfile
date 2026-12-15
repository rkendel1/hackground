# Hackground demo: runs exactly what `npm run dev` runs (FeltKit development environment, person picker, demo data
# seeded on first start), bound to all interfaces. Put it behind your host's HTTPS and keep `.feltkit/` on a volume
# if the demo data should survive restarts; without one, each new container seeds fresh.
FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV PORT=3000
EXPOSE 3000
VOLUME /app/.feltkit
CMD ["npm", "run", "demo"]
