# 올해 검진·접종 챙기기 — 판정 MCP 서버(빌더 「MCP Server 배포 → Git 소스 빌드」용)
# 컨테이너 포트 8000, MCP 주소 /mcp, 상태 확인 /health. 실행 중 파일을 쓰지 않아 읽기 전용 디스크에서도 뜬다.
# 기본 이미지는 취약점 검사한 판으로 고정(node:22-alpine, amd64·arm64 묶음)
ARG NODE_IMAGE=node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694

# 1단계: 패키지 설치(npm은 여기서만 쓴다)
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# 2단계: 실행 이미지 — node만 남기고 npm·npx·corepack·yarn을 지운다
# (빌더 취약점 검사에서 걸린 cross-spawn 7.0.6 등은 모두 npm 안에 딸린 것이라 실행에는 필요 없다)
FROM ${NODE_IMAGE}
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    MCP_PORT=8000 \
    TZ=Asia/Seoul

WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
# 판정에 필요한 것만: 서버 코드, 2026년 규칙, 검진기관 공공데이터, 웹 화면 한 장
COPY src ./src
COPY rules ./rules
COPY data/places.json ./data/places.json
COPY web/index.html ./web/index.html

# root가 아닌 사용자로 실행
USER node
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD wget -qO- http://127.0.0.1:8000/health >/dev/null || exit 1
CMD ["node", "src/server.mjs"]
