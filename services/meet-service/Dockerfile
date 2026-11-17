# Beanstack Meet service. Build from the repository root:
#   docker build -f services/meet-service/Dockerfile -t beanstack-meet-service .
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json* ./
COPY services/meet-service/package.json services/meet-service/
RUN npm ci --workspace @beanstack/meet-service --include-workspace-root=false || npm install --workspace @beanstack/meet-service
COPY tsconfig.base.json ./
COPY services/meet-service services/meet-service
RUN npm run build --workspace @beanstack/meet-service

FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/services/meet-service/dist ./dist
COPY services/meet-service/package.json ./
USER node
EXPOSE 8080
CMD ["node", "dist/server.js"]
