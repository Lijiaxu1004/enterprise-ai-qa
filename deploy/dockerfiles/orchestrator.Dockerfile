# Production image for @ai-qa/orchestrator-service & janitor daemon
# Includes Playwright browsers, Git, and Docker CLI (talks only to docker-socket-proxy)
FROM mcr.microsoft.com/playwright:v1.50.1-noble

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git docker.io docker-compose-v2 \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace

COPY package.json tsconfig.base.json ./
COPY prompts ./prompts
COPY configs ./configs
COPY packages ./packages
COPY apps/report-web ./apps/report-web
COPY apps/orchestrator-service ./apps/orchestrator-service

RUN npm install --no-audit --no-fund \
  && npm run build -w @ai-qa/contracts \
  && npm run build -w @ai-qa/model-gateway \
  && npm run build -w @ai-qa/sandbox-manager \
  && npm run build -w @ai-qa/drivers \
  && npm run build -w @ai-qa/persona-engine \
  && npm run build -w @ai-qa/denoise-pipeline \
  && npm run build -w @ai-qa/fixer-agent \
  && npm run build -w @ai-qa/orchestrator \
  && npm run build -w @ai-qa/github-bridge \
  && npm run build -w @ai-qa/report-web \
  && npm run build -w @ai-qa/cli \
  && npm run build -w @ai-qa/orchestrator-service \
  && npm prune --omit=dev

ENV NODE_ENV=production
EXPOSE 4200
CMD ["node", "apps/orchestrator-service/dist/server.js"]
