FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --chown=node:node package*.json ./
# Reproducible install from the lockfile when present.
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi \
 && npm cache clean --force
# --chown: the app runs as the unprivileged `node` user, so it must own its files.
# Without it, files with restrictive local permissions (e.g. 600) can't be read
# inside the container (EACCES on /app/src/server.js).
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health/live || exit 1
# Run node directly (not via npm) so SIGTERM reaches the app for graceful shutdown.
CMD ["node", "src/server.js"]
