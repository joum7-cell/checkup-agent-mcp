// 웹 대화창 — 한국어 문장을 규칙으로 알아듣고(모델 없음) 판정은 engine.mjs가 한다.
// 같은 문장·같은 맥락이면 늘 같은 답. 서버는 대화를 저장하지 않고, 맥락(ctx)은 화면이 들고 다닌다.
import { plan, roadmap, prepGuide, placesGuide, RULES, InputError } from './engine.mjs';
import { searchPlaces, findArea, kindsIn } from './places.mjs';

const Y = RULES.year;
const MAX_PEOPLE = 8;

// ---------- 낱말 ----------
// 관계: [찾는 말, 붙일 이름, 정해지는 성별]
const RELS = [
  ['시어머니', '시어머니', 'F'], ['시아버지', '시아버지', 'M'], ['장모님|장모', '장모', 'F'], ['장인어른|장인', '장인', 'M'],
  ['할머니', '할머니', 'F'], ['할아버지', '할아버지', 'M'],
  ['어머니|어머님|엄마|모친', '어머니', 'F'], ['아버지|아버님|아빠|부친', '아버지', 'M'],
  ['아내|와이프|집사람|부인', '아내', 'F'], ['남편|신랑', '남편', 'M'],
  ['아들', '아들', 'M'], ['딸', '딸', 'F'], ['손녀', '손녀', 'F'], ['손자', '손자', 'M'],
  ['여동생', '여동생', 'F'], ['남동생', '남동생', 'M'], ['언니', '언니', 'F'], ['누나', '누나', 'F'], ['오빠', '오빠', 'M'],
  ['(?<![가-힣A-Za-z])형(?![가-힣])|(?<![가-힣A-Za-z])형(?=[은는이도이랑하과의])', '형', 'M'],
  ['(?<![가-힣])(?:나|저|본인|제가|내가)(?=[\\s,는은도랑요]|$)', '나', null],
];
const REL_RE = new RegExp(RELS.map(([w], i) => `(?<r${i}>${w})`).join('|'), 'g');

const KNUM = { 한: 1, 하나: 1, 두: 2, 둘: 2, 세: 3, 셋: 3, 네: 4, 반: 0.5 };
const num = (s) => (s in KNUM ? KNUM[s] : Number(s));
const CANCERS = ['위암', '대장암', '간암', '유방암', '자궁경부암', '폐암'];
const VAX = [['독감|인플루엔자', 'flu'], ['코로나', 'covid'], ['폐렴', 'pneumo'], ['HPV|hpv|자궁경부암\\s*(?:백신|예방)', 'hpv']];

const yes = (t) => /^(네|예|응|어(?=[\s,.!~]|$)|맞아|맞습니다|있어|있어요|있습니다|있음|그래|그렇|피워|피웁|피움|폈|받았)/.test(t);
const no = (t) => /^(아니|아뇨|없어|없습니다|없음|없어요|안\s*(피|받|했)|않)/.test(t);
const dunno = (t) => /모르|몰라|글쎄|기억\s*안|잘\s*모/.test(t);

// ---------- 문장 → 정보 ----------
function cutSpans(text, re, fn) {
  // re에 걸린 부분을 fn에 넘기고, 같은 길이의 빈칸으로 지워 다른 규칙이 다시 읽지 않게 한다.
  return text.replace(re, (...m) => { fn(m); return ' '.repeat(m[0].length); });
}

function twoDigit(yy) { const n = Number(yy); return n <= Y % 100 ? 2000 + n : 1900 + n; }

