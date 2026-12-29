# Dockerfile for Railway deployment.
# Runs the Node.js chat/agent server with Docker CLI available
# for the container sandbox feature.
FROM node:20-alpine

# Install Docker CLI (for container sandbox) and curl for health checks.
RUN apk add --no-cache docker-cli curl

# Install I2P network (i2pd daemon) for i2p status feature.
# i2pd is a C++ I2P router implementation.
RUN apk add --no-cache i2pd curl

# Create data directory for i2pd.
RUN mkdir -p /var/lib/i2pd

# Start i2pd on startup.
# i2pd --datadir /var/lib/i2pd --config /etc/i2pd/i2pd.cfg
# Default HTTP API: http://127.0.0.1:7657
# Create default config if needed.
RUN if [ ! -f /etc/i2pd/i2pd.cfg ]; then mkdir -p /etc/i2pd; fi

# Set working directory.
WORKDIR /app

# Copy project files.
COPY package.json ./
COPY server.js ./
COPY agent.js ./
COPY warp.js ./
COPY warp.d.ts ./
COPY container.js ./
COPY container.d.ts ./
COPY browser.js ./
COPY mcp.js ./
COPY memory.js ./
COPY skills.js ./
COPY tools.js ./
COPY web/ ./web/
COPY skills/ ./skills/

# Create workspace directory.
RUN mkdir -p workspace

# Railway persistent volume mount point.
# Railway mounts a volume at /data for persistent storage (10+ GB).
# The workspace uses /data/workspace for persistent storage.
ENV DATA_DIR=/data/workspace
RUN mkdir -p $DATA_DIR

# Expose port (Railway sets PORT env var).
EXPOSE 3000

# Health check.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD curl -f http://127.0.0.1:${PORT:-3000}/api/info || exit 1

# Start the server.
CMD ["node", "server.js"]
