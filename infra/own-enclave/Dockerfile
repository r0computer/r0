# r0-enclave image: Node 22 + the single-file enclave service. No shell tools are needed at run time.
FROM node:22-slim@sha256:PIN-ME
WORKDIR /app
COPY r0-enclave.mjs r0-enclave.mjs.LICENSES.txt fetch-model.mjs /app/
USER node
CMD ["node", "/app/r0-enclave.mjs"]