function parseFacts(seg) {
  const f = {};
  let t = ' ' + seg + ' ';
  const lastYear = (w) => ({ 올해: Y, 작년: Y - 1, 지난해: Y - 1, 재작년: Y - 2 }[w]);

  // 대장내시경(연도가 출생연도로 읽히지 않게 먼저)
  t = cutSpans(t, /((?:19|20)\d{2})\s*년도?(?:\s*에|\s*쯤)?[^.,\n]{0,8}대장\s*내시경|대장\s*내시경[^.,\n]{0,10}?((?:19|20)\d{2})\s*년/g, (m) => { f.colonoscopyYear = Number(m[1] || m[2]); });
  t = cutSpans(t, /(올해|작년|지난해|재작년)[^.,\n]{0,8}대장\s*내시경|대장\s*내시경[^.,\n]{0,8}(올해|작년|지난해|재작년)/g, (m) => { f.colonoscopyYear = lastYear(m[1] || m[2]); });
  t = cutSpans(t, /(\d{1,2})\s*년\s*전[^.,\n]{0,6}대장\s*내시경|대장\s*내시경[^.,\n]{0,8}(\d{1,2})\s*년\s*전/g, (m) => { f.colonoscopyYear = Y - Number(m[1] || m[2]); });
  t = cutSpans(t, /대장\s*내시경[^.,\n]{0,10}(?:안\s*받|받은\s*적\s*(?:이\s*)?없|한\s*적\s*(?:이\s*)?없|안\s*했)/g, () => { f.colonoscopyWithin5y = false; });
  if (f.colonoscopyYear === undefined && f.colonoscopyWithin5y === undefined) t = cutSpans(t, /대장\s*내시경[^.,\n]{0,10}(?:받았|했어|했습|했고|받음|받고)/g, () => { f.colonoscopyWithin5y = true; });

  // 흡연
  t = cutSpans(t, /(\d{1,3}(?:\.\d+)?)\s*갑\s*년/g, (m) => { f.packYears = Number(m[1]); });
  t = cutSpans(t, /(?:끊은\s*지|금연(?:한\s*지)?)\s*(\d{1,2})\s*년|(\d{1,2})\s*년\s*전에?\s*(?:담배\S*\s*)?(?:끊|금연)/g, (m) => { f.yearsSinceQuit = Number(m[1] || m[2]); f.currentSmoker = false; });
  let ppd;
  t = cutSpans(t, /(?:하루\s*(?:에\s*)?)?(\d+(?:\.\d+)?|한|두|세|네|반)\s*갑(\s*반)?\s*(?:씩|정도|쯤)?/g, (m) => { ppd = num(m[1]) + (m[2] ? 0.5 : 0); });
  let yrs;
  t = cutSpans(t, /(\d{1,2})\s*년\s*(?:동안|간|째|정도|쯤|넘게|이상|가량)?\s*(?:을\s*)?(?:담배\S*\s*)?(?:폈|피웠|피움|피워|펴|피고|피운|흡연)|(?:폈|피웠|피워|피운\s*지|흡연\s*(?:한\s*지|기간)?)\S*\s*(\d{1,2})\s*년/g, (m) => { yrs = Number(m[1] || m[2]); });
  if (ppd !== undefined && yrs === undefined) t = cutSpans(t, /(?<!\d)(\d{1,2})\s*년(?!\s*(?:생|도|전|에|부터))\s*(?:동안|간|째|정도|쯤|넘게|이상)?/, (m) => { yrs = Number(m[1]); });
  if (f.packYears === undefined && ppd !== undefined && yrs !== undefined) f.packYears = Math.round(ppd * yrs * 10) / 10;
  else if (f.packYears === undefined && (ppd !== undefined || yrs !== undefined)) f.smokePartial = { ppd, yrs };
  if (/비흡연|(?:담배|흡연)\S*\s*(?:안|않|전혀\s*안|한\s*번도\s*안)|안\s*피(?:워|웁|움|운다|우)|담배\s*(?:는\s*)?안\s*(?:해|펴|핌)/.test(t)) {
    f.currentSmoker = false; f.packYears ??= 0; f.lungScreenedBefore ??= false; f.neverSmoked = true;
  } else if (f.yearsSinceQuit !== undefined || /끊었|끊은|끊고|끊음|금연\s*(?:했|중|한)/.test(t)) {
    f.currentSmoker = false;
  } else if (/담배|흡연|피워|피웁|피움|폈|피웠|핀다|피고|펴요|펴/.test(t) || ppd !== undefined) {
    f.currentSmoker = true;
  }
  if (/폐암\s*검진[^.,\n]{0,8}(?:받았|받은\s*적\s*(?:이\s*)?있|받음)/.test(t)) f.lungScreenedBefore = true;
  else if (/폐암\s*검진[^.,\n]{0,8}(?:안\s*받|받은\s*적\s*(?:이\s*)?없)/.test(t)) f.lungScreenedBefore = false;

  // 간
  if (/간(?:질환|염|병)\S*\s*(?:없|안\s*걸|아니)|간\s*(?:은|는)?\s*(?:괜찮|건강)/.test(t)) f.liverHighRisk = false;
  else if (/[BbCc비씨]\s*형\s*간염|간\s*경변|간\s*경화|간염\s*(?:보균|있|환자)|보균자|만성\s*간|간질환\s*(?:이\s*)?있|간\s*질환자/.test(t)) f.liverHighRisk = true;

  // 그 밖
  if (/의료\s*급여/.test(t) && !/의료\s*급여\S*\s*아니/.test(t)) f.coverage = 'medical_aid';
  if (/(?:보험료|소득)\s*(?:가\s*)?하위|하위\s*50|저소득/.test(t)) f.lowPremium = true;
  if (/비사무직|사무직\s*(?:이\s*|은\s*)?아니|사무직\s*아님|현장직|생산직|공장|건설|육체\s*노동|택배|배달|운전\s*(?:기사|일|직)|기사(?:로|예요|입니다)/.test(t)) f.nonOfficeWorker = true;
  if (/임신|임산부/.test(t) && !/임신\S*\s*(?:아니|안\s*했)/.test(t)) f.pregnant = true;
  if (/면역\s*(?:저하|억제)|항암\s*치료|장기\s*이식/.test(t)) f.immunocompromised = true;
  if (/요양\s*(?:원|병원|시설)/.test(t)) f.careFacility = true;

  // 출생: 생년월일 → 연·월 → 연도 → 두 자리 연도 → 나이
  const curYearWord = /(?:년|년도)\s*(?:에는|엔|에|도에|부터|까지|전|동안|간|째|이면|이후|쯤에)/;
  let m;
  if ((m = t.match(/((?:19|20)\d{2})\s*(?:년|[.\-/])\s*(\d{1,2})\s*(?:월|[.\-/])\s*(\d{1,2})\s*일?/))) {
    const d = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    f.birthDate = d;
  } else if ((m = t.match(/((?:19|20)\d{2})\s*년\s*(\d{1,2})\s*월/))) {
    const y = Number(m[1]);
    if (Y - y <= 1) { f.birthDate = `${m[1]}-${m[2].padStart(2, '0')}-01`; f.dayGuessed = true; } else f.birthYear = y;
  } else {
    for (const mm of t.matchAll(/(?<!\d)((?:19|20)\d{2})(?!\d)(\s*(?:년|년도)?\s*(?:생|출생|에\s*태어)?)/g)) {
      const after = t.slice(mm.index + mm[1].length, mm.index + mm[1].length + 8);
      if (!/생|태어/.test(mm[2]) && curYearWord.test(after)) continue;
      const y = Number(mm[1]);
      if (y >= 1900 && y <= Y) { f.birthYear = y; break; }
    }
    if (f.birthYear === undefined && (m = t.match(/(?<!\d)(\d{2})\s*년\s*(?:생|도\s*생|에\s*태어)/))) f.birthYear = twoDigit(m[1]);
    if (f.birthYear === undefined && (m = t.match(/환갑|진갑|칠순|고희|팔순|산수|구순/))) f.age = { 환갑: 61, 진갑: 62, 칠순: 70, 고희: 70, 팔순: 80, 산수: 80, 구순: 90 }[m[0]];
    if (f.birthYear === undefined && f.age === undefined && (m = t.match(/(?:만\s*)?(\d{1,3})\s*(?:세|살)(?![가-힣]*\s*(?:부터|이상|이하|까지))/))) f.age = Number(m[1]);
  }

  // 성별
  if (/여자|여성|여아|(?<![가-힣])여(?=[\s,.]|$)|女/.test(t)) f.sex = 'F';
  else if (/남자|남성|남아|(?<![가-힣])남(?=[\s,.]|$)|男/.test(t)) f.sex = 'M';
  return f;
}

