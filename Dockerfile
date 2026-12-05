FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY tsconfig.json ./
COPY src ./src
COPY public ./public
ENV PORT=8080 ENABLE_RECORDER=0
EXPOSE 8080
USER node
CMD ["npx", "tsx", "src/server.ts"]
