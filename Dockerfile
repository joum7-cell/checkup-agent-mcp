# 올해 검진·접종 챙기기 — 판정 MCP 서버(빌더 「MCP Server 배포 → Git 소스 빌드」용)
# 컨테이너 포트 8000, MCP 주소 /mcp, 상태 확인 /health. 실행 중 파일을 쓰지 않아 읽기 전용 디스크에서도 뜬다.
FROM node:22-alpine

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    MCP_PORT=8000 \
    TZ=Asia/Seoul

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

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