function findRels(text) {
  const out = [];
  for (const m of text.matchAll(REL_RE)) {
    const k = Object.keys(m.groups).find((g) => m.groups[g] !== undefined);
    const [, label, sex] = RELS[Number(k.slice(1))];
    out.push({ index: m.index, label, sex });
  }
  return out;
}

// 문장을 사람별 조각으로 나눈다.
export function understand(text) {
  const s = String(text || '').slice(0, 500);
  const rels = findRels(s);
  const segs = [];
  if (rels.length) {
    const head = s.slice(0, rels[0].index);
    const headFacts = parseFacts(head);
    const headHasBirth = headFacts.birthYear || headFacts.birthDate;
    if (headHasBirth) segs.push({ rel: null, text: head });
    rels.forEach((r, i) => {
      const from = i === 0 && !headHasBirth ? 0 : r.index;
      segs.push({ rel: r, text: s.slice(from, rels[i + 1]?.index ?? s.length) });
    });
  } else {
    const births = [...s.matchAll(/(?<!\d)(?:(?:19|20)\d{2}|\d{2})\s*년\s*(?:\d{1,2}\s*월\s*(?:\d{1,2}\s*일\s*)?)?생/g)];
    if (births.length > 1) births.forEach((b, i) => segs.push({ rel: null, text: s.slice(i === 0 ? 0 : b.index, births[i + 1]?.index ?? s.length) }));
    else segs.push({ rel: null, text: s });
  }
  // 같은 관계가 이어서 두 번 나오면(「엄마는… 엄마가…」) 한 사람으로 합친다.
  const merged = [];
  for (const g of segs) {
    const prev = merged[merged.length - 1];
    if (prev && prev.rel && g.rel && prev.rel.label === g.rel.label) prev.text += g.text;
    // 「2025년생 아들」: 관계 앞의 출생 정보는 그 관계 사람의 것
    else if (prev && !prev.rel && g.rel && merged.length === 1 && !hasBirth(parseFacts(g.text))) { prev.rel = g.rel; prev.text += g.text; }
    else merged.push({ ...g });
  }
  const people = merged.map((g) => {
    const f = parseFacts(g.text);
    if (g.rel) { f.rel = g.rel.label; if (!f.sex && g.rel.sex) f.sex = g.rel.sex; }
    return f;
  });

  const intent = {
    reset: /처음부터|새로\s*시작|다\s*지워|초기화|리셋/.test(s),
    prep: /준비|공복|금식|굶어|챙겨\s*가|전날|주의\s*사항|주의할/.test(s),
    places: /어디(?:서|에서|로|에)|병원\s*(?:찾|어디|추천|알려)|기관\s*(?:찾|알려|목록)|보건소|가까운|근처|(?:되는|하는|받을\s*수\s*있는)\s*(?:곳|데|병원)/.test(s),
    roadmap: /앞으로|내년|후년|몇\s*년\s*(?:뒤|후)|\d+\s*년\s*(?:뒤|후|치)|나중에|20[2-3]\d\s*년(?:에는|엔|에|도)|언제\s*(?:받|부터)|다음\s*(?:검진|해)/.test(s),
    help: /^\s*(?:안녕|하이|hi|hello|도움말|사용법|뭐\s*할\s*수|어떻게\s*(?:써|쓰|사용))/i.test(s),
    thanks: /고마|감사|땡큐|thank/i.test(s),
    focusCancer: CANCERS.filter((c) => new RegExp(c.replace('암', '\\s*암')).test(s) && !(c === '자궁경부암' && /자궁경부암\s*(?:백신|예방)/.test(s))),
    focusVax: VAX.filter(([w]) => new RegExp(w).test(s)).map(([, id]) => id),
  };
  const prepItems = [];
  if (/위\s*내시경|위암|위\s*검사/.test(s)) prepItems.push('위암');
  if (/대장/.test(s)) prepItems.push('대장암');
  if (/폐기능|폐\s*기능/.test(s)) prepItems.push('폐기능');
  return { text: s, people, intent, prepItems };
}

// ---------- 맥락에 합치기 ----------
const BIRTH_KEYS = ['birthYear', 'birthDate'];
const INPUT_KEYS = ['birthYear', 'birthDate', 'sex', 'coverage', 'nonOfficeWorker', 'currentSmoker', 'packYears', 'yearsSinceQuit', 'lungScreenedBefore', 'liverHighRisk', 'colonoscopyYear', 'colonoscopyWithin5y', 'lowPremium', 'pregnant', 'immunocompromised', 'careFacility'];
const hasBirth = (p) => p && (p.birthYear || p.birthDate);
export const labelOf = (p) => p.label || p.rel || `${p.birthYear || String(p.birthDate || '').slice(0, 4)}년생 ${p.sex === 'F' ? '여성' : '남성'}`;
const inputOf = (p, today) => { const o = {}; for (const k of INPUT_KEYS) if (p[k] !== undefined) o[k] = p[k]; if (today) o.today = today; return o; };
const sexWord = (s) => (s === 'F' ? '여성' : '남성');

