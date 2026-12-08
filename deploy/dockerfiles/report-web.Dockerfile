# Production image for @ai-qa/report-web (read-only 4-view acceptance viewer)
FROM node:22-alpine AS builder
WORKDIR /workspace
COPY package.json tsconfig.base.json ./
COPY packages ./packages
COPY apps/report-web ./apps/report-web
RUN npm install --no-audit --no-fund \
  && npm run build -w @ai-qa/contracts \
  && npm run build -w @ai-qa/model-gateway \
  && npm run build -w @ai-qa/drivers \
  && npm run build -w @ai-qa/persona-engine \
  && npm run build -w @ai-qa/denoise-pipeline \
  && npm run build -w @ai-qa/sandbox-manager \
  && npm run build -w @ai-qa/fixer-agent \
  && npm run build -w @ai-qa/report-web

FROM node:22-alpine
WORKDIR /workspace
ENV NODE_ENV=production
COPY --from=builder /workspace/package.json ./package.json
COPY --from=builder /workspace/node_modules ./node_modules
COPY --from=builder /workspace/packages ./packages
COPY --from=builder /workspace/apps/report-web/package.json ./apps/report-web/package.json
COPY --from=builder /workspace/apps/report-web/dist ./apps/report-web/dist

USER node
EXPOSE 8080
CMD ["node", "apps/report-web/dist/server.js"]
