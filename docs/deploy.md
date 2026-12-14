# 사내망 배포

분석 서버 하나가 **화면(웹 빌드 결과)과 API를 같은 포트(기본 4000)** 로 내려 줍니다. 별도 웹 서버가 필요 없습니다.

- 화면: `http://<서버>:4000/` (`/api` 외의 경로는 `index.html`)
- API: `http://<서버>:4000/api/...`
- 화면은 외부 CDN을 부르지 않습니다. 글꼴은 PC에 설치된 것을 씁니다 ([ADR-010](ADR.md)).

> **확인 범위 (2026-12-15)**
> - 확인함: `npm run build` → `npm start`(Node로 직접 기동)와 `bash scripts/smoke.sh`. Mock Gateway 기준입니다.
> - **확인하지 못함**: `Dockerfile`로 이미지를 만들고 컨테이너를 띄우는 절차. 작성한 환경에 Docker 데몬이 없어 `docker build` · `docker run`을 한 번도 실행하지 못했습니다. 아래 "Docker" 절의 명령은 **처음 쓸 때 검증이 필요합니다.**
> - **확인하지 못함**: 실제 Gateway 연결(`GATEWAY_MODE=gateway`), 외부 인터넷이 없는 망에서의 `npm ci`.

## 준비물

| 항목 | 내용 |
|---|---|
| Node.js | 22 이상 (Docker를 쓰면 이미지에 포함) |
| npm 패키지 | `npm ci`가 npm 레지스트리에 닿아야 합니다. 사내망에서 막혀 있으면 사내 미러를 쓰거나, 레지스트리에 닿는 PC에서 이미지를 만들어 옮깁니다 (아래 "이미지 옮기기") |
| 나가는 통신 | Gateway(`GATEWAY_BASE_URL`). AI 인사이트를 쓰면 `api.anthropic.com`도 필요 — 막혀 있으면 `INSIGHT_MODE=rule` |
| 디스크 | 데이터 폴더 `apps/server/data` (설정 1개 + 이력 하루 1파일, 기본 35일 보관) |

## 환경변수

전체 목록과 설명은 [`.env.example`](../.env.example). 운영에서 정해야 하는 것만 추립니다.

| 변수 | 기본값 | 내용 |
|---|---|---|
| `PORT` | `4000` | 화면 + API 포트 |
| `GATEWAY_MODE` | `mock` | `gateway`: 실제 Gateway. `mock`: 시뮬레이터(Mock Gateway를 따로 띄워야 함, 평시 기준도 시뮬레이터에서 받음) |
| `GATEWAY_BASE_URL` | `http://localhost:4100` | Gateway 주소 |
| `GATEWAY_AUTH_HEADER` | 없음 | Gateway 인증 머리말. 예: `Authorization: Bearer <token>` |
| `POLL_INTERVAL_SEC` | `60` | 수집 주기(초). 이 값의 3배 넘게 수집이 안 되면 화면에 수집 이상 띠가 뜸 |
| `SETTINGS_ADMIN_TOKEN` | 없음 | 설정 저장 · 인사이트 새로 만들기 · 에이전트 결과 받기를 보호하는 관리 비밀번호(ASCII). **비워 두면 누구나 설정을 바꿀 수 있고** 시작 때 경고가 1줄 남음 |
| `HISTORY_DIR` | `apps/server/data/history` | 이력(JSONL) 폴더. 일일 요약 · 예측 정확도의 원본 |
| `HISTORY_KEEP_DAYS` | `35` | 이력 보관 일수 |
| `SETTINGS_FILE` | `apps/server/data/settings.json` | 운영 기준값(SLA, 창구 수, 목표 대기시간 등) 저장 파일 |
| `INSIGHT_MODE` | `auto` | `auto`: AI 우선, 실패하면 규칙 기반 · `llm` · `rule`: 외부 API를 부르지 않음 |
| `ANTHROPIC_API_KEY` | 없음 | AI 인사이트용 키. 없으면 규칙 기반 문구로 대체되고 화면에 표시됨 |
| `AI_SEND_VOC_TEXT` | `true` | VOC 본문을 AI로 보낼지. `true`여도 개인정보를 가린 뒤 보냄. `false`면 건수 · 키워드 집계만 보냄 |
| `WEB_DIST` | `apps/web/dist` | 웹 빌드 결과 폴더. `index.html`이 없으면 서버는 API만 엶 (시작 로그에 표시) |

