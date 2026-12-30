FROM node:22.22.0-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund && command -v flock
COPY ai.mjs providers.mjs images.mjs server.mjs storage.mjs ./
COPY public ./public
ENV BIND_HOST=0.0.0.0 NOTES_ROOT=/data/notes LOGIN_HASH_FILE=/run/secrets/login_hash
USER node
EXPOSE 8080
CMD ["flock","-n","-F","/data/notes","node","server.mjs"]
