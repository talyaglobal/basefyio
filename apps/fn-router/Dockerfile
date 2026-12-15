# basefyio functions router and egress proxy (one image, FN_ROLE=router|egress). No dependencies:
# Node 24 runs the TypeScript sources directly (type stripping).
FROM node:24-alpine

WORKDIR /opt/fn-router
COPY package.json ./
COPY src ./src
USER node
ENV NODE_ENV=production
EXPOSE 8080 3128
ENTRYPOINT ["node", "src/main.ts"]
