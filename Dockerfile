# Pi coding agent, pinned. Pi needs Node >= 22.19, the host has Node 18.
FROM node:22-slim

# git: Pi works inside repos (diffs, status). ca-certificates: HTTPS to model providers.
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# Pin the exact version so every run uses the same Pi.
RUN npm install -g @earendil-works/pi-coding-agent@1.8.0

# Run as the image's non-root user (uid 1000), so files Pi writes to mounts belong to you.
USER node
WORKDIR /work
CMD ["pi"]
