# Production image for @ai-qa/report-web (read-only 4-view acceptance viewer)
FROM node:22-alpine AS builder
WORKDIR /workspace
COPY package.json tsconfig.base.json ./
COPY packages/contracts ./packages/contracts
COPY apps/report-web ./apps/report-web
RUN npm install --no-audit --no-fund \
  && npm run build -w @ai-qa/contracts \
  && npm run build -w @ai-qa/report-web

FROM node:22-alpine
WORKDIR /workspace
ENV NODE_ENV=production
COPY --from=builder /workspace/package.json ./package.json
COPY --from=builder /workspace/node_modules ./node_modules
COPY --from=builder /workspace/packages/contracts/package.json ./packages/contracts/package.json
COPY --from=builder /workspace/packages/contracts/dist ./packages/contracts/dist
COPY --from=builder /workspace/apps/report-web/package.json ./apps/report-web/package.json
COPY --from=builder /workspace/apps/report-web/dist ./apps/report-web/dist

USER node
EXPOSE 8080
CMD ["node", "apps/report-web/dist/server.js"]
