FROM node:20-alpine

WORKDIR /app

COPY package.json package-lock.json* ./
COPY index.ts index.ts

RUN npm ci --omit=dev

ENTRYPOINT ["npx", "tsx", "index.ts"]