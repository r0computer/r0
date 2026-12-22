# r0-forwarder image: Node 22 + the single-file forwarder. No shell tools are needed at run time.
FROM node:22-slim@sha256:PIN-ME
WORKDIR /app
COPY r0-forwarder.mjs r0-forwarder.mjs.LICENSES.txt /app/
USER node
CMD ["node", "/app/r0-forwarder.mjs"]