주의:
- 토큰 · 키는 `.env` 파일(저장소에 올리지 않음, 권한 `600`)에만 둡니다. `Dockerfile`이나 이미지에 넣지 않습니다.
- **값을 비운 줄(`POLL_INTERVAL_SEC=`)을 남기지 마세요.** 쓰지 않는 변수는 줄을 지우거나 `#`로 막습니다. 빈 값은 기본값이 아니라 빈 값으로 읽혀 `PORT` · `POLL_INTERVAL_SEC` · `GATEWAY_BASE_URL` 등이 잘못 동작합니다.
- `.env`는 서버가 스스로 읽지 않습니다. 셸에 올리거나(`set -a; . ./.env; set +a`) `docker run --env-file`로 넘깁니다. 두 방식은 읽는 규칙이 다릅니다.
  - 셸: 빈칸이 있는 값은 따옴표로 감쌉니다 — `GATEWAY_AUTH_HEADER="Authorization: Bearer <token>"`
  - `--env-file`: 따옴표와 줄 끝 주석(`KEY=값   # 설명`)까지 값으로 읽습니다. 따옴표 없이 쓰고, `.env.example`을 복사했다면 값 뒤의 주석을 지웁니다.

## Node로 직접 띄우기

```bash
npm ci
```

`.env`를 만들고(위 표) 셸에 올린 뒤 기동합니다. `npm start`는 웹을 빌드한 다음 서버를 띄웁니다.

```bash
set -a; . ./.env; set +a
npm start
```

- 중지: 띄운 터미널에서 `Ctrl+C` (서비스로 등록했다면 그 서비스의 중지 명령).
- 재시작하면 Gateway에서 당일분을 다시 받습니다. 설정과 이력은 데이터 폴더에 남아 있습니다.
- 서버가 꺼져 있던 시간은 이력에 빈 칸으로 남고 일일 요약에 "기록이 N분 비어 있습니다"로 표시됩니다.

### 갱신

```bash
git pull
npm ci
npm start
```

서버를 멈춘 뒤 실행합니다. 데이터 폴더(`apps/server/data`)는 저장소 밖 자료라 `git pull`로 바뀌지 않습니다.

## Docker (검증 필요 — 위 "확인 범위")

이미지 만들기 (npm 레지스트리에 닿는 곳에서):

```bash
docker build -t ax-gate-monitor .
```

기동. 데이터 폴더는 이름 붙인 볼륨 `ax-gate-data`에 둡니다.

```bash
docker run -d --init --name ax-gate-monitor --restart unless-stopped \
  -p 4000:4000 --env-file .env \
  -v ax-gate-data:/app/apps/server/data \
  ax-gate-monitor
```

- `--init`: 중지 신호를 서버 프로세스에 전달하기 위해 붙입니다.
- 컨테이너는 `node` 사용자(uid 1000)로 실행됩니다. 볼륨 대신 호스트 폴더를 붙이면(`-v /data/ax:/app/apps/server/data`) 그 폴더를 uid 1000이 쓸 수 있어야 합니다.
- 컨테이너 안에서 `localhost`는 컨테이너 자신입니다. `GATEWAY_BASE_URL`에는 컨테이너에서 닿는 Gateway 주소를 적습니다.

중지 · 로그:

```bash
docker stop ax-gate-monitor
docker logs --tail 100 ax-gate-monitor
```

갱신 (볼륨은 그대로 두고 컨테이너만 바꿉니다):

```bash
docker build -t ax-gate-monitor .
docker stop ax-gate-monitor && docker rm ax-gate-monitor
```

그다음 위의 `docker run` 명령을 다시 실행합니다.

### 이미지 옮기기 (서버에서 레지스트리에 닿지 않을 때)

```bash
docker save ax-gate-monitor | gzip > ax-gate-monitor.tar.gz
```

파일을 서버로 옮긴 뒤:

```bash
gunzip -c ax-gate-monitor.tar.gz | docker load
```

### 시뮬레이터로 시연할 때

같은 이미지로 Mock Gateway를 하나 더 띄우고, 서버의 `GATEWAY_MODE=mock` · `GATEWAY_BASE_URL`을 그 컨테이너로 향하게 합니다.

