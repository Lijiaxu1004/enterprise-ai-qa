FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --no-audit --no-fund
COPY tsconfig.json tsconfig.web.json vite.config.ts ./
COPY src ./src
COPY web ./web
COPY docs ./docs
RUN npm run build
EXPOSE 3000
CMD ["npm", "start"]
