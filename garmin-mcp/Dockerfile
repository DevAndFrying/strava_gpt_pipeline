# Built from the repository root, because it shares garmin.js with the web app.
FROM node:22-alpine
WORKDIR /app
# Dependencies sit one level up so that garmin.js and garmin-mcp both find them.
COPY garmin-mcp/package.json garmin-mcp/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY garmin.js ./
COPY garmin-mcp/package.json garmin-mcp/server.js ./garmin-mcp/
COPY garmin-mcp/lib ./garmin-mcp/lib
RUN echo '{"type":"commonjs"}' > package.json && mkdir /fit /data
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 FIT_DIR=/fit DATA_DIR=/data
WORKDIR /app/garmin-mcp
USER node
EXPOSE 8787
HEALTHCHECK CMD wget -qO- http://127.0.0.1:8787/healthz || exit 1
CMD ["node", "server.js", "--http"]