function applyFacts(person, f) {
  const p = { ...person };
  if (f.birthDate) { p.birthDate = f.birthDate; delete p.birthYear; }
  else if (f.birthYear) { p.birthYear = f.birthYear; delete p.birthDate; }
  for (const k of INPUT_KEYS) if (!BIRTH_KEYS.includes(k) && f[k] !== undefined) p[k] = f[k];
  if (f.colonoscopyYear !== undefined) delete p.colonoscopyWithin5y;
  if (f.rel && !p.rel) p.rel = f.rel;
  if (p.sex === 'M') delete p.pregnant;
  return p;
}

function cleanCtx(ctx) {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  const people = (Array.isArray(c.people) ? c.people : []).filter((p) => p && typeof p === 'object').slice(0, MAX_PEOPLE).map((p) => {
    const o = inputOf(p); if (typeof p.label === 'string') o.label = p.label.slice(0, 20); if (typeof p.rel === 'string') o.rel = p.rel.slice(0, 10); return o;
  });
  const pending = c.pending && typeof c.pending === 'object' ? c.pending : null;
  const skipped = c.skipped && typeof c.skipped === 'object' ? c.skipped : {};
  const active = Number.isInteger(c.active) && c.active >= 0 && c.active < people.length ? c.active : people.length - 1;
  return { people, pending, skipped, active };
}

