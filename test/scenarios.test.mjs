import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { plan, roadmap, RULES, InputError } from '../src/engine.mjs';

const scenarios = JSON.parse(readFileSync(new URL('./scenarios.json', import.meta.url), 'utf8'));
const names = (arr, status) => arr.filter((x) => x.status === status).map((x) => x.name);

for (const s of scenarios) {
  test(`${s.id} ${s.title}`, () => {
    const r = plan(s.input);
    const e = s.expect;
    if ('general.eligible' in e) assert.equal(Boolean(r.general.eligible), e['general.eligible']);
    if ('general.nextYear' in e) assert.equal(r.general.nextYear, e['general.nextYear']);
    if (e['general.items.includes']) {
      const got = r.general.items.map((i) => i.name);
      for (const n of e['general.items.includes']) assert.ok(got.includes(n), `일반검진에 ${n} 없음: ${got}`);
    }
    if (e['general.items.excludes']) {
      const got = r.general.items.map((i) => i.name);
      for (const n of e['general.items.excludes']) assert.ok(!got.includes(n), `일반검진에 ${n}이 있으면 안 됨`);
    }
    if (e['vaccines.conditional']) assert.deepEqual(names(r.vaccines, 'conditional'), e['vaccines.conditional']);
    for (const [k, v] of Object.entries(e).filter(([k]) => k.startsWith('vaccine.period.')))
      assert.equal(r.vaccines.find((x) => x.name === k.split('.')[2]).period, v);
    for (const st of ['eligible', 'conditional', 'next_year', 'exempt'])
      if (e[`cancer.${st}`]) assert.deepEqual(names(r.cancer, st), e[`cancer.${st}`]);
    for (const [k, v] of Object.entries(e).filter(([k]) => k.startsWith('cancer.copay.')))
      assert.equal(r.cancer.find((c) => c.name === k.split('.')[2]).copay, v);
    if (e['vaccines.eligible']) assert.deepEqual(names(r.vaccines, 'eligible'), e['vaccines.eligible']);
    if ('deadline.daysLeft' in e) assert.equal(r.deadline.daysLeft, e['deadline.daysLeft']);
    if (e['deadline.message']) assert.equal(r.deadline.message, e['deadline.message']);
    if (e['deadline.warningExists']) assert.ok(r.deadline.warning);
  });
}

test('같은 입력은 100번 돌려도 같은 결과(재현성)', () => {
  for (const s of scenarios) {
    const first = JSON.stringify(plan(s.input));
    for (let i = 0; i < 100; i++) assert.equal(JSON.stringify(plan(s.input)), first);
  }
});

test('잘못된 입력은 설명과 함께 거절', () => {
  assert.throws(() => plan({ sex: 'F' }), InputError);
  assert.throws(() => plan({ birthYear: 1970, sex: 'X' }), InputError);
  assert.throws(() => plan({ birthDate: '1970-02-30', sex: 'F' }), InputError);
  assert.throws(() => plan({ birthYear: 3000, sex: 'F' }), InputError);
});

test('모델이 흔히 넘기는 입력 모양도 받는다(날짜 표기·두 자리 연도·한글 성별)', () => {
  const same = (a, b) => assert.deepEqual(plan(a, { today: '2026-12-07' }), plan(b, { today: '2026-12-07' }));
  same({ birthDate: '2014-03', sex: 'M' }, { birthDate: '2014-03-01', sex: 'M' });
  same({ birthDate: '2014.3.10', sex: '남' }, { birthDate: '2014-03-10', sex: 'M' });
  same({ birthDate: '20140310', sex: 'M' }, { birthDate: '2014-03-10', sex: 'M' });
  same({ birthYear: 58, sex: '여' }, { birthYear: 1958, sex: 'F' });
  same({ birthYear: 14, sex: 'M' }, { birthYear: 2014, sex: 'M' });
  assert.throws(() => plan({ birthYear: 1958 }), /성별/);
});

test('모든 판정에 근거 출처가 붙는다', () => {
  for (const s of scenarios) {
    const r = plan(s.input);
    for (const x of [...r.cancer, ...r.vaccines]) assert.ok(x.src?.length, `${x.name} 근거 없음`);
    for (const src of r.sources) assert.ok(src.url && src.title);
  }
});

const PLAN_DOC = new URL('../docs/기획서_초안.md', import.meta.url);
// 공개 저장소(빌더 Git 빌드용)에는 기획서 원문을 넣지 않아 그때만 건너뜀
test('기획서 시나리오 표와 자동 시험이 같은 목록이다', { skip: !existsSync(PLAN_DOC) && '기획서 원문이 없는 공개 저장소' }, () => {
  const doc = readFileSync(PLAN_DOC, 'utf8');
  const ids = [...doc.matchAll(/^\| (T\d+) \|/gm)].map((m) => m[1]);
  assert.deepEqual(ids, scenarios.map((s) => s.id));
});

