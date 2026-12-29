# The site and the web server in front of the API. Build from the repository's root.
# "toolchain" is the stage to replace if a build machine needs its own certificates or mirrors.
FROM node:26-slim AS toolchain

FROM toolchain AS build
# The site imports it from the folder beside its own.
WORKDIR /citations
COPY citations/package.json citations/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY citations ./
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web ./
# The policy's hash is taken from the page that will be served.
RUN npm run build \
    && node write-csp.ts dist/index.html > /csp.conf \
    && chmod -R a+rX dist /csp.conf

FROM nginxinc/nginx-unprivileged:1.30.6-alpine-slim
COPY --chmod=644 ops/nginx/site.conf /etc/nginx/conf.d/default.conf
COPY --from=build /csp.conf /etc/nginx/conf.d/csp.conf
COPY --from=build /web/dist /usr/share/nginx/html
