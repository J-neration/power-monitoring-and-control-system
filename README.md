# PQMS

Full-stack HMI 모니터링 및 제어 애플리케이션입니다.

- **Frontend**: Next.js (React) — port `3000`
- **Backend**: Fastify (Node.js) — port `4000`
- **Database**: PostgreSQL — 운영은 AWS RDS, 개발은 로컬 Docker 또는 dev 서버
- **Infra**: AWS (운영 ECS·ALB·RDS, dev 서버 1대) — `infra/terraform/`
- **ORM**: Prisma
- **Language**: TypeScript

## 구조

```
apps/
  frontend/    # Next.js 대시보드
  backend/     # Fastify API + WebSocket
  mobile/      # 휴대폰 앱 (Expo). 패키지는 따로 설치: apps/mobile/README.md
docker-compose.yml  # 로컬 개발용 PostgreSQL (선택사항)
```

---

## 시작하기

### 1. 의존성 설치

```bash
npm install
```

### 2. 환경변수 (로컬만, gitignore)

| 파일 | 용도 |
|------|------|
| `apps/backend/.env.development` | 로컬 백엔드 · 로컬 Docker DB |
| `apps/frontend/.env.local` | 로컬 프론트 · API 주소 |

운영 값은 파일에 넣지 않습니다. AWS(Secrets Manager·ECS 작업 정의, dev 는 SSM)에서만 관리합니다. 자세한 내용은 `docs/env-setup.md`를 보세요.

### 3. 로컬 DB (최초 1회)

```bash
yarn db:start          # Docker 로 PostgreSQL (docker-compose.yml)
yarn db:migrate:dev    # 스키마 적용
yarn db:seed           # (선택) 샘플 데이터
```

dev 서버의 데이터로 개발하려면 `yarn dev:aws-db` 를 씁니다 (`scripts/dev-box/README.md`).

### 4. 앱 실행

루트 디렉토리에서 **단 하나의 명령어**로 실행합니다 (Mac / Windows 공통):

```bash
npm run dev
```

터미널에서 `[frontend]` / `[backend]` prefix로 각 서버의 로그가 구분 출력됩니다.

| 서비스       | 주소                         |
|--------------|------------------------------|
| Frontend     | http://localhost:3000        |
| Backend API  | http://localhost:4000        |
| Health Check | http://localhost:4000/health |

### 5. 테스트

```bash
yarn test:db:start   # 최초 1회 — Docker 로 테스트 전용 DB (개발 DB 와 별개)
yarn test            # 단위 + API 통합 (~15초)
yarn test:e2e        # 브라우저 E2E (Playwright)
```

모든 PR 과 main·dev push 에서 GitHub Actions 가 같은 테스트를 돌립니다. 자세한 내용과 테스트 추가 방법은 [`docs/testing.md`](docs/testing.md).

---

## 데이터베이스

### 어디에 있나

| 환경 | DB | 접속 |
|------|----|------|
| 운영 | AWS RDS PostgreSQL (`pmcs-prod-db`, 서울) | 인터넷에서 직접 접속 불가. 터널 + 조회 전용 계정 (`scripts/aws-migrate/README.md` "데이터 둘러보기") |
| dev  | dev 서버(EC2)의 PostgreSQL 컨테이너 | `yarn dev:aws-db` (`scripts/dev-box/README.md`) |
| 로컬 | Docker (`yarn db:start`) | `apps/backend/.env.development` 의 `DATABASE_URL` |

2026-10-28 까지 쓰던 Neon 은 2026-11-05 에 삭제했습니다. 마지막 덤프는 `s3://pmcs-prod-archive-887664351558/neon/` 에 있습니다.

### 데이터 확인 방법

#### 방법 1 — Prisma Studio (GUI 권장)

```bash
cd apps/backend
npx prisma studio
```

브라우저에서 `http://localhost:5555` 으로 접속하면 모든 테이블을 GUI로 확인·편집할 수 있습니다.