test('5년 일정 — 2026년 칸은 올해 판정과 같다', async () => {
  const { roadmap } = await import('../src/engine.mjs');
  for (const s of scenarios) {
    const r = plan(s.input), m = roadmap(s.input).years[0];
    assert.deepEqual(m.cancer, r.cancer.filter((c) => c.status === 'eligible').map((c) => c.name), s.id);
    assert.equal(m.general === 'yes' || m.general === 'check', Boolean(r.general.eligible), s.id);
  }
});

test('폐암 — 올해가 대상 해가 아니면 흡연을 묻지 않고 내년(고위험군이면)으로 알린다', () => {
  const lung = (x) => plan({ birthYear: 1961, sex: 'M', ...x }).cancer.find((c) => c.id === 'lung');
  assert.equal(lung({}).status, 'next_year');
  assert.equal(lung({}).ifRisk, true);
  assert.equal(lung({ packYears: 35 }).status, 'next_year');
  assert.equal(lung({ currentSmoker: true, packYears: 35 }).ifRisk, false);
  assert.equal(lung({ currentSmoker: false, packYears: 10 }).status, 'not_applicable');
  assert.equal(plan({ birthYear: 1962, sex: 'M' }).cancer.find((c) => c.id === 'lung').status, 'conditional');
  const s = plan({ birthYear: 1961, sex: "M", packsPerDay: 1, smokingYears: 35 }).summary;
  assert.match(s, /35갑년입니다\. \(올해 판정과 관계없으니 흡연 상태/);
  const road = roadmap({ birthYear: 1970, sex: 'F' }).years;
  for (const y of road) assert.equal(y.cancerIfRisk.includes('폐암'), y.year % 2 === 0, `${y.year}`);
});

test('규칙의 출처 12건이 모두 판정 결과에 연결된다', () => {
  const ids = new Set(scenarios.flatMap((s) => plan(s.input).sources.map((x) => x.id)));
  assert.deepEqual([...ids].sort(), Object.keys(RULES.sources).sort());
});

test('대리 에이전트 시험에서 나온 보완 — 갑년 계산·준비물 다른 이름·폐암 이유', async () => {
  const a = plan({ birthYear: 1962, sex: 'M', currentSmoker: true, packsPerDay: 1, smokingYears: 35 });
  assert.equal(a.cancer.find((c) => c.id === 'lung').status, 'eligible');
  assert.match(a.cancer.find((c) => c.id === 'lung').reason, /35갑년/);
  assert.equal(plan({ birthYear: 1962, sex: 'M', currentSmoker: true, packsPerDay: 0.5, smokingYears: 40 }).cancer.find((c) => c.id === 'lung').status, 'not_applicable');
  assert.match(plan({ birthYear: 1961, sex: 'M', currentSmoker: true, packYears: 35 }).cancer.find((c) => c.id === 'lung').reason, /35갑년.*2027년이 대상 해/);
  const { prepGuide } = await import('../src/engine.mjs');
  assert.ok(prepGuide(['위내시경']).some((x) => x.when.startsWith('위암')));
  assert.ok(prepGuide(['분변잠혈']).some((x) => x.when === '대장암'));
  assert.deepEqual(prepGuide(['MRI']).unmatched, ['MRI']);
  const { fixPhone } = await import('../src/places.mjs');
  assert.equal(fixPhone('430-5000', '서울특별시'), '02-430-5000');
  assert.equal(fixPhone('1577-2639', '서울특별시'), '1577-2639');
});

test('코드 검토에서 나온 경계 — 갑년 모름·금연 15년 경계·빈 값·링크의 흡연량', async () => {
  const lung = (x) => plan({ birthYear: 1965, sex: 'M', ...x }).cancer.find((c) => c.id === 'lung');
  assert.doesNotMatch(lung({ currentSmoker: true }).reason, /undefined/);
  assert.equal(lung({ currentSmoker: true }).ifRisk, true);
  // 올해 15년이면 다음 대상 해(2027)엔 16년 → 대상 아님, 앞으로 일정과 같게
  assert.equal(lung({ currentSmoker: false, lungScreenedBefore: true, yearsSinceQuit: 15 }).status, 'not_applicable');
  assert.ok(!roadmap({ birthYear: 1965, sex: 'M', currentSmoker: false, lungScreenedBefore: true, yearsSinceQuit: 15 }).years.find((y) => y.year === 2027).cancer.includes('폐암'));
  assert.equal(lung({ currentSmoker: false, lungScreenedBefore: true, yearsSinceQuit: 14 }).status, 'next_year');
  assert.throws(() => plan({ birthYear: null, sex: 'M' }), InputError);
  assert.throws(() => plan({ birthYear: '', sex: 'M' }), InputError);
  assert.equal(plan({ birthYear: 1962, sex: 'M', currentSmoker: true, packsPerDay: 1, smokingYears: null }).cancer.find((c) => c.id === 'lung').status, 'conditional');
  const { linksFor, decodePeople } = await import('../src/links.mjs');
  const l = linksFor([{ birthYear: 1962, sex: 'M', currentSmoker: true, packsPerDay: 1, smokingYears: 35 }], '2026-12-07');
  const back = decodePeople(decodeURIComponent(l.web.split('#p=')[1]));
  assert.equal(plan(back[0]).cancer.find((c) => c.id === 'lung').status, 'eligible');
});
