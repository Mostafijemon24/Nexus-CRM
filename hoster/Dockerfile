FROM node:22.24.0-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends iptables && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY *.ts fence.sh ./
COPY php ./php
ENV NODE_ENV=production NODE_NO_WARNINGS=1
EXPOSE 4100
HEALTHCHECK --interval=15s --timeout=5s --start-period=120s CMD ["node", "-e", "fetch('http://127.0.0.1:4100/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "main.ts"]
