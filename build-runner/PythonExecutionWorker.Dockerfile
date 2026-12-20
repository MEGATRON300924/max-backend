FROM node:22-alpine
RUN apk add --no-cache docker-cli
WORKDIR /opt/max-code-execution
COPY python-worker.mjs ./python-worker.mjs
CMD ["node", "python-worker.mjs"]
