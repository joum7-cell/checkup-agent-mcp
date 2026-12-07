// 웹 대화창 — 기획서 시나리오를 사람이 말하듯 쓴 문장으로 넣어도 같은 판정이 나오는지
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { plan, InputError } from '../src/engine.mjs';
import { chat, understand } from '../src/chat.mjs';

const scenarios = JSON.parse(readFileSync(new URL('./scenarios.json', import.meta.url), 'utf8'));
const phrases = JSON.parse(readFileSync(new URL('./chat_phrases.json', import.meta.url), 'utf8'));
const KEYS = (p) => Object.fromEntries(Object.entries(p).filter(([k]) => !['rel', 'label', 'today'].includes(k)));
const names = (r) => r.cancer.filter((c) => c.status === 'eligible').map((c) => c.name);
const T = '2026-12-01';

// 여러 차례 대화를 이어 간다.
function talk(...turns) {
  let ctx = {}; const out = [];
  for (const text of turns) { const r = chat({ text, ctx, today: T }); ctx = r.ctx; out.push(r); }
  return { out, ctx, last: out[out.length - 1], all: out.flatMap((r) => r.messages.map((m) => m.text)).join('\n') };
}

for (const s of scenarios) {
  test(`대화 ${s.id}: 「${phrases[s.id]}」`, () => {
    const today = s.input.today;
    const r = chat({ text: phrases[s.id], today });
    assert.equal(r.ctx.people.length, 1, '한 사람으로 알아들어야 함');
    const { today: _t, ...want } = s.input;
    assert.deepEqual(KEYS(r.ctx.people[0]), want);
    assert.deepEqual(names(plan({ ...r.ctx.people[0], today })), names(plan(s.input)));
    assert.match(r.messages[0].text, /1577-1000/);
  });
}

test('가족 여러 명을 한 문장에서 나눈다', () => {
  const u = understand('엄마 58년생이고 아빠는 55년생인데 담배 하루 한갑씩 40년 폈어');
  assert.equal(u.people.length, 2);
  assert.deepEqual(KEYS(u.people[0]), { birthYear: 1958, sex: 'F' });
  assert.deepEqual(KEYS(u.people[1]), { birthYear: 1955, sex: 'M', currentSmoker: true, packYears: 40 });
  const u2 = understand('엄마 1958년생, 아빠 1955년생, 아들 2014년 3월생');
  assert.deepEqual(u2.people.map((p) => [p.rel, p.birthYear, p.sex]), [['어머니', 1958, 'F'], ['아버지', 1955, 'M'], ['아들', 2014, 'M']]);
  const { last } = talk('엄마 1958년생, 아빠 1955년생, 아들 2014년 3월생');
  assert.match(last.messages[0].text, /가족 3명/);
});

test('B형간염의 「형」을 가족으로 읽지 않는다', () => {
  const u = understand('70년생 남자, B형간염 보균자예요');
  assert.equal(u.people.length, 1);
  assert.equal(u.people[0].liverHighRisk, true);
});

test('조건부 항목은 하나씩 묻고, 답을 넣어 다시 판정한다', () => {
  const t = talk('1970년생 여자', '없어요', '안 피워요');
  assert.equal(t.out[0].ctx.pending.need, 'liver');
  assert.equal(t.out[1].ctx.people[0].liverHighRisk, false);
  assert.equal(t.out[1].ctx.pending.need, 'smoke');
  assert.equal(t.ctx.people[0].currentSmoker, false);
  assert.equal(t.ctx.pending, null);
  const r = plan({ ...t.ctx.people[0], today: T });
  assert.deepEqual(r.cancer.filter((c) => c.status === 'conditional').map((c) => c.name), []);
});

test('흡연 답: 피운다 → 갑년을 묻고 → 폐암 판정', () => {
  const t = talk('61년생 남자', '없어요', '지금 피워요', '하루 한 갑, 35년');
  assert.equal(t.ctx.people[0].packYears, 35);
  assert.equal(t.ctx.people[0].currentSmoker, true);
  assert.equal(plan({ ...t.ctx.people[0], today: T }).cancer.find((c) => c.id === 'lung').status, 'next_year');
});

