// MCP(Streamable HTTP, 상태 없음) + 일반 HTTP API 서버
import http from 'node:http';
import { readFileSync, statSync, createReadStream } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { DISCLAIMER, plan, roadmap, prepGuide, placesGuide, InputError, RULES } from './engine.mjs';
import { chat } from './chat.mjs';
import { searchPlaces, placesText } from './places.mjs';
import { linksFor, linksText, decodePeople, calendarEvents, icsText, PUBLIC_URL } from './links.mjs';

const PORT = Number(process.env.MCP_PORT || process.env.PORT || 8787); // 빌더 호스팅은 MCP_PORT(8000) — 플랫폼이 PORT를 넣어도 흔들리지 않게
const VERSION = '1.6.0'; // 1.6.0: 빌더 안 호스팅(Dockerfile·MCP_PORT·도구 읽기 전용 표시·LINKS 스위치)
const PAGE = readFileSync(new URL('../web/index.html', import.meta.url));
const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#2E6BF0"/><rect x="14" y="17" width="36" height="34" rx="7" fill="#fff"/><rect x="14" y="17" width="36" height="9" rx="4" fill="#CFE0FF"/><rect x="22" y="12" width="4" height="10" rx="2" fill="#fff"/><rect x="38" y="12" width="4" height="10" rx="2" fill="#fff"/><path d="M23 38l6 6 12-13" fill="none" stroke="#2E6BF0" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const MANIFEST = { name: '올해 검진·접종 챙기기', short_name: '올해 검진', start_url: '/', display: 'standalone', background_color: '#F2F4F6', theme_color: '#2E6BF0', lang: 'ko', icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }] };
const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-cache',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; font-src https://cdn.jsdelivr.net; img-src 'self' data: blob:; connect-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

// 시연 영상(공모전 제출 링크) — /video 보기 화면, /video.mp4 파일(구간 요청 지원: 아이폰 사파리·건너뛰기)
const VIDEO_FILE = new URL('../web/media/demo.mp4', import.meta.url);
const VIDEO_PAGE = `<!doctype html><html lang=ko><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>시연 영상 — 올해 검진·접종 챙기기</title>
<style>*{box-sizing:border-box}body{margin:0;background:#f6f8f9;color:#1f2937;font-family:-apple-system,'Apple SD Gothic Neo','Noto Sans KR',sans-serif;word-break:keep-all}
main{max-width:1080px;margin:0 auto;padding:28px 16px 40px}h1{font-size:clamp(22px,4vw,32px);margin:0 0 6px}p{margin:6px 0;line-height:1.6;color:#4b5563}
video{width:100%;aspect-ratio:16/9;background:#111827;border-radius:14px;margin:18px 0 12px;display:block}a{color:#3f7268;font-weight:600}code{word-break:break-all;font-size:.9em}</style></head>
<body><main><h1>올해 검진·접종 챙기기 — 시연 영상</h1><p>2026 비 마이 에이전트 출품작(팀 망고). 출생연도와 성별만 말하면 올해 받을 국가건강검진·6대 암검진·무료 예방접종을 근거와 함께 알려 주는 MCP 에이전트입니다.</p>
<video controls playsinline preload=metadata poster="/video.jpg" src="/video.mp4"></video>
<p>직접 써 보기: <a href="/">웹 화면</a> · MCP 주소 <code>${PUBLIC_URL.replace(/\/$/, '')}/mcp</code></p></main></body></html>`;

function sendVideo(req, res) {
  let st;
  try { st = statSync(VIDEO_FILE); } catch { return send(res, 404, { error: '영상이 아직 없습니다.' }); }
  const etag = `"${st.size}-${Math.floor(st.mtimeMs)}"`;
  const head = { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'cache-control': 'no-cache', etag };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, head); return res.end(); }
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    let a = m[1] ? Number(m[1]) : st.size - Number(m[2]);
    let b = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
    if (a < 0) a = 0;
    if (a > b || a >= st.size) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { ...head, 'content-range': `bytes ${a}-${b}/${st.size}`, 'content-length': b - a + 1 });
    if (req.method === 'HEAD') return res.end();
    return createReadStream(VIDEO_FILE, { start: a, end: b }).pipe(res);
  }
  res.writeHead(200, { ...head, 'content-length': st.size });
  if (req.method === 'HEAD') return res.end();
  createReadStream(VIDEO_FILE).pipe(res);
}

