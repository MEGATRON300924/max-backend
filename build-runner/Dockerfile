FROM node:22-alpine
RUN apk add --no-cache docker-cli
WORKDIR /opt/max-build-runner
COPY package.json ./
COPY worker.mjs ./
USER node
CMD ["npm", "start"]