test('모른다고 하면 다시 묻지 않고 「확인 필요」로 둔다', () => {
  const t = talk('1970년생 여자', '잘 몰라요');
  assert.match(t.all, /확인 필요/);
  assert.equal(t.ctx.people[0].liverHighRisk, undefined);
  assert.notEqual(t.ctx.pending?.need, 'liver');
});

test('되묻는 중에 다른 질문을 해도 답으로 잘못 읽지 않는다', () => {
  const t = talk('엄마 58년생', '어디서 받아?');
  assert.equal(t.ctx.people[0].liverHighRisk, undefined);
  assert.match(t.last.messages[0].text, /어느 시·군·구/);
});

test('나이만 말하면 출생연도를 되묻는다', () => {
  const t = talk('56세 남자');
  assert.equal(t.ctx.people.length, 0);
  assert.deepEqual(t.last.messages[0].chips.map((c) => c.label), ['1970년생', '1969년생']);
  const t2 = talk('56세 남자', '1970년생');
  assert.deepEqual(KEYS(t2.ctx.people[0]), { birthYear: 1970, sex: 'M' });
});

test('성별이 없으면 성별만 묻는다', () => {
  const t = talk('1970년생이야', '여성');
  assert.equal(t.out[0].ctx.pending.need, 'sex');
  assert.deepEqual(KEYS(t.ctx.people[0]), { birthYear: 1970, sex: 'F' });
});

test('앞으로·준비물·기관·처음부터', () => {
  const t = talk('엄마 1970년생', '엄마는 앞으로 어때?', '위내시경 준비물', '처음부터');
  assert.match(t.out[1].messages[0].text, /앞으로 5년.*추정/);
  assert.match(t.out[1].messages[0].text, /2028년\(58세\): 일반검진/);
  assert.match(t.out[2].messages[0].text, /위암\(위내시경\)/);
  assert.equal(t.ctx.people.length, 0);
});

test('같은 대화면 늘 같은 답(결정적)', () => {
  const a = talk('엄마 58년생, 아빠 55년생 담배 하루 한 갑 40년', '있어요');
  const b = talk('엄마 58년생, 아빠 55년생 담배 하루 한 갑 40년', '있어요');
  assert.deepEqual(a.out, b.out);
  assert.equal(a.ctx.people[0].liverHighRisk, true);
});

test('빈 문장·잘못된 날짜는 입력 오류', () => {
  assert.throws(() => chat({ text: '  ' }), InputError);
  assert.throws(() => chat({ text: '70년생 여자', today: '2026/12/01' }), InputError);
});

test('까다로운 표현 — 관계 앞 출생연도, 환갑, 두 자리 연도, 「형」', () => {
  const P = (t) => understand(t).people.map(KEYS);
  assert.deepEqual(understand('2025년생 아들').people.map((p) => [p.rel, p.birthYear]), [['아들', 2025]]);
  assert.equal(understand('아빠 환갑이에요').people[0].age, 61);
  assert.deepEqual(P('남편 75년생, 아내 77년생, 딸 2010년생').map((p) => p.birthYear), [1975, 1977, 2010]);
  assert.deepEqual(P('하루 반 갑씩 20년 피웠어 64년생 남'), [{ packYears: 10, currentSmoker: true, birthYear: 1964, sex: 'M' }]);
  assert.deepEqual(P('작년에 대장내시경 했어요 70년생 여자'), [{ colonoscopyYear: 2025, birthYear: 1970, sex: 'F' }]);
  assert.equal(understand('2027년에는 뭐 받아?').people[0].birthYear, undefined);
});

test('기관 찾기 — 지역을 되묻고, 실제 기관 목록을 준다', () => {
  const t = talk('어디서 받아?', '중구', '부산 중구');
  assert.equal(t.out[0].ctx.pending.need, 'region');
  assert.ok(t.out[1].messages[0].chips.some((c) => c.send === '부산광역시 중구'));
  assert.match(t.last.messages[0].text, /부산광역시 중구 일반 검진기관/);
  const m = talk('마포구 대장암 검진 되는 곳').last.messages[0].text;
  assert.match(m, /서울특별시 마포구 대장암 검진기관/);
  assert.match(m, /☎ 0\d/);
  assert.match(m, /자료 기준 2025-10-31/);
});
