# AWS ECS 용 프론트엔드 이미지 (dev 서버·운영 공통).
# 빌드 컨텍스트는 저장소 루트 (같은 폴더의 Dockerfile.dockerignore 가 적용됨):
#   docker build -f apps/frontend/Dockerfile .
#
# 환경별 값은 이미지에 굽지 않는다 — 같은 이미지를 dev·prod 에 그대로 쓰고,
# API_BASE_INTERNAL · AUTH_JWT_SECRET · TRUSTED_PROXY_HOPS 는 ECS 작업 정의에서 넣는다.

FROM node:22.23.4-trixie-slim AS build
WORKDIR /app

COPY package.json yarn.lock ./
COPY apps/frontend/package.json apps/frontend/
COPY apps/backend/package.json apps/backend/

# 백엔드 postinstall(prisma generate)은 프론트 빌드에 필요 없으므로 스크립트를 건너뛴다.
RUN yarn install --frozen-lockfile --ignore-scripts

COPY apps/frontend/ apps/frontend/

ENV NEXT_OUTPUT=standalone \
    NEXT_TELEMETRY_DISABLED=1 \
    NEXT_PUBLIC_WS_URL=/ws
# CSP 차단 모드. 위반을 확인해야 할 때만 --build-arg NEXT_CSP_ENFORCE=false 로 보고 전용으로 되돌린다.
ARG NEXT_CSP_ENFORCE=true
ENV NEXT_CSP_ENFORCE=$NEXT_CSP_ENFORCE

RUN yarn workspace @pmcs/frontend build

FROM node:22.23.4-trixie-slim
WORKDIR /app

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

# Perl 은 쓰지 않으므로 지운다. Debian 필수 패키지라 강제 옵션이 필요하다.
# (CVE-2026-151128·151129: Debian 수정판이 없어 배포 전 취약점 확인에서 막힘)
RUN dpkg --purge --force-remove-essential --force-depends perl-base

COPY --from=build --chown=node:node /app/apps/frontend/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/frontend/.next/static ./apps/frontend/.next/static
COPY --from=build --chown=node:node /app/apps/frontend/public ./apps/frontend/public

USER node
EXPOSE 3000
CMD ["node", "apps/frontend/server.js"]