const personShape = {
  birthYear: z.number().int().optional().describe('출생연도(예: 1970). birthDate가 있으면 생략'),
  birthDate: z.string().optional().describe('생년월일 YYYY-MM-DD(월만 알면 YYYY-MM-01). 개월 수로 판정이 갈리는 어린이(독감 등)에게 쓰고, 그 밖에는 출생연도만으로 결과가 같다'),
  sex: z.string().optional().describe('M=남성, F=여성. 아들·아빠·남편·할아버지(남), 딸·엄마·아내·할머니(여)처럼 관계말로 분명하면 묻지 않고 넣는다'),
  coverage: z.enum(['health', 'medical_aid']).optional().describe('health=건강보험(기본), medical_aid=의료급여'),
  nonOfficeWorker: z.boolean().optional().describe('사무직이 아닌 직장가입자(현장직 등)면 true — 일반검진 매년'),
  currentSmoker: z.boolean().optional().describe('현재 흡연자 여부(폐암검진 판정)'),
  packYears: z.number().optional().describe('흡연 갑년. 직접 곱하지 말고 packsPerDay·smokingYears를 넣으면 서버가 계산한다'),
  packsPerDay: z.number().optional().describe('하루 평균 몇 갑(반 갑=0.5). smokingYears와 함께'),
  smokingYears: z.number().optional().describe('담배를 피운 햇수(packsPerDay와 함께)'),
  liverHighRisk: z.boolean().optional().describe('간경변증·B형간염 항원 양성·C형간염 항체 양성·만성 B/C형 간질환이면 true'),
  colonoscopyYear: z.number().int().optional().describe('가장 최근 대장내시경을 받은 연도(5년째 되는 해의 전년도까지 대장암검진 면제)'),
  colonoscopyWithin5y: z.boolean().optional().describe('연도를 모를 때만: 최근 5년 안에 대장내시경을 받았으면 true(조건부로 판정)'),
  lungScreenedBefore: z.boolean().optional().describe('예전에 국가 폐암검진을 받은 적이 있으면 true(금연자 판정)'),
  yearsSinceQuit: z.number().int().optional().describe('담배를 끊은 지 몇 년인지(금연자 폐암검진 판정)'),
  careFacility: z.boolean().optional().describe('요양병원·요양시설 등 감염취약시설 입원·입소자면 true(코로나19 무료)'),
  lowPremium: z.boolean().optional().describe('건강보험료 하위 50%(암검진 본인부담 면제)면 true'),
  pregnant: z.boolean().optional().describe('임신 중이면 true(독감 무료)'),
  immunocompromised: z.boolean().optional().describe('면역저하자면 true(코로나19 무료)'),
  today: z.string().optional().describe('기준일 YYYY-MM-DD(시험용). 생략하면 오늘'),
};

// 다섯 도구 모두 규칙·공공데이터를 읽기만 하는 조회 — 저장·전송·삭제 없음(빌더 도구 안전성 검사용 표시)
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
// 답 끝의 결과 화면·캘린더 링크(플랫폼 밖 웹 화면으로 이어짐). 빌더 환경 변수 LINKS=off면 링크를 붙이지 않는다.
const LINKS_ON = process.env.LINKS !== 'off';
const LINK_TIP = LINKS_ON ? '결과 끝의 「결과 화면」·「캘린더에 넣기」 링크 두 개를 그대로 건네고, 구글 캘린더 링크는 사용자가 구글 캘린더를 쓴다고 할 때만 건넨다. ' : '';

