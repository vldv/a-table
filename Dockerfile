FROM node:26-alpine

WORKDIR /app
COPY package.json package-lock.json ./
RUN apk upgrade --no-cache \
    && npm ci --omit=dev \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
COPY --chown=node:node . .
ENV NODE_ENV=production
EXPOSE 8080
USER node
CMD ["node", "server.js"]