```bash
docker network create ax-gate
docker run -d --init --name ax-mock-gateway --network ax-gate ax-gate-monitor npx tsx apps/mock-gateway/src/main.ts
docker run -d --init --name ax-gate-monitor --network ax-gate -p 4000:4000 \
  -e GATEWAY_MODE=mock -e GATEWAY_BASE_URL=http://ax-mock-gateway:4100 -e INSIGHT_MODE=rule \
  -v ax-gate-data:/app/apps/server/data ax-gate-monitor
```

Mock Gateway는 기본 포트 4100으로 뜹니다 (`-e PORT=...`로 바꾸면 `GATEWAY_BASE_URL`도 맞춥니다).

## 상태 확인

```bash
curl -s http://localhost:4000/api/health
```

```json
{ "ok": true, "snapshot": true, "asOf": "2026-12-15T15:21:00+09:00" }
```

- `snapshot: true`는 **서버가 스냅샷을 만들었다**는 뜻일 뿐, Gateway에서 자료를 받았다는 뜻이 아닙니다. 서버는 수집에 실패해도 빈 스냅샷을 냅니다.
- 수집이 되는지는 `/api/snapshot`의 `collector`로 확인합니다.

```bash
curl -s http://localhost:4000/api/snapshot | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).collector))"
```

| 값 | 정상 | 이상일 때 |
|---|---|---|
| `lastPollAt` | 최근 시각 | `null`: 한 번도 수집하지 못함 — `GATEWAY_BASE_URL` · 인증 머리말 · 방화벽 확인 |
| `error` | `null` | Gateway 응답 오류 문구 |
| `stale` | `false` | `true`: 수집 주기의 3배 넘게 수집 실패. 화면 상단에 띠가 뜨고 수치는 마지막 성공 시각 기준 |
| `billsTracked` | 0보다 큼 | 0: 받은 빌이 없음 |

- 화면: 브라우저로 `http://<서버>:4000/`. 상단에 수집 이상 띠가 없고 시각이 흘러가면 정상입니다.
- 시작 로그에 `[server] 화면: <폴더>`가 있어야 화면이 함께 나갑니다. `웹 빌드 결과가 없어 API만 엽니다`가 보이면 `npm run build`가 빠진 것입니다.

### 배포 전 자체 확인

```bash
npm run build
bash scripts/smoke.sh
```

Mock Gateway(4199)와 서버(4099)를 임시로 띄워 `/api/health`, `/`(HTML), `/api/snapshot`의 `forecast` · `collector`를 확인하고 스스로 정리합니다. 운영 데이터 폴더는 건드리지 않습니다(임시 폴더 사용). 포트는 `SMOKE_PORT` · `SMOKE_GATEWAY_PORT`로 바꿉니다. 이 확인은 **Node로 직접 띄운 서버**를 보는 것이고 Docker 이미지는 보지 않습니다.

## 데이터 폴더 백업

`apps/server/data` (컨테이너에서는 `/app/apps/server/data`)에 두 가지가 있습니다.

| 파일 | 내용 | 잃으면 |
|---|---|---|
| `settings.json` | 운영 기준값 | 기본값으로 돌아감 — 설정 화면에서 다시 입력 |
| `history/YYYYMMDD.jsonl` | 구간 요약 · 예측 · 실제 값 · 인사이트 머리 문장 (빌번호 · VOC 본문 없음) | 그 날짜의 일일 요약과 예측 정확도를 볼 수 없음. 다시 만들 수 없음 |

- 파일은 줄 단위로 덧붙여 쓰므로 서버를 멈추지 않고 복사해도 됩니다 (오늘 파일은 마지막 줄이 잘릴 수 있고, 읽을 때 형식이 틀린 줄은 건너뜁니다).
- 지난 날짜 파일은 더 바뀌지 않습니다. 하루 한 번 복사하면 충분합니다.
- 보관 일수(`HISTORY_KEEP_DAYS`)를 넘긴 파일은 서버가 지웁니다. 더 오래 남기려면 백업 쪽에 보관합니다.

Node로 직접 띄운 경우:

```bash
tar czf ax-gate-data-$(date +%Y%m%d).tar.gz -C apps/server data
```

Docker 볼륨인 경우 (검증 필요):

```bash
docker run --rm -v ax-gate-data:/data -v "$PWD":/backup node:22-slim tar czf /backup/ax-gate-data-$(date +%Y%m%d).tar.gz -C / data
```

복원은 서버를 멈춘 뒤 같은 자리에 풀고 다시 띄웁니다.
