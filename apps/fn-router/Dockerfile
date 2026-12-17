# basefyio functions router and egress proxy (one image, FN_ROLE=router|egress). No dependencies:
# Node 24 runs the TypeScript sources directly (type stripping).
# Built by the "[build-images: fn-runtime,fn-router]" dispatch of build-app-images.yml; the cluster pins the digest.
FROM node:24.24.0-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4

WORKDIR /opt/fn-router
COPY package.json ./
COPY src ./src
USER node
ENV NODE_ENV=production
EXPOSE 8080 3128
ENTRYPOINT ["node", "src/main.ts"]
