# Production image for @ai-qa/model-gateway
FROM node:22-alpine AS builder
WORKDIR /workspace
COPY package.json tsconfig.base.json ./
COPY packages/contracts ./packages/contracts
COPY packages/model-gateway ./packages/model-gateway
RUN npm install --no-audit --no-fund \
  && npm run build -w @ai-qa/contracts \
  && npm run build -w @ai-qa/model-gateway

FROM node:22-alpine
WORKDIR /workspace
ENV NODE_ENV=production
COPY --from=builder /workspace/package.json ./package.json
COPY --from=builder /workspace/node_modules ./node_modules
COPY --from=builder /workspace/packages/contracts/package.json ./packages/contracts/package.json
COPY --from=builder /workspace/packages/contracts/dist ./packages/contracts/dist
COPY --from=builder /workspace/packages/model-gateway/package.json ./packages/model-gateway/package.json
COPY --from=builder /workspace/packages/model-gateway/dist ./packages/model-gateway/dist

USER node
EXPOSE 4100
CMD ["node", "packages/model-gateway/dist/server.js"]
