# Makes PDF files out of the pages that the CRM sends. The browser (BSD licence) and the fonts (Noto, SIL Open Font License 1.1) come from Debian.
FROM node:22.24.0-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium-headless-shell fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji && rm -rf /var/lib/apt/lists/* \
 && ln -s "$(dpkg -L chromium-headless-shell | grep -E '/(chromium-headless-shell|headless_shell)$' | sort -r | while read -r f; do if [ -f "$f" ] && [ -x "$f" ]; then echo "$f"; fi; done | grep -m1 .)" /usr/local/bin/pdf-browser && pdf-browser --version
ENV CHROME=/usr/local/bin/pdf-browser
WORKDIR /pdf
COPY server.mjs ./
USER node
EXPOSE 3100
CMD ["node", "server.mjs"]
