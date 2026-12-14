# ax-gate-monitor — 분석 서버 + 웹 화면을 한 이미지로 (사내망 배포용, docs/deploy.md)
#
#   docker build -t ax-gate-monitor .
#   docker run -d --init --name ax-gate-monitor -p 4000:4000 --env-file .env -v ax-gate-data:/app/apps/server/data ax-gate-monitor
#
# 토큰 · API 키는 이미지에 넣지 않는다. 실행할 때 환경변수(--env-file)로 준다.
FROM node:22-slim

WORKDIR /app

# 의존성 먼저 (소스만 바뀌면 이 층은 다시 받지 않는다). tsx로 실행하므로 devDependencies까지 설치한다.
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/mock-gateway/package.json apps/mock-gateway/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci

COPY . .
RUN npm run build

# 설정(settings.json)과 이력(history/*.jsonl)이 쌓이는 폴더. 컨테이너를 바꿔도 남도록 볼륨으로 둔다.
RUN mkdir -p /app/apps/server/data && chown -R node:node /app/apps/server/data
VOLUME /app/apps/server/data

# 서버 기본 포트 (PORT 환경변수로 바꿀 수 있다)
EXPOSE 4000

USER node
CMD ["npx", "tsx", "apps/server/src/main.ts"]
