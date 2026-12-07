// 실제 MCP 클라이언트로 서버를 띄워 시험
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const PORT = 18000 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;
let proc, client;

before(async () => {
  proc = spawn(process.execPath, ['src/server.mjs'], { env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' }, stdio: 'pipe' });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(BASE + '/health')).ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(BASE + '/mcp')));
});
after(async () => { await client?.close(); proc?.kill(); });

test('도구 5개가 보인다', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['find_places', 'plan_family', 'plan_my_checkups', 'plan_roadmap', 'prep_guide']);
});

test('plan_my_checkups — T1과 같은 결과', async () => {
  const r = await client.callTool({ name: 'plan_my_checkups', arguments: { birthYear: 1970, sex: 'F', today: '2026-12-01' } });
  assert.ok(!r.isError);
  assert.match(r.content[0].text, /C형간염 항체/);
  assert.deepEqual(r.structuredContent.cancer.filter((c) => c.status === 'eligible').map((c) => c.name), ['위암', '대장암', '유방암', '자궁경부암']);
});

test('plan_family — 가족 할 일 묶음', async () => {
  const r = await client.callTool({ name: 'plan_family', arguments: { people: [
    { label: '어머니', birthYear: 1960, sex: 'F', today: '2026-12-01' },
    { label: '아들', birthDate: '2014-03-10', sex: 'M', today: '2026-12-01' },
  ] } });
  assert.ok(!r.isError);
  assert.ok(r.structuredContent.todo.includes('어머니: 일반건강검진'));
  assert.ok(r.structuredContent.todo.some((t) => t.startsWith('아들: 사람유두종바이러스(HPV)')));
});

test('plan_family — 한 사람 정보가 모자라도 나머지는 판정하고 되물을 거리를 준다', async () => {
  const r = await client.callTool({ name: 'plan_family', arguments: { people: [
    { label: '어머니', birthYear: 1958, sex: 'F', today: '2026-12-07' },
    { label: '할머니', birthYear: 1935, today: '2026-12-07' },
  ] } });
  assert.ok(!r.isError);
  assert.equal(r.structuredContent.results.length, 1);
  assert.equal(r.structuredContent.errors[0].label, '할머니');
  assert.match(r.content[0].text, /판정하지 못한 사람[\s\S]*할머니: 성별/);
  const r2 = await client.callTool({ name: 'plan_family', arguments: { people: [{ label: '할머니', birthYear: 1935 }] } });
  assert.ok(r2.isError);
});

test('잘못된 입력은 오류 표시(서버는 살아 있음)', async () => {
  const r = await client.callTool({ name: 'plan_my_checkups', arguments: { birthYear: 3000, sex: 'F' } });
  assert.equal(r.isError, true);
  assert.ok((await fetch(BASE + '/health')).ok);
});