#### 방법 2 — DB 프로그램 (TablePlus 등)

로컬은 `localhost:5432` (`pmcs`/`pmcs`), 운영은 터널(`localhost:15432`) + 조회 전용 계정으로 접속해 쿼리를 실행합니다.

유용한 쿼리:

```sql
-- 사이트 목록
SELECT * FROM "Site";

-- 설치지점 목록
SELECT * FROM "Installation";

-- 디바이스 최신 텔레메트리
SELECT * FROM "Device";

-- 사이트별 전체 현황
SELECT
  s.name        AS site,
  i.label       AS installation,
  d.status,
  d."lastSeenAt",
  d."lastValue"
FROM "Site" s
JOIN "Installation" i ON i."siteId" = s.id
LEFT JOIN "Device" d ON d."installationId" = i.id;
```

### 데이터 스키마 구조

```
Site (고객사/현장)
  └── Installation (설치지점: 변전실 / 102동 / 전기실 등)
        └── Device (최신 텔레메트리: 전압·전류·역률·THD 등)
```

---

## 환경변수

| 파일 | 주요 항목 |
|------|-----------|
| `apps/backend/.env.development` | `DATABASE_URL` (로컬 Docker), `JWT_SECRET`, `RECEIVER_API_KEY` |
| `apps/frontend/.env.local` | `NEXT_PUBLIC_API_BASE`, `COMMAND_API_BASE` |

---

## Receiver Command Downlink (Module ON/OFF)

STM32 + Quectel LTE 장비의 다운링크 명령 제어는 아래 4개 API로 동작합니다.

### Command Lifecycle

1. 웹 UI/관리자가 `POST /receiver/commands/create`로 명령 생성 (`pending`)
2. 장비가 5초 주기로 `GET /receiver/commands?installationId=...` 폴링
3. 서버는 가장 오래된 `pending` 1건을 반환하고 `sent`로 전환
4. 장비가 `POST /receiver/commands/ack` 전송
   - `ok=true` -> `acked`
   - `ok=false` -> `failed`
5. 히스토리는 `GET /receiver/commands/history`로 조회

정책:
- 한 설치/모듈에 대해 `pending|sent` 활성 명령은 1개만 허용
- TTL(기본 120초) 지난 `pending|sent`는 `expired`로 정리
- ACK 중복 수신은 idempotent 처리 (기존 상태 그대로 응답)

### Device Authentication

아래 장비 엔드포인트는 `x-api-key: <RECEIVER_API_KEY>` 필수:
- `POST /receiver`
- `POST /receiver/faults`
- `POST /receiver/faults/critical`
- `GET /receiver/commands`
- `POST /receiver/commands/ack`

### No-Command Contract

장비 폴링 시 대기 명령이 없으면 아래 payload를 반환:

```json
{ "id": "", "module": -1, "power": "" }
```

### cURL Examples

명령 생성 (관리자 전용, ADMIN JWT 필요):

```bash
curl -X POST "http://localhost:4000/receiver/commands/create" \
  -H "Authorization: Bearer <JWT_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "installationId":"PSVG-RNDTEST5",
    "module":2,
    "power":"off",
    "requestedBy":"admin@company.com"
  }'
```

장비 폴링:

```bash
curl "http://localhost:4000/receiver/commands?installationId=PSVG-RNDTEST5" \
  -H "x-api-key: receiver-dev-key"
```

장비 ACK:

```bash
curl -X POST "http://localhost:4000/receiver/commands/ack" \
  -H "x-api-key: receiver-dev-key" \
  -H "Content-Type: application/json" \
  -d '{
    "id":"cmd_20260331_0001",
    "ok":true,
    "message":"queued"
  }'
```

히스토리 조회 (관리자 전용, ADMIN JWT 필요):

```bash
curl "http://localhost:4000/receiver/commands/history?installationId=PSVG-RNDTEST5&limit=50" \
  -H "Authorization: Bearer <JWT_TOKEN>"
```
