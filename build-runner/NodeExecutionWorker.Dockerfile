FROM node:22-alpine
RUN apk add --no-cache docker-cli
WORKDIR /opt/max-code-execution
COPY node-worker.mjs ./node-worker.mjs
CMD ["node", "node-worker.mjs"]