test('웹 페이지와 HTTP API', async () => {
  const page = await fetch(BASE + '/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(await page.text(), /올해 검진·접종 챙기기/);
  const bad = await fetch(BASE + '/api/plan', { method: 'POST', body: '{bad', headers: { 'content-type': 'application/json' } });
  assert.equal(bad.status, 400);
  const ok = await (await fetch(BASE + '/api/plan?birthYear=1986&sex=M&today=2026-12-01')).json();
  assert.equal(ok.general.eligible, true);
});

test('plan_roadmap — 짝수년생은 2년마다, 60세 골밀도', async () => {
  const r = await client.callTool({ name: 'plan_roadmap', arguments: { birthYear: 1970, sex: 'F' } });
  assert.ok(!r.isError);
  const y = r.structuredContent.years;
  assert.deepEqual(y.map((x) => x.general), ['yes', 'off', 'yes', 'off', 'yes', 'off']);
  assert.ok(y.find((x) => x.year === 2030).extras.includes('골밀도'));
  assert.match(r.content[0].text, /추정/);
});

test('웹 부가 경로 — 아이콘·매니페스트·일정 API', async () => {
  assert.equal((await fetch(BASE + '/icon.svg')).headers.get('content-type'), 'image/svg+xml');
  assert.equal((await (await fetch(BASE + '/manifest.webmanifest')).json()).short_name, '올해 검진');
  const r = await (await fetch(BASE + '/api/roadmap', { method: 'POST', body: JSON.stringify({ birthYear: 1961, sex: 'M', years: 3 }) })).json();
  assert.equal(r.years.length, 4);
});

test('웹 대화 API — 문장을 알아듣고 같은 엔진으로 판정', async () => {
  const r = await (await fetch(BASE + '/api/chat', { method: 'POST', body: JSON.stringify({ text: '엄마 58년생, 아빠 55년생', today: '2026-12-01' }) })).json();
  assert.equal(r.ctx.people.length, 2);
  assert.match(r.messages[0].text, /가족 2명/);
  const bad = await fetch(BASE + '/api/chat', { method: 'POST', body: JSON.stringify({ text: '' }) });
  assert.equal(bad.status, 400);
});

test('행동 링크 — 판정 결과에 캘린더·결과 화면 링크가 붙고, 링크가 실제로 열린다', async () => {
  const r = await client.callTool({ name: 'plan_family', arguments: { people: [{ label: '어머니', birthYear: 1958, sex: 'F', today: '2026-12-01' }, { label: '아버지', birthYear: 1955, sex: 'M', today: '2026-12-01' }] } });
  const l = r.structuredContent.links;
  assert.match(r.content[0].text, /캘린더에 넣기/);
  assert.match(l.web, /#p=/);
  assert.match(l.googleCalendar, /^https:\/\/calendar\.google\.com\//);
  assert.ok(l.events.some((e) => e.date === '2026-12-31' && /어머니/.test(e.title)));
  const ics = await fetch(BASE + '/ics?' + l.calendar.split('?')[1]);
  assert.equal(ics.headers.get('content-type'), 'text/calendar; charset=utf-8');
  const body = await ics.text();
  assert.match(body, /BEGIN:VCALENDAR[\s\S]*DTSTART;VALUE=DATE:20261231[\s\S]*TRIGGER:-P7D/);
  assert.match(body, /아버지 인플루엔자\(독감\) 무료접종 마감/);
  assert.equal((await fetch(BASE + '/ics?p=zz')).status, 400);
});

test('묶음 판정 API — 가족 전원을 한 번에', async () => {
  const r = await (await fetch(BASE + '/api/batch', { method: 'POST', body: JSON.stringify({ people: [{ birthYear: 1970, sex: 'F' }, { birthYear: 3000, sex: 'M' }] }) })).json();
  assert.equal(r.results[0].result.person.age, 56);
  assert.equal(r.results[0].road.years.length, 6);
  assert.match(r.results[1].error, /출생연도/);
});

test('요청 제한 — 웹 API를 많이 불러도 MCP는 따로 센다', async () => {
  const many = await Promise.all(Array.from({ length: 30 }, () => fetch(BASE + '/api/places').then((x) => x.status)));
  assert.ok(many.every((s) => s === 200));
  const t = await client.listTools();
  assert.equal(t.tools.length, 5);
});

test('find_places — 실제 기관 목록(전화·주소), 모호한 지역은 되묻기', async () => {
  const r = await client.callTool({ name: 'find_places', arguments: { region: '수원시 영통구', items: ['위암'], limit: 3 } });
  assert.equal(r.structuredContent.found, true);
  assert.equal(r.structuredContent.places.length, 3);
  assert.ok(r.structuredContent.places.every((p) => p.kinds.includes('위암')));
  assert.match(r.content[0].text, /☎/);
  const amb = await client.callTool({ name: 'find_places', arguments: { region: '중구' } });
  assert.equal(amb.structuredContent.need, 'sido');
  const api = await (await fetch(BASE + '/api/places?region=' + encodeURIComponent('세종') + '&item=대장암')).json();
  assert.ok(api.total > 0);
});
