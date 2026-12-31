# Caddy with one more part (layer 4), so that port 443 can carry the detour for video calls next to the web pages. Only for ./install.sh video 443.
FROM caddy:2.11.9-builder AS build
RUN xcaddy build v2.11.9 --with github.com/mholt/caddy-l4@v0.1.3
FROM caddy:2.11.9
COPY --from=build /usr/bin/caddy /usr/bin/caddy
