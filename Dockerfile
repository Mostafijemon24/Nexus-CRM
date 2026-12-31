# pg_dump comes from the same image as the database, so the two versions always match.
FROM postgres:17.12-trixie AS pg
RUN mkdir -p /pg/lib && cp /usr/lib/postgresql/17/bin/pg_dump /pg/pg_dump.bin \
 && ldd /pg/pg_dump.bin | awk '/=> \//{print $3}' | grep -vE '/(libc|libm|libdl|libpthread|librt|libresolv)\.so' | xargs cp -L -t /pg/lib \
 && printf '#!/bin/sh\nLD_LIBRARY_PATH=/opt/pg/lib exec /opt/pg/pg_dump.bin "$@"\n' > /pg/pg_dump && chmod +x /pg/pg_dump

FROM node:22.24.0-trixie-slim
COPY --from=pg /pg /opt/pg
# ffmpeg puts videos together. It is the package of Debian.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/* && ffmpeg -version | head -1
RUN ln -s /opt/pg/pg_dump /usr/local/bin/pg_dump && pg_dump --version
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY db ./db
COPY server ./server
COPY scripts ./scripts
COPY hoster ./hoster
COPY web ./web
COPY mobile ./mobile
COPY desktop ./desktop
COPY extension ./extension
COPY CHANGELOG.md ./
RUN mkdir -p /data /video && chown node:node /data && chmod 0777 /video
ENV NODE_ENV=production DATA_DIR=/data
USER node
EXPOSE 3000
CMD ["node", "server/index.ts"]