// ---------- 답 만들기 ----------
const short = (s) => String(s || '').replace(/\(.*?\)/g, '').trim();
const vName = (v) => (v.id === 'hpv' ? 'HPV' : short(v.name).replace('인플루엔자', '독감'));
const fmt = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${y !== Y ? y + '년 ' : ''}${m}월 ${d}일`; };
const FINAL = '정확한 대상 여부는 국민건강보험공단(1577-1000)이나 「The건강보험」 앱 검진대상 조회에서 최종 확인하세요.';

function thisYearList(r) {
  const items = [];
  const g = r.general;
  if (g.eligible === true) items.push('일반건강검진');
  else if (g.eligible === 'likely') items.push('일반건강검진(대상 해 확인)');
  const c = r.cancer.filter((x) => x.status === 'eligible').map((x) => x.name);
  if (c.length) items.push(c.join('·') + ' 검진');
  const v = r.vaccines.filter((x) => x.status === 'eligible').map(vName);
  if (v.length) items.push(v.join('·') + ' 무료 접종');
  return items;
}

function headline(r) {
  const items = thisYearList(r);
  if (!items.length) return '올해 받을 국가검진·무료 접종은 없어요.';
  const left = r.deadline.daysLeft;
  return `올해 받으실 것: ${items.join(', ')}${left !== undefined && r.general.eligible !== false ? ` — 검진 마감 12월 31일까지 ${left}일 남았어요.` : ''}`;
}

function focusLines(r, intent) {
  const L = [];
  const ST = { eligible: '올해 대상이에요', next_year: `${Y + 1}년이 대상 해예요`, conditional: '조건에 따라 달라요', not_applicable: '대상이 아니에요', not_yet: '아직 나이가 안 됐어요', exempt: '올해는 받은 것으로 봐요', season_over: '이번 절기 기간이 끝났어요' };
  for (const name of intent.focusCancer) {
    const c = r.cancer.find((x) => x.name === name);
    if (c) L.push(`**${c.name}검진: ${ST[c.status] || c.status}** — ${c.reason}`);
  }
  for (const id of intent.focusVax) {
    const v = r.vaccines.find((x) => x.id === id);
    if (v) L.push(`**${vName(v)} 접종: ${v.status === 'eligible' ? '무료 대상이에요' : ST[v.status] || v.status}** — ${v.reason}`);
  }
  return L;
}

function personLines(p, r) {
  const L = [];
  const g = r.general;
  if (g.eligible) {
    const extra = g.items.filter((i) => i.detail).map((i) => short(i.name));
    L.push(`• 일반건강검진: ${g.eligible === 'likely' ? '대상(올해인지 확인 필요)' : '올해 대상'}${extra.length ? ` · 나이에 따라 더하는 검사 ${extra.join(', ')}` : ''}`);
  } else L.push(`• 일반건강검진: ${g.nextYear ? `${g.nextYear}년이 대상 해예요` : '올해 대상 아님'} — ${g.reason}`);
  const el = r.cancer.filter((c) => c.status === 'eligible');
  if (el.length) L.push(`• 암검진: ${el.map((c) => `${c.name}(${short(c.test)}, ${short(c.copay)})`).join(', ')}`);
  const nx = r.cancer.filter((c) => c.status === 'next_year');
  if (nx.length) L.push(`• ${Y + 1}년에 받을 암검진: ${nx.map((c) => c.name).join(', ')}`);
  for (const c of r.cancer.filter((c) => c.status === 'exempt')) L.push(`• ${c.name}: ${c.reason}`);
  const vx = r.vaccines.filter((v) => v.status === 'eligible');
  if (vx.length) L.push(`• 무료 접종: ${vx.map((v) => `${vName(v)}${v.period ? `(${fmt(v.period.split(' ~ ')[0])}~${fmt(v.period.split(' ~ ')[1])})` : '(연중)'}`).join(', ')}`);
  const cond = [...r.cancer.filter((c) => c.status === 'conditional').map((c) => c.name + '검진'), ...r.vaccines.filter((v) => v.status === 'conditional').map((v) => vName(v) + ' 접종'), ...(g.conditional || []).map((x) => short(x.name))];
  if (cond.length) L.push(`• 확인이 필요한 것: ${cond.join(', ')}`);
  if (r.deadline.warning) L.push(`※ ${r.deadline.warning}`);
  return L;
}

// 조건부 항목마다 한 가지씩 묻는다(빌더 지시문과 같은 흐름).
function nextAsk(p, r, idx, skipped) {
  const sk = new Set(skipped[labelOf(p)] || []);
  const c = (id) => r.cancer.find((x) => x.id === id && x.status === 'conditional');
  if (c('liver') && !sk.has('liver'))
    return { need: 'liver', target: idx, q: `${who(p)}간경변증이나 B형·C형간염(보균 포함) 같은 간질환을 진단받은 적 있나요? 있으면 간암검진(6개월마다) 대상이에요.`, chips: ['있어요', '없어요', '잘 몰라요'] };
  if (c('lung') && !sk.has('lung')) {
    if (p.currentSmoker === undefined)
      return { need: 'smoke', target: idx, q: `${who(p)}담배를 피우시나요? 54~74세이고 30갑년(하루 1갑×30년) 이상이면 폐암검진 대상이에요.`, chips: ['지금 피워요', '끊었어요', '안 피워요', '잘 몰라요'] };
    if (p.currentSmoker === true)
      return { need: 'smokeAmt', target: idx, q: `${who(p)}하루 몇 갑씩, 몇 년쯤 피우셨나요?`, chips: ['하루 한 갑, 30년', '하루 반 갑, 20년', '하루 한 갑, 40년', '잘 몰라요'] };
    return { need: 'exlung', target: idx, q: `${who(p)}예전에 국가 폐암검진을 받은 적이 있고, 끊은 지 15년이 안 됐나요? 그렇다면 끊었어도 폐암검진 대상이에요.`, chips: ['네, 받았어요', '아니요', '잘 몰라요'] };
  }
  if (c('colorectal') && !sk.has('colorectal'))
    return { need: 'colo', target: idx, q: `${who(p)}대장내시경을 받은 해가 언제인가요? 받은 해부터 4년 뒤까지는 대장암검진을 받은 것으로 봐요.`, chips: [`${Y - 1}년`, `${Y - 3}년`, `${Y - 5}년 전`, '잘 몰라요'].map((x) => x.endsWith('전') ? `${Y - 5}년 이전` : x) };
  return null;
}
const who = (p) => (p.rel && p.rel !== '나' ? `${p.rel}께서 ` : '');
const NEED_KEY = { liver: 'liver', smoke: 'lung', smokeAmt: 'lung', exlung: 'lung', colo: 'colorectal' };

// 되묻기에 대한 답(예/아니요/모름)을 정보로 바꾼다.
function answerPending(pd, text, facts) {
  const t = text.trim();
  const patch = {};
  if (dunno(t)) return { skip: true };
  if (pd.need === 'liver') { if (facts.liverHighRisk !== undefined) patch.liverHighRisk = facts.liverHighRisk; else if (yes(t)) patch.liverHighRisk = true; else if (no(t)) patch.liverHighRisk = false; }
  if (pd.need === 'smoke') {
    if (/끊/.test(t)) patch.currentSmoker = false;
    else if (/안\s*피|비흡연|피운\s*적\s*(?:이\s*)?없|^아니|^아뇨/.test(t)) Object.assign(patch, { currentSmoker: false, packYears: 0, lungScreenedBefore: false });
    else if (yes(t) || /피워|피움|피웁/.test(t)) patch.currentSmoker = true;
    if (facts.packYears !== undefined) patch.packYears = facts.packYears;
  }
  if (pd.need === 'smokeAmt') {
    if (facts.packYears !== undefined) patch.packYears = facts.packYears;
    else if (facts.smokePartial) return { partial: true };
  }
  if (pd.need === 'exlung') { if (yes(t)) Object.assign(patch, { lungScreenedBefore: true, yearsSinceQuit: facts.yearsSinceQuit ?? 0 }); else if (no(t)) patch.lungScreenedBefore = false; }
  if (pd.need === 'colo') {
    const m = t.match(/((?:19|20)\d{2})\s*년\s*이전/);
    if (m) patch.colonoscopyYear = Math.min(Number(m[1]), Y - 5);
    else if (facts.colonoscopyYear !== undefined) patch.colonoscopyYear = facts.colonoscopyYear;
    else if ((m = t.match(/^((?:19|20)\d{2})\s*년?/))) patch.colonoscopyYear = Number(m[1]);
    else if (no(t)) patch.colonoscopyWithin5y = false;
  }
  return Object.keys(patch).length ? { patch } : null;
}

const EXAMPLES = ['1970년생 여자인데 올해 뭐 받아야 해?', '엄마 1958년생, 아빠 1955년생 같이 봐 줘', '61년생 남자, 담배 하루 한 갑씩 35년 폈어', '아들 2014년 3월생 접종은?'];

/**
 * 한 번의 대화 차례.
 * @param {{text:string, ctx?:object, today?:string}} req
 * @returns {{messages:{text:string, chips?:object[]}[], ctx:object, changed:number[], focus?:string}}
 */
export function chat(req = {}) {
  const text = String(req.text ?? '').trim();
  if (!text) throw new InputError('문장을 넣어 주세요.');
  const today = req.today;
  if (today !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new InputError('today는 YYYY-MM-DD 형식입니다.');
  const ctx = cleanCtx(req.ctx);
  const u = understand(text);
  const out = { messages: [], changed: [], focus: null };
  const say = (t, chips) => out.messages.push(chips ? { text: t, chips } : { text: t });
  const done = () => {
    // 바뀐 사람의 판정·5년 일정을 함께 돌려줘 화면이 다시 부르지 않게 한다.
    const evaluated = {};
    for (const i of out.changed) if (ctx.people[i]) { const inp = inputOf(ctx.people[i], today); evaluated[i] = { result: plan(inp), road: roadmap(inp, 5) }; }
    return { ...out, ctx, evaluated };
  };

  if (u.intent.reset) {
    ctx.people = []; ctx.pending = null; ctx.skipped = {}; ctx.active = -1;
    say('처음부터 다시 할게요. 출생연도와 성별을 알려 주세요.', EXAMPLES.map((t) => ({ label: t, send: t })));
    return done();
  }

  const segs = u.people;
  const anyBirth = segs.some(hasBirth);
  const anyFacts = segs.some((f) => Object.keys(f).some((k) => INPUT_KEYS.includes(k) || k === 'smokePartial'));
  const touched = new Set();

  // 0) 기관 찾기에서 지역을 되물은 뒤의 답(「마포구」, 「부산 중구」)
  if (ctx.pending?.need === 'region' && !anyBirth && findArea(text)) {
    const items = kindsIn(text).length ? kindsIn(text) : ctx.pending.items || [];
    ctx.pending = null;
    return placesReply(u, ctx, say, done, items);
  }
  // 1) 되묻기에 대한 답
  const pd = ctx.pending;
  const otherAsk = u.intent.prep || u.intent.places || u.intent.roadmap || u.intent.help;
  if (pd && !anyBirth && !otherAsk && ['liver', 'smoke', 'smokeAmt', 'exlung', 'colo'].includes(pd.need) && ctx.people[pd.target]) {
    const ans = answerPending(pd, text, segs[0] || {});
    if (ans?.skip) {
      const lb = labelOf(ctx.people[pd.target]);
      ctx.skipped[lb] = [...new Set([...(ctx.skipped[lb] || []), NEED_KEY[pd.need]])];
      ctx.pending = null; touched.add(pd.target);
      say('알겠어요. 그 항목은 「확인 필요」로 둘게요. 검진기관이나 공단(1577-1000)에서 물어보시면 돼요.');
    } else if (ans?.partial) {
      say('하루 몇 갑, 몇 년을 함께 알려 주세요. 예: 「하루 한 갑, 30년」', ['하루 한 갑, 30년', '하루 반 갑, 20년', '잘 몰라요'].map((t) => ({ label: t, send: t })));
      return done();
    } else if (ans?.patch) {
      ctx.people[pd.target] = applyFacts(ctx.people[pd.target], ans.patch);
      ctx.pending = null; touched.add(pd.target);
    }
  }
  // 성별·출생연도를 되물은 뒤의 답
  if (pd && (pd.need === 'sex' || pd.need === 'birth') && pd.partial) {
    const f = segs.find((x) => !x.rel || x.rel === pd.partial.rel) || {};
    let sex = f.sex;
    if (!sex && pd.need === 'sex') { if (/^여|^딸|^엄마/.test(text)) sex = 'F'; else if (/^남|^아들|^아빠/.test(text)) sex = 'M'; }
    const merged = applyFacts(pd.partial, { ...f, sex: sex || pd.partial.sex });
    if (pd.need === 'birth' && !hasBirth(f)) {
      // 연도만 「1970」처럼 보낸 경우
      const m = text.match(/^\s*((?:19|20)\d{2}|\d{2})\s*(?:년)?\s*(?:생)?\s*$/);
      if (m) Object.assign(merged, { birthYear: m[1].length === 2 ? twoDigit(m[1]) : Number(m[1]) });
    }
    if (hasBirth(merged) || merged.sex !== pd.partial.sex) {
      ctx.pending = null;
      segs.length = 0; segs.push(merged);
    }
  }

  // 2) 새 사람·고친 정보
  if (!touched.size) {
    const asks = [];
    for (const f of segs) {
      const hasInfo = hasBirth(f) || Object.keys(f).some((k) => INPUT_KEYS.includes(k) && k !== 'sex') || f.age !== undefined;
      // 이미 있는 사람(같은 관계 이름)
      let idx = f.rel ? ctx.people.findIndex((p) => (p.rel || p.label) === f.rel) : -1;
      if (idx < 0 && !f.rel && hasBirth(f)) idx = ctx.people.findIndex((p) => !p.rel && (p.birthYear ?? Number(String(p.birthDate).slice(0, 4))) === (f.birthYear ?? Number(f.birthDate.slice(0, 4))) && (!f.sex || p.sex === f.sex));
      if (idx < 0 && !f.rel && !hasBirth(f) && f.age === undefined && ctx.people.length && hasInfo) idx = ctx.pending?.target ?? ctx.active;
      if (idx >= 0 && ctx.people[idx]) {
        if (f.rel && !hasInfo) { ctx.active = idx; touched.add(idx); continue; } // 「엄마는?」
        ctx.people[idx] = applyFacts(ctx.people[idx], f); touched.add(idx); continue;
      }
      if (!f.rel && !hasInfo && !f.sex) continue;
      // 새 사람
      if (f.age !== undefined && !hasBirth(f)) {
        const partial = applyFacts({}, f); delete partial.age;
        const yA = Y - f.age;
        asks.push({ need: 'birth', partial, q: `${f.rel ? f.rel + '께서는 ' : ''}몇 년생이세요? 나이는 셈법(만 나이·연 나이)에 따라 한 해가 달라져서 출생연도로 판정해요.`, chips: [`${yA}년생`, `${yA - 1}년생`] });
        continue;
      }
      if (!hasBirth(f)) {
        const partial = applyFacts({}, f);
        asks.push({ need: 'birth', partial, q: `${f.rel ? f.rel + '께서는 ' : ''}몇 년생이세요?`, chips: f.rel === '아들' || f.rel === '딸' ? ['2014년 3월생', '2010년생', '2000년생'] : ['1970년생', '1960년생', '1955년생'] });
        continue;
      }
      if (!f.sex) {
        const partial = applyFacts({}, f);
        asks.push({ need: 'sex', partial, q: `${f.rel ? f.rel + '께서는 ' : ''}여성인가요, 남성인가요? 성별에 따라 암검진과 접종이 달라져요.`, chips: ['여성', '남성'] });
        continue;
      }
      if (ctx.people.length >= MAX_PEOPLE) { say(`가족은 ${MAX_PEOPLE}명까지 볼 수 있어요. 「처음부터」라고 하시면 비울 수 있어요.`); break; }
      const p = applyFacts({}, f);
      // 같은 관계가 이미 있는데 출생 정보가 다르면 이름에 번호를 붙인다(「아들 둘」).
      if (p.rel && ctx.people.some((x) => labelOf(x) === p.rel)) p.label = `${p.rel} ${ctx.people.filter((x) => (x.rel || '') === p.rel).length + 1}`;
      ctx.people.push(p); touched.add(ctx.people.length - 1);
      if (f.dayGuessed) say(`${labelOf(p)}의 태어난 날을 알려 주시면 접종 시작일이 더 정확해져요. 지금은 그달 1일로 계산했어요.`);
    }
    if (asks.length && !touched.size) {
      const a = asks[0];
      ctx.pending = { need: a.need, partial: a.partial };
      say(a.q, a.chips.map((t) => ({ label: t, send: t })));
      return done();
    }
    if (asks.length) ctx.pending = { need: asks[0].need, partial: asks[0].partial };
  }

  // 3) 대상 사람이 없을 때
  if (!touched.size && !ctx.people.length) {
    if (u.intent.prep) return prepReply(u, null, say, done);
    if (u.intent.places) return placesReply(u, ctx, say, done);
    if (u.intent.thanks) { say('도움이 되었다니 다행이에요. 가족 것도 보시려면 출생연도와 성별을 말씀해 주세요.'); return done(); }
    say(u.intent.help
      ? '출생연도와 성별만 말씀해 주시면 올해 받을 국가건강검진, 6대 암검진, 무료 예방접종과 마감까지 남은 날을 알려 드려요. 가족 여러 명도 한 번에 됩니다. 판정은 법령·고시 규칙으로 계산해서 같은 질문엔 늘 같은 답이에요.'
      : '출생연도와 성별을 알려 주시면 바로 확인해 드릴게요. 예: 「1970년생 여자」, 「엄마 58년생, 아빠 55년생」',
    EXAMPLES.map((t) => ({ label: t, send: t })));
    return done();
  }

  // 4) 판정과 답
  const changed = [...touched].filter((i) => ctx.people[i] && hasBirth(ctx.people[i]) && ctx.people[i].sex);
  out.changed = changed;
  if (changed.length) ctx.active = changed[changed.length - 1];
  const targets = changed.length ? changed : (ctx.people[ctx.active] ? [ctx.active] : []);
  const results = new Map(targets.map((i) => [i, plan(inputOf(ctx.people[i], today))]));

  if (!touched.size && (u.intent.prep || u.intent.places || u.intent.roadmap || u.intent.thanks || u.intent.help)) {
    const i = ctx.active;
    if (u.intent.roadmap && ctx.people[i]) return roadReply(ctx, i, today, say, done, out);
    if (u.intent.prep) return prepReply(u, ctx.people[i] ? results.get(i) : null, say, done);
    if (u.intent.places) return placesReply(u, ctx, say, done);
    if (u.intent.thanks) { say('도움이 되었다니 다행이에요. 캘린더에 넣어 두시면 마감 7일 전에 알려 드려요.', [{ label: '캘린더에 넣기', act: 'ics' }, { label: '가족에게 공유', act: 'share' }]); return done(); }
  }
  if (!targets.length) {
    say('누구의 검진을 볼지 출생연도와 성별을 알려 주세요.', EXAMPLES.map((t) => ({ label: t, send: t })));
    return done();
  }
  if (u.intent.roadmap && targets.length === 1 && !anyBirth) return roadReply(ctx, targets[0], today, say, done, out);

  if (targets.length === 1) {
    const i = targets[0], p = ctx.people[i], r = results.get(i);
    const L = [`**${labelOf(p)}** · ${p.rel || p.label ? `${r.person.birthYear}년생 ${sexWord(r.person.sex)} · ` : ''}${Y}년 기준 ${r.person.age}세${r.person.coverage === 'medical_aid' ? ' · 의료급여' : ''}`];
    const fl = focusLines(r, u.intent);
    if (fl.length) L.push(...fl);
    L.push(headline(r));
    L.push(...personLines(p, r));
    const ask = ctx.pending?.need === 'birth' || ctx.pending?.need === 'sex' ? null : nextAsk(p, r, i, ctx.skipped);
    L.push(`_${FINAL}_`);
    say(L.join('\n'), [{ label: '자세히 보기', go: 'sec-sum' }, { label: '앞으로 5년', send: `${p.rel ? p.rel + ' ' : ''}앞으로 5년 일정` }, { label: '검진 준비물', send: '검진 준비물 알려 줘' }, { label: '가족 추가', fill: '엄마 ' }]);
    if (ask) { ctx.pending = { need: ask.need, target: i }; say(ask.q, ask.chips.map((t) => ({ label: t, send: t }))); }
    else if (ctx.pending && ctx.pending.need !== 'birth' && ctx.pending.need !== 'sex') ctx.pending = null;
    if (u.intent.prep) prepReply(u, r, say, () => null);
    if (u.intent.places) placesReply(u, ctx, say, () => null);
    if (u.intent.roadmap) roadReply(ctx, i, today, say, () => null, out);
    out.focus = 'sec-sum';
  } else {
    const all = targets.map((i) => ({ i, p: ctx.people[i], r: results.get(i) }));
    const total = all.reduce((n, x) => n + thisYearList(x.r).length, 0);
    const left = all.map((x) => x.r.deadline.daysLeft).find((d) => d !== undefined);
    const L = [`**가족 ${all.length}명** 올해 할 일을 정리했어요${left !== undefined ? ` — 검진 마감 12월 31일까지 ${left}일 남았어요.` : '.'}`];
    for (const { p, r } of all) {
      const items = thisYearList(r);
      const nx = [r.general.eligible === false && r.general.nextYear ? '일반검진' : null, ...r.cancer.filter((c) => c.status === 'next_year').map((c) => c.name)].filter(Boolean);
      L.push(`• **${labelOf(p)}** (${r.person.birthYear}년생 · ${r.person.age}세): ${items.length ? items.join(', ') : '올해 받을 것 없음'}${nx.length ? ` / ${Y + 1}년: ${nx.join('·')}` : ''}`);
    }
    const condP = all.filter(({ r }) => r.cancer.some((c) => c.status === 'conditional')).map(({ p }) => labelOf(p));
    if (condP.length) L.push(`• 확인이 필요한 사람: ${condP.join(', ')} — 아래 질문에 답하시거나 카드에서 고를 수 있어요.`);
    L.push(`_${FINAL}_`);
    say(L.join('\n'), [{ label: '할 일 보기', go: 'sec-todo' }, { label: '캘린더에 넣기', act: 'ics' }, { label: '가족에게 공유', act: 'share' }]);
    for (const { i, p, r } of all) { const ask = nextAsk(p, r, i, ctx.skipped); if (ask) { ctx.pending = { need: ask.need, target: i }; say(ask.q, ask.chips.map((t) => ({ label: t, send: t }))); break; } }
    if (total >= 0) out.focus = 'sec-todo';
  }
  return done();
}

function roadReply(ctx, i, today, say, done, out) {
  const p = ctx.people[i];
  const rm = roadmap(inputOf(p, today), 5);
  const L = [`**${labelOf(p)}** 앞으로 5년 일정이에요(${Y}년 규칙으로 계산한 추정).`];
  for (const y of rm.years) {
    const parts = [];
    if (y.general === 'yes') parts.push('일반검진' + (y.extras.length ? `(+${y.extras.map((e) => short(e).replace('정신건강검사 — ', '')).join('·')})` : ''));
    if (y.general === 'check') parts.push('일반검진(대상 해 확인)');
    if (y.cancer.length) parts.push(y.cancer.join('·') + ' 검진');
    if (y.cancerIfRisk.length) parts.push(`고위험군이면 ${y.cancerIfRisk.join('·')}`);
    if (y.vaccines.length) parts.push(y.vaccines.join('·'));
    L.push(`• ${y.year}년(${y.age}세${y.estimated ? '' : '·올해'}): ${parts.length ? parts.join(', ') : '국가검진 없음'}`);
  }
  L.push(`_${rm.note}_`);
  say(L.join('\n'), [{ label: '표로 보기', go: 'sec-road' }]);
  if (out) out.focus = 'sec-road';
  return done();
}

function prepReply(u, r, say, done) {
  let items = u.prepItems;
  if (!items.length && r) items = [...r.cancer.filter((c) => c.status === 'eligible').map((c) => c.name), ...(r.general.items || []).filter((x) => x.detail).map((x) => x.name)];
  const g = prepGuide(items);
  const L = [`**검진 준비물**${u.prepItems.length ? ` (${u.prepItems.join('·')})` : r ? ' (올해 받을 검사 기준)' : ''}`];
  for (const x of g) L.push(`• ${x.when}: ${x.text}`);
  L.push('• 복용 중인 약 이름을 적어 가면 문진이 빨라요.');
  say(L.join('\n'), [{ label: '어디서 받아요?', send: '검진 어디서 받아?' }]);
  return done();
}

function placesReply(u, ctx, say, done, itemsIn) {
  const items = itemsIn || (kindsIn(u.text).length ? kindsIn(u.text) : []);
  const r = searchPlaces({ region: u.text, items, limit: 5 });
  const g = placesGuide();
  const links = [{ label: '건강iN 검진기관 찾기', href: g.checkup.url }, { label: '예방접종도우미', href: g.vaccine.url }];
  if (r.found) {
    const L = [`**${r.sido}${r.sigungu ? ' ' + r.sigungu : ''} ${r.items.join('·')} 검진기관** ${r.total}곳 중 ${r.places.length}곳이에요(전화번호가 있고 여러 검진을 한 번에 받을 수 있는 곳 먼저).`];
    r.places.forEach((p) => L.push(`• **${p.name}**${p.phone ? ` ☎ ${p.phone}` : ''}${p.address ? `\n  ${p.address}` : ''}`));
    L.push(`_자료 기준 ${r.asOf}(공단 검진기관 목록·심평원 주소). 바뀌었을 수 있으니 가기 전에 전화로 검진 가능 여부와 예약을 확인하세요._`);
    const other = ['일반', '위암', '대장암', '유방암', '자궁경부암'].filter((k) => !r.items.includes(k)).slice(0, 3);
    say(L.join('\n'), [...other.map((k) => ({ label: `${k} 검진 되는 곳`, send: `${r.sido} ${r.sigungu} ${k} 검진 되는 곳` })), ...links]);
    return done();
  }
  if (r.need) {
    ctx.pending = { need: 'region', items: r.items };
    const chips = r.candidates ? r.candidates.slice(0, 6).map((c) => ({ label: `${c.sido.replace(/특별시|광역시|특별자치시|특별자치도/, '')} ${c.sigungu}`, send: `${c.sido} ${c.sigungu}` })) : ['서울 마포구', '수원시 영통구', '부산 해운대구'].map((t) => ({ label: t, send: t }));
    say(`${r.items.join('·')} 검진기관을 찾아 드릴게요. ${r.message}`, chips);
    return done();
  }
  say([
    `**${r.sido}${r.sigungu ? ' ' + r.sigungu : ''}** 목록에서 ${r.items.join('·')} 검진을 하는 곳을 찾지 못했어요. 이웃 시·군·구로 찾아보시거나 아래 공식 찾기를 써 보세요.`,
    `• 건강검진: ${g.checkup.how}`,
    `• 예방접종: ${g.vaccine.how}`,
    `• 문의: 국민건강보험공단 ${g.checkup.phone}`,
  ].join('\n'), links);
  return done();
}