function buildMcp() {
  const server = new McpServer({ name: 'checkup-agent', version: VERSION });

  server.registerTool(
    'plan_my_checkups',
    {
      title: '올해 내 검진·접종 확인',
      description:
        `출생연도와 성별로 ${RULES.year}년 국가 일반건강검진(나이별 추가 검사 포함), 6대 암검진(위·대장·간·유방·자궁경부·폐), ${RULES.vaccines.season} 무료 예방접종(독감·코로나19·폐렴구균·HPV) 대상 여부와 마감까지 남은 날을 법령·고시 기준으로 판정한다. ` +
        '결과의 summary를 바탕으로 답하고, 판정과 이유(reason)를 임의로 바꾸거나 스스로 계산하지 않는다. ' +
        '암검진의 「(조건부)」(간암 간질환, 폐암 흡연)만 사용자에게 한 번에 묶어 묻고 답을 넣어 다시 부른다. 일반검진의 「해당되면 포함」 항목과 「내년 대상(고위험군이면)」은 묻지 않고 그대로 전한다. 흡연은 하루 갑 수·햇수를 packsPerDay·smokingYears로 넣는다. ' +
        LINK_TIP + '답에 그림문자(이모지)는 쓰지 않는다 — 빌더 등 일부 화면에서 □로 깨진다.',
      inputSchema: personShape,
      annotations: READ_ONLY,
    },
    async (args) => {
      try {
        const r = plan(args);
        const links = LINKS_ON ? linksFor([args], args.today) : null;
        return { content: [{ type: 'text', text: r.summary + (links ? '\n\n' + linksText(links) : '') + '\n\n' + r.disclaimer }], structuredContent: { ...r, ...(links ? { links } : {}) } };
      } catch (e) {
        if (e instanceof InputError) return { isError: true, content: [{ type: 'text', text: `입력 확인 필요: ${e.message}` }] };
        throw e;
      }
    }
  );

  server.registerTool(
    'plan_family',
    {
      title: '가족 검진·접종 한 번에 확인',
      description: '가족 여러 명(최대 8명)을 한 번에 판정하고, 올해 할 일 목록을 사람별로 묶어 돌려준다. 각 사람은 plan_my_checkups와 같은 항목을 받고 label(예: 어머니)을 붙일 수 있다. 「3월생」처럼 월을 말하면 birthDate(YYYY-MM-01)로 넘긴다. ' + (LINKS_ON ? '가족 모두의 마감·접종 일정을 넣는 「캘린더에 넣기」 링크와 가족에게 보낼 「결과 화면」 링크를 답 끝에 그대로 건넨다(구글 캘린더 링크는 원할 때만). ' : '') + '답에 그림문자(이모지)는 쓰지 않는다 — 빌더 등 일부 화면에서 □로 깨진다. 사람마다 조건부 질문은 plan_my_checkups와 같은 규칙으로 묶어 묻는다. 대화에서 가족을 더하면 앞서 말한 사람까지 모두 다시 넣어 부른다(서버는 대화를 기억하지 않음).',
      inputSchema: { people: z.array(z.object({ label: z.string().max(20).optional(), ...personShape })).min(1).max(8) },
      annotations: READ_ONLY,
    },
    async ({ people }) => {
      try {
        // 한 사람의 정보가 모자라도 나머지는 판정하고, 그 사람만 되물을 거리로 돌려준다.
        const errors = [], results = [], okPeople = [];
        people.forEach(({ label, ...p }, i) => {
          const lb = label || `${i + 1}번째`;
          try { results.push({ label: lb, ...plan(p) }); okPeople.push({ ...p, label: lb }); } catch (e) { if (!(e instanceof InputError)) throw e; errors.push({ label: lb, error: e.message }); }
        });
        if (!results.length) throw new InputError(errors.map((x) => `${x.label}: ${x.error}`).join(' / '));
        const todo = results.flatMap((r) => [
          ...(r.general.eligible ? [`${r.label}: 일반건강검진`] : []),
          ...r.cancer.filter((c) => c.status === 'eligible').map((c) => `${r.label}: ${c.name} 검진`),
          ...r.vaccines.filter((v) => v.status === 'eligible').map((v) => `${r.label}: ${v.name} 접종${v.period ? `(~${v.period.split(' ~ ')[1]})` : ''}`),
        ]);
        const text = `[우리 가족 올해 할 일 ${todo.length}건]\n${todo.map((t) => '• ' + t).join('\n') || '없음'}\n\n` +
          results.map((r) => `── ${r.label} ──\n${r.summary}`).join('\n\n') +
          (errors.length ? `\n\n[판정하지 못한 사람 — 사용자에게 물어본 뒤 다시 부르기]\n${errors.map((x) => `• ${x.label}: ${x.error}`).join('\n')}` : '');
        const links = LINKS_ON ? linksFor(okPeople, okPeople[0].today) : null;
        return { content: [{ type: 'text', text: text + (links ? '\n\n' + linksText(links) : '') + '\n\n' + results[0].disclaimer }], structuredContent: { todo, results, ...(links ? { links } : {}), ...(errors.length ? { errors } : {}) } };
      } catch (e) {
        if (e instanceof InputError) return { isError: true, content: [{ type: 'text', text: `입력 확인 필요: ${e.message}` }] };
        throw e;
      }
    }
  );

  server.registerTool(
    'plan_roadmap',
    {
      title: '앞으로 몇 년 검진 일정',
      description: `올해부터 앞으로 몇 년(기본 5년) 동안 해마다 받을 일반건강검진·나이별 추가 검사·암검진을 보여준다. ${RULES.year}년 규칙을 그대로 늘여 본 추정이므로 결과의 note를 함께 전한다.`,
      inputSchema: { ...personShape, years: z.number().int().min(1).max(10).optional().describe('몇 년 뒤까지(기본 5)') },
      annotations: READ_ONLY,
    },
    async ({ years, ...p }) => {
      try {
        const r = roadmap(p, years);
        const text = r.years.map((y) => `${y.year}년(${y.age}세)${y.estimated ? '·추정' : ''}: ` +
          [y.general === 'yes' ? '일반검진' + (y.extras.length ? `(+${y.extras.join(', ')})` : '') : y.general === 'check' ? '생애전환기검진 확인' : null,
           ...y.cancer.map((c) => c + '검진'), ...y.vaccines].filter(Boolean).join(' · ') + (y.cancerIfRisk.length ? ` / 고위험군이면 ${y.cancerIfRisk.join('·')}` : '')).join('\n') + '\n\n' + r.note + '\n' + DISCLAIMER;
        return { content: [{ type: 'text', text }], structuredContent: r };
      } catch (e) {
        if (e instanceof InputError) return { isError: true, content: [{ type: 'text', text: `입력 확인 필요: ${e.message}` }] };
        throw e;
      }
    }
  );

  server.registerTool(
    'prep_guide',
    {
      title: '검진 준비물·주의사항',
      description: '검진 전 준비(신분증, 공복 시간, 폐기능·위내시경·대장암 검사 주의)를 고시 근거와 함께 알려준다. items에 plan_my_checkups 결과의 항목 이름을 넣으면 해당 항목만 추린다.',
      inputSchema: { items: z.array(z.string()).optional().describe('항목 이름 목록. 알아듣는 말: 폐기능, 위암·위내시경, 대장암·분변잠혈, 혈액검사·공복. 비우면 전체') },
      annotations: READ_ONLY,
    },
    async ({ items }) => {
      const g = prepGuide(items || []);
      const miss = g.unmatched.length ? `「${g.unmatched.join('」「')}」에 대한 따로 정리된 준비 안내는 없어 공통 안내만 드립니다. 그 검사의 금식·복용약은 예약한 검진기관 안내를 따르세요.\n` : '';
      const text = miss + g.map((x) => `• [${x.when}] ${x.text} (근거 ${x.src}: ${RULES.sources[x.src].title})`).join('\n');
      return { content: [{ type: 'text', text }], structuredContent: { guide: [...g], unmatched: g.unmatched } };
    }
  );

  server.registerTool(
    'find_places',
    {
      title: '검진기관 찾기',
      description: '시·군·구와 검진 종류로 실제 건강검진기관(이름·전화·주소)을 찾는다. 자료는 국민건강보험공단 검진기관 목록과 심평원 주소·전화(공공데이터). ' +
        '지역이 없거나 「중구」처럼 여러 곳에 있으면 결과의 message대로 되묻는다. 결과 끝의 자료 기준일과 「가기 전에 전화로 확인」 안내를 함께 전한다. 예방접종 기관은 예방접종도우미 경로를 안내한다.',
      inputSchema: {
        region: z.string().optional().describe('지역(예: 서울 마포구, 수원시 영통구, 부산 중구, 세종)'),
        items: z.array(z.string()).optional().describe('검진 종류(예: ["대장암"], ["위암","유방암"]). 없으면 일반건강검진'),
        limit: z.number().int().min(1).max(20).optional().describe('몇 곳까지(기본 8)'),
      },
      annotations: READ_ONLY,
    },
    async ({ region, items, limit }) => {
      const r = searchPlaces({ region, items, limit });
      const g = placesGuide(region);
      const text = r.need ? `${r.message}\n(이 문장 그대로 사용자에게 되묻고, 답을 region에 더해 다시 부른다.)` : placesText(r) + `\n\n예방접종: ${g.vaccine.how} (${g.vaccine.url})\n문의: 국민건강보험공단 ${g.checkup.phone}`;
      return { content: [{ type: 'text', text }], structuredContent: { ...r, official: g } };
    }
  );
  return server;
}

