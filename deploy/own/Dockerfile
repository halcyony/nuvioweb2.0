# The two images of the own server, built by .github/workflows/own-release.yml.
# No key or address goes in: they come from the server's environment.
FROM node:22-alpine AS app
WORKDIR /src/app/alpha
COPY app/alpha/package.json app/alpha/package-lock.json ./
COPY app/alpha/vendor ./vendor
RUN npm ci --ignore-scripts
COPY . /src
RUN npm run build

FROM node:22-alpine AS helper
WORKDIR /src
COPY app/alpha/package.json app/alpha/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM node:22-alpine AS return
WORKDIR /app
COPY --from=helper /src/node_modules ./node_modules
COPY app/alpha/services/external-return-bridge ./
USER node
CMD ["node", "--max-old-space-size=48", "server.mjs"]

FROM nginx:stable-alpine AS web
COPY app/alpha/nginx/own.conf /etc/nginx/conf.d/default.conf
COPY --from=app /src/app/alpha/dist /usr/share/nginx/html
COPY --chmod=755 app/alpha/docker/nginx-entrypoint.d/40-nuvio-env.sh app/alpha/docker/nginx-entrypoint.d/45-own-tmdb.sh /docker-entrypoint.d/
RUN /docker-entrypoint.d/45-own-tmdb.sh && nginx -t
ARG GIT_COMMIT=unknown
RUN printf '%.7s\n' "$GIT_COMMIT" > /usr/share/nginx/html/version.txt