// ---------- 간단한 요청 제한(같은 주소 1분 120회) ----------
const hits = new Map();
// 빌더(에이전트 플랫폼)는 여러 사용자의 호출이 같은 서버 IP에서 오므로 /mcp 한도를 크게 둔다.
const LIMIT = Number(process.env.RATE_LIMIT || 600);
const MCP_LIMIT = Number(process.env.MCP_RATE_LIMIT || 3000);
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some((t) => now - t < 60000)) hits.delete(k); }, 60000).unref();
function limited(ip, kind) {
  const now = Date.now(), key = kind + '|' + ip;
  const arr = (hits.get(key) || []).filter((t) => now - t < 60000);
  if (arr.length < 5000) arr.push(now);
  hits.set(key, arr);
  return arr.length > (kind === 'mcp' ? MCP_LIMIT : LIMIT);
}

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'content-type': type, 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body, null, 2));
}

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 100_000) throw new InputError('요청이 너무 큽니다.');
  }
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new InputError('JSON 형식이 아닙니다.'); }
}

const httpServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
  try {
    if (req.method === 'OPTIONS') return send(res, 204, '');
    if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname === '/video.mp4') return sendVideo(req, res);
    if (req.method === 'GET' && url.pathname === '/video.jpg') { try { const j = readFileSync(new URL('../web/media/poster.jpg', import.meta.url)); res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-cache' }); return res.end(j); } catch { return send(res, 404, {}); } }
    if (req.method === 'GET' && (url.pathname === '/video' || url.pathname === '/video/')) { res.writeHead(200, PAGE_HEADERS); return res.end(VIDEO_PAGE); }
    const isStatic = req.method === 'GET' && ['/', '/index.html', '/icon.svg', '/manifest.webmanifest', '/health'].includes(url.pathname);
    if (!isStatic && limited(ip, url.pathname === '/mcp' ? 'mcp' : 'api')) return send(res, 429, { error: '요청이 너무 많습니다. 잠시 뒤 다시 시도하세요.' });

    if (url.pathname === '/mcp') {
      if (req.method !== 'POST') return send(res, 405, { jsonrpc: '2.0', error: { code: -32000, message: 'POST만 지원합니다(상태 없는 서버).' }, id: null });
      const body = await readJson(req);
      // 진단: 거절된 MCP 요청의 형태만 기록(내용·개인 정보는 남기지 않음)
      res.on('finish', () => {
        if (res.statusCode < 400) return;
        const m = Array.isArray(body) ? body.map((x) => x?.method).join(',') : body?.method;
        const h = req.headers;
        console.log(`mcp ${res.statusCode} method=${m ?? '-'} pv=${h['mcp-protocol-version'] ?? '-'} sid=${h['mcp-session-id'] ? 'y' : 'n'} accept=${h.accept ?? '-'} ct=${h['content-type'] ?? '-'} ua=${h['user-agent'] ?? '-'}`);
      });
      const server = buildMcp();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { transport.close(); server.close(); });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
      return;
    }

    if (url.pathname === '/api/plan' && req.method === 'POST') return send(res, 200, plan(await readJson(req)));
    if (url.pathname === '/api/plan' && req.method === 'GET') {
      const q = Object.fromEntries(url.searchParams);
      for (const k of ['birthYear', 'packYears', 'packsPerDay', 'smokingYears', 'yearsSinceQuit', 'colonoscopyYear']) if (q[k] !== undefined) q[k] = Number(q[k]);
      for (const k of ['nonOfficeWorker', 'currentSmoker', 'liverHighRisk', 'colonoscopyWithin5y', 'lowPremium', 'pregnant', 'immunocompromised', 'lungScreenedBefore', 'careFacility'])
        if (q[k] !== undefined) q[k] = q[k] === 'true';
      return send(res, 200, plan(q));
    }
    if (url.pathname === '/api/roadmap' && req.method === 'POST') { const b = await readJson(req); return send(res, 200, roadmap(b, b.years)); }
    if (url.pathname === '/api/chat' && req.method === 'POST') return send(res, 200, chat(await readJson(req)));
    if (url.pathname === '/api/batch' && req.method === 'POST') {
      // 화면을 처음 열 때 가족 전원을 한 번에 판정(사람마다 두 번 부르던 병목 제거)
      const b = await readJson(req);
      const people = Array.isArray(b.people) ? b.people.slice(0, 8) : [];
      return send(res, 200, { results: people.map((p) => { try { return { result: plan(p), road: roadmap(p, 5) }; } catch (e) { return { error: e.message }; } }) });
    }
    if (url.pathname === '/ics' && req.method === 'GET') {
      const people = decodePeople(url.searchParams.get('p'));
      if (!people.length) return send(res, 400, { error: '사람 정보가 없습니다.' });
      const ev = calendarEvents(people);
      res.writeHead(200, { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': `attachment; filename="checkup-${RULES.year}.ics"; filename*=UTF-8''${encodeURIComponent('올해검진_일정.ics')}`, 'cache-control': 'no-store' });
      return res.end(icsText(ev));
    }
    if (url.pathname === '/manifest.webmanifest') return send(res, 200, MANIFEST, 'application/manifest+json');
    if (url.pathname === '/icon.svg') { res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=86400' }); return res.end(ICON); }
    if (url.pathname === '/api/prep') return send(res, 200, { guide: prepGuide(url.searchParams.getAll('item')) });
    if (url.pathname === '/api/places') { const region = url.searchParams.get('region'); return send(res, 200, region ? { ...searchPlaces({ region, items: url.searchParams.getAll('item'), limit: Number(url.searchParams.get('limit')) || 8 }), official: placesGuide(region) } : placesGuide()); }
    if (url.pathname === '/api/rules') return send(res, 200, RULES);
    if (url.pathname === '/health') return send(res, 200, { ok: true, version: VERSION, ruleYear: RULES.year, rulesVerifiedAt: RULES.verifiedAt });
    if (url.pathname === '/' || url.pathname === '/index.html') { res.writeHead(200, PAGE_HEADERS); return res.end(PAGE); }
    if (url.pathname === '/api') return send(res, 200, { name: '올해 검진·접종 챙기기', mcp: '/mcp', api: ['/api/chat', '/api/batch', '/api/plan', '/api/roadmap', '/api/prep', '/api/places', '/api/rules'], health: '/health' });
    return send(res, 404, { error: '없는 경로입니다.' });
  } catch (e) {
    if (e instanceof InputError) return send(res, 400, { error: e.message });
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: '서버 오류' });
  }
});

httpServer.listen(PORT, process.env.HOST || '127.0.0.1', () => console.log(`checkup-agent ${VERSION} on :${PORT} (rules ${RULES.year}, verified ${RULES.verifiedAt})`));
