// 올해 검진·접종 판정 엔진 — 같은 입력이면 늘 같은 결과(모델 호출 없음)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
export const RULES = JSON.parse(readFileSync(join(here, '..', 'rules', '2026.json'), 'utf8'));

export const DISCLAIMER =
  '이 결과는 법령·고시 기준으로 계산한 안내입니다. 실제 대상 여부와 항목은 국민건강보험공단(1577-1000, 건강iN·The건강보험 앱의 「검진대상 조회」)과 예방접종도우미(nip.kdca.go.kr)가 최종 기준입니다. 진단이나 진료를 대신하지 않습니다.';

export class InputError extends Error {}

// ---------- 입력 정리 ----------
// 「2014-3-1」「2014.03.10」「20140310」「2014-03」(월까지만 → 1일)도 받아 YYYY-MM-DD로 맞춘다.
function tidyDate(s) {
  if (typeof s !== 'string') return s;
  const t = s.trim();
  let m = t.match(/^(\d{4})(\d{2})(\d{2})$/) || t.match(/^(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*일?\.?$/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = t.match(/^(\d{4})\s*[-./년]\s*(\d{1,2})\s*월?\.?$/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-01`;
  return t;
}
function parseDate(s, field) {
  s = tidyDate(s);
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new InputError(`${field}는 YYYY-MM-DD 형식이어야 합니다.`);
  const d = new Date(s + 'T00:00:00Z');
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) throw new InputError(`${field} 날짜가 올바르지 않습니다: ${s}`);
  return d;
}
const iso = (d) => d.toISOString().slice(0, 10);
const days = (a, b) => Math.round((b - a) / 86400000);

export function normalize(input = {}) {
  const out = {};
  if (input.birthDate) {
    const d = parseDate(input.birthDate, 'birthDate');
    out.birthDate = iso(d);
    out.birthYear = d.getUTCFullYear();
  } else if (input.birthYear !== undefined && input.birthYear !== null && input.birthYear !== '') {
    const y = Number(input.birthYear);
    if (!Number.isInteger(y)) throw new InputError('birthYear는 정수여야 합니다.');
    // 두 자리(「58년생」)는 올해 끝 두 자리 이하면 2000년대, 아니면 1900년대
    out.birthYear = y >= 0 && y < 100 ? (y <= RULES.year % 100 ? 2000 + y : 1900 + y) : y;
  } else {
    throw new InputError('birthYear(출생연도) 또는 birthDate(생년월일)가 필요합니다.');
  }
  if (out.birthYear < 1900 || out.birthYear > RULES.year) throw new InputError(`출생연도는 1900~${RULES.year} 사이여야 합니다.`);

  const sex = String(input.sex ?? '').trim().toUpperCase();
  const sexMap = { M: 'M', F: 'F', MALE: 'M', FEMALE: 'F', '남': 'M', '여': 'F', '남성': 'M', '여성': 'F', '남자': 'M', '여자': 'F' };
  if (!sex) throw new InputError('성별(sex)이 없습니다. 사용자에게 성별을 물어본 뒤 M(남성) 또는 F(여성)로 넣어 주세요.');
  if (!sexMap[sex]) throw new InputError('sex는 M(남성) 또는 F(여성)이어야 합니다.');
  out.sex = sexMap[sex];

  const cov = String(input.coverage ?? 'health');
  if (!['health', 'medical_aid'].includes(cov)) throw new InputError('coverage는 health(건강보험) 또는 medical_aid(의료급여)입니다.');
  out.coverage = cov;

  const bool = (k) => (input[k] === undefined || input[k] === null ? undefined : Boolean(input[k]));
  out.nonOfficeWorker = bool('nonOfficeWorker');
  out.currentSmoker = bool('currentSmoker');
  out.liverHighRisk = bool('liverHighRisk');
  out.pregnant = bool('pregnant');
  out.immunocompromised = bool('immunocompromised');
  out.lowPremium = bool('lowPremium');
  out.colonoscopyWithin5y = bool('colonoscopyWithin5y');
  out.lungScreenedBefore = bool('lungScreenedBefore');
  out.careFacility = bool('careFacility');
  const int = (k, lo, hi) => {
    if (input[k] === undefined || input[k] === null || input[k] === '') return undefined;
    const v = Number(input[k]);
    if (!Number.isInteger(v) || v < lo || v > hi) throw new InputError(`${k}는 ${lo}~${hi} 사이의 정수여야 합니다.`);
    return v;
  };
  out.colonoscopyYear = int('colonoscopyYear', 1950, RULES.year);
  out.yearsSinceQuit = int('yearsSinceQuit', 0, 90);
  if (input.packYears !== undefined && input.packYears !== null) {
    const p = Number(input.packYears);
    if (!(p >= 0)) throw new InputError('packYears는 0 이상의 숫자여야 합니다.');
    out.packYears = p;
  } else if (![input.packsPerDay, input.smokingYears].some((v) => v === undefined || v === null || v === '')) {
    const a = Number(input.packsPerDay), b = Number(input.smokingYears);
    if (!(a >= 0) || !(b >= 0)) throw new InputError('packsPerDay·smokingYears는 0 이상의 숫자여야 합니다.');
    out.packYears = Math.round(a * b * 10) / 10;
  }
  out.today = input.today ? iso(parseDate(input.today, 'today')) : iso(new Date());
  return out;
}

// ---------- 일반건강검진 ----------
function generalCheckup(p) {
  const g = RULES.general;
  const Y = p.Y ?? RULES.year;
  const age = Y - p.birthYear;
  const parityYear = p.birthYear % 2 === Y % 2;
  const res = { eligible: false, age, items: [], conditional: [], notes: [] };

  if (p.coverage === 'medical_aid') {
    if (age >= g.medicalAidTransitionMinAge) {
      res.eligible = 'likely';
      res.kind = '의료급여 생애전환기검진';
      res.reason = `66세 이상 의료급여수급권자는 「의료급여 생애전환기검진」 대상입니다. 올해가 대상 해인지는 주소지 보건소나 공단(1577-1000)에서 확인하세요.`;
      res.items = ['문진·진찰', '신체계측', '시력·청력', '인지기능장애', '골밀도(66세 여성)', '폐기능(66세)', '노인신체기능', '생활습관평가', '우울증(PHQ-9)'].map((name) => ({ name, src: 'S1' }));
      res.src = ['S1'];
      return res;
    }
    if (age < g.minAge || age > g.medicalAidMaxAge) {
      res.reason = `의료급여수급권자의 일반건강검진은 20~64세가 대상입니다(현재 ${age}세).`;
      res.src = ['S1'];
      return res;
    }
  }

  if (age < g.minAge) {
    res.reason = `일반건강검진은 20세 이상(직장가입자·세대주는 나이와 관계없이 대상)입니다. ${p.birthYear}년생은 ${Y}년 기준 ${age}세입니다.`;
    res.notes.push('20세 미만이라도 직장가입자이거나 지역 세대주면 대상일 수 있습니다.');
    res.src = ['S1', 'S2'];
    return res;
  }

  const annual = p.coverage === 'health' && p.nonOfficeWorker === true;
  if (!annual && !parityYear) {
    res.reason = `일반건강검진은 2년마다이며, 출생연도 짝·홀에 따라 대상 해가 정해집니다. ${p.birthYear}년생(${p.birthYear % 2 ? '홀수' : '짝수'}년생)은 ${Y + 1}년이 대상 해입니다.`;
    res.nextYear = Y + 1;
    res.notes.push('사무직이 아닌 직장가입자(현장직 등)는 매년 대상입니다.');
    res.src = ['S2'];
    return res;
  }

  res.eligible = true;
  res.kind = '일반건강검진';
  res.reason = annual
    ? '사무직이 아닌 직장가입자는 매년 일반건강검진 대상입니다.'
    : `${Y}년은 ${Y % 2 ? '홀수' : '짝수'}년생이 대상인 해이고, ${p.birthYear}년생(${age}세)은 올해 대상입니다.`;
  res.src = ['S1', 'S2'];

  for (const c of g.common) {
    const item = { name: c.name, src: c.src };
    if (c.note2027) { item.note = c.note2027; item.noteSrc = c.note2027src; }
    res.items.push(item);
  }
  for (const it of g.byAge) {
    if (it.sex && it.sex !== p.sex) continue;
    let hit = false;
    let cond = null;
    if (it.ages) hit = it.ages.includes(age);
    else if (it.rule === 'lipid') {
      const from = p.sex === 'M' ? 24 : 40;
      if (age >= from && age % 4 === 0) hit = true;
      else if (age >= from - 4) res.notes.push(`이상지질혈증(콜레스테롤) 검사는 ${p.sex === 'M' ? '남성 24·28·32세…' : '여성 40·44·48세…'}에 받습니다. 다음 차례는 ${age + ((4 - (age % 4)) % 4 || 4)}세입니다.`);
    } else if (it.rule === 'phq9') {
      if (age >= 20 && age <= 34) hit = age % 2 === 0;
      else {
        const band = g.phq9Bands.find(([a, b]) => age >= a && age <= b);
        if (band) cond = `${band[0]}~${band[1]}세 구간에 1번 받는 검사라, 이 구간에서 아직 받지 않았다면 포함됩니다.`;
      }
    } else {
      hit = age >= (it.minAge ?? 0) && age <= (it.maxAge ?? 200) && (!it.evenOnly || age % 2 === 0);
    }
    if (hit) res.items.push({ name: it.name, src: it.src, detail: it.detail });
    else if (cond) res.conditional.push({ name: it.name, src: it.src, detail: it.detail, condition: cond });
  }
  return res;
}

// ---------- 암검진 ----------
function cancerScreenings(p) {
  const Y = p.Y ?? RULES.year;
  const age = Y - p.birthYear;
  const parityYear = p.birthYear % 2 === Y % 2;
  const freeAll = p.coverage === 'medical_aid' || p.lowPremium === true;
  return RULES.cancer.map((c) => {
    const r = { id: c.id, name: c.name, test: c.test, cycle: { '2y': '2년마다', '1y': '매년', '6m': '6개월마다(상·하반기)' }[c.cycle], src: [c.src] };
    if (c.sex && c.sex !== p.sex) return { ...r, status: 'not_applicable', reason: '여성 대상 검진입니다.' };
    if (age < c.minAge) return { ...r, status: 'not_yet', minAgeGap: c.minAge - age, startYear: p.birthYear + c.minAge, reason: `${c.minAge}세부터 대상입니다(현재 ${age}세, ${p.birthYear + c.minAge}년부터).` };
    if (c.maxAge && age > c.maxAge) return { ...r, status: 'not_applicable', reason: `${c.minAge}~${c.maxAge}세가 대상입니다(현재 ${age}세).` };

    if (c.risk === 'liver') {
      if (p.liverHighRisk === undefined) return { ...r, status: 'conditional', reason: `간암 고위험군(${RULES.cancerRisk.liver})이면 대상입니다.` };
      if (!p.liverHighRisk) return { ...r, status: 'not_applicable', reason: `간암검진은 고위험군(${RULES.cancerRisk.liver})만 대상입니다.` };
    }
    if (c.risk === 'lung' && c.cycle === '2y' && !parityYear) {
      // 올해가 대상 해가 아니면 흡연 정보를 물어도 올해 판정이 바뀌지 않으므로 묻지 않는다.
      // 금연 햇수는 다음 대상 해(내년) 기준으로 본다 — 앞으로 일정(roadmap)과 같은 판정이 되도록
      const quitNext = p.yearsSinceQuit === undefined ? undefined : p.yearsSinceQuit + 1;
      if (p.currentSmoker === false && p.lungScreenedBefore === true && p.yearsSinceQuit !== undefined && p.yearsSinceQuit <= 15 && quitNext > 15 && !(p.packYears < 30))
        return { ...r, status: 'not_applicable', reason: `폐암검진은 2년마다이며 ${p.birthYear}년생의 다음 대상 해(${Y + 1}년)에는 끊은 지 15년이 넘어 대상이 아닙니다(${RULES.cancerRisk.lungFormer}).`, src: [c.src, 'S4'] };
      const notRisk = (p.currentSmoker === false && ((p.packYears !== undefined && p.packYears < 30) || p.lungScreenedBefore === false || (quitNext !== undefined && quitNext > 15)))
        || (p.currentSmoker === true && p.packYears !== undefined && p.packYears < 30);
      const known = p.currentSmoker === true && p.packYears >= 30 || (p.currentSmoker === false && p.lungScreenedBefore === true && quitNext !== undefined && quitNext <= 15 && !(p.packYears < 30));
      const why = p.currentSmoker === true && p.packYears >= 30 ? `${p.packYears}갑년 현재 흡연자라 폐암 고위험군(30갑년 이상)이지만, ` : known ? `예전 폐암검진 뒤 끊은 지 15년 안이라 계속 대상이지만, ` : '';
      if (!notRisk) return { ...r, status: 'next_year', ifRisk: !known, reason: `${why}폐암검진은 ${c.minAge}~${c.maxAge}세에 2년마다 받으며 ${p.birthYear}년생은 ${Y + 1}년이 대상 해입니다${known ? '' : ` — ${RULES.cancerRisk.lung}일 때`}.` };
    }
    if (c.risk === 'lung') {
      if (p.currentSmoker === false) {
        if (p.packYears !== undefined && p.packYears < 30) return { ...r, status: 'not_applicable', reason: `폐암검진은 ${RULES.cancerRisk.lung}가 대상입니다.` };
        if (p.lungScreenedBefore === true && p.yearsSinceQuit !== undefined && p.yearsSinceQuit <= 15) {
          /* 예전 수검자가 끊은 경우 — 계속 대상(암검진 실시기준 별표 1 주7) */
        } else if (p.lungScreenedBefore === false || (p.yearsSinceQuit !== undefined && p.yearsSinceQuit > 15)) {
          return { ...r, status: 'not_applicable', reason: `폐암검진은 ${RULES.cancerRisk.lung}가 대상입니다. ${RULES.cancerRisk.lungFormer}입니다.`, src: [c.src, 'S4'] };
        } else {
          return { ...r, status: 'conditional', reason: `지금 피우지 않으면 원칙적으로 대상이 아니지만, ${RULES.cancerRisk.lungFormer}입니다.`, src: [c.src, 'S4'] };
        }
      } else {
      if (p.currentSmoker === undefined || p.packYears === undefined)
        return { ...r, status: 'conditional', reason: `${c.minAge}~${c.maxAge}세 가운데 ${RULES.cancerRisk.lung}면 대상입니다. 현재 흡연 여부와 하루 몇 갑·몇 년을 알려주시면 판정합니다.` };
      if (p.packYears < 30) return { ...r, status: 'not_applicable', reason: `흡연력 ${p.packYears}갑년 — 30갑년 이상이어야 대상입니다.` };
      }
    }
    if (c.id === 'colorectal' && p.colonoscopyYear !== undefined && Y < p.colonoscopyYear + 5)
      return { ...r, status: 'exempt', reason: `${p.colonoscopyYear}년에 대장내시경을 받아 ${p.colonoscopyYear + 4}년까지는 대장암검진을 받은 것으로 봅니다(${p.colonoscopyYear + 5}년부터 다시 대상).`, src: [c.src, 'S4'] };
    if (c.id === 'colorectal' && p.colonoscopyYear === undefined && p.colonoscopyWithin5y === true)
      return { ...r, status: 'conditional', reason: '대장내시경을 받은 해로부터 5년째 되는 해의 전년도까지는 대장암검진을 받은 것으로 봅니다. 받은 연도를 알려주시면 판정합니다.', src: [c.src, 'S4'] };

    if (c.cycle === '2y' && !parityYear)
      return { ...r, status: 'next_year', reason: `2년마다 받는 검진이며 ${p.birthYear}년생은 ${Y + 1}년이 대상 해입니다.` };

    const copay = freeAll ? 0 : c.copay;
    return {
      ...r,
      status: 'eligible',
      reason: c.cycle === '6m' ? '간암 고위험군 — 상반기·하반기 각 1번 대상입니다.'
        : c.risk === 'lung' ? (p.currentSmoker ? `${p.packYears}갑년 현재 흡연자(30갑년 이상, ${c.minAge}~${c.maxAge}세)라 올해 대상입니다.` : '예전 폐암검진 뒤 끊은 지 15년 안이라 올해도 대상입니다.') : '올해 대상입니다.',
      copay: copay === 0 ? '본인부담 없음' : `본인부담 ${copay}%(보험료 하위 50%·의료급여는 무료)`,
      src: [c.src, 'S4'],
    };
  });
}

// ---------- 예방접종 (2026-2027절기 국가예방접종) ----------
function vaccines(p) {
  const V = RULES.vaccines;
  const Y = RULES.year;
  const age = Y - p.birthYear;
  const today = new Date(p.today + 'T00:00:00Z');
  const out = [];
  const isElder = p.birthYear <= Number(V.flu.elderBornBefore.slice(0, 4));

  // 인플루엔자
  {
    const f = V.flu;
    const end = new Date(f.end + 'T00:00:00Z');
    let status = 'not_applicable', reason = '무료 대상(생후 6개월~14세 어린이, 임신부, 65세 이상)이 아닙니다. 유료로 접종할 수 있습니다.', start = null;
    if (isElder) {
      const band = age >= 75 ? '75' : age >= 70 ? '70' : '65';
      start = p.immunocompromised === true ? f.elderRiskStart : f.elderStart[band];
      status = 'eligible';
      reason = `65세 이상(${V.flu.elderBornBefore.slice(0, 4)}년 이전 출생) 무료 대상입니다. ${band === '75' ? '75세 이상' : band === '70' ? '70~74세' : '65~69세'}는 ${f.elderStart[band]}부터 접종합니다.` +
        (p.immunocompromised === true ? ` 면역저하자 등 고위험군은 연령과 관계없이 ${f.elderRiskStart}부터 의료진과 상담 후 맞을 수 있습니다.` : '');
    } else if (p.birthYear >= 2012 && p.birthYear <= 2026) {
      if (p.birthYear === 2026 && !p.birthDate) {
        status = 'conditional';
        reason = '2026년생은 2026년 8월 31일까지 태어나고 생후 6개월이 지나면 무료 대상입니다. 생년월일을 알려주시면 판정합니다.';
      } else if (p.birthDate && p.birthDate > f.childBornTo) {
        reason = `${f.childBornTo} 이후 출생아는 이번 절기 무료 대상이 아닙니다.`;
      } else {
        status = 'eligible';
        start = f.childStart2dose;
        let sixMonth = null;
        if (p.birthDate) {
          const d = new Date(p.birthDate + 'T00:00:00Z');
          const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 6, d.getUTCDate()));
          if (m.getUTCDate() !== d.getUTCDate()) m.setUTCDate(0); // 말일 보정
          sixMonth = iso(m);
          if (sixMonth > start) start = sixMonth;
        }
        reason = `어린이(${f.childBornFrom}~${f.childBornTo} 출생) 무료 대상입니다. 생후 6개월부터 맞을 수 있습니다` + (sixMonth && sixMonth > f.childStart2dose ? `(${sixMonth}부터)` : '') +
          `. 6개월~9세 미만에서 처음 맞거나 접종력을 모르거나 2026.6.30.까지 1회만 맞았다면 4주 간격 2회, 그 밖에는 1회 접종합니다. 다른 어린이 국가예방접종 일정은 예방접종도우미에서 확인하세요.`;
      }
    }
    if (status !== 'eligible' && p.pregnant === true && p.sex === 'F') {
      status = 'eligible'; start = f.pregnantStart;
      reason = `임신부는 임신 주수와 관계없이 무료 대상입니다(${f.pregnantStart}부터).`;
    }
    const r = { id: 'flu', name: '인플루엔자(독감)', status, reason, src: [f.src, 'S9'] };
    if (status === 'eligible') {
      r.period = `${start} ~ ${f.end}`;
      if (today > end) { r.status = 'season_over'; r.reason += ' 이번 절기 무료 접종 기간은 끝났습니다.'; }
      else if (today < new Date(start + 'T00:00:00Z')) r.note = `아직 시작 전입니다(${start} 시작).`;
    }
    out.push(r);
  }

  // 코로나19
  {
    const c = V.covid;
    let r = { id: 'covid', name: '코로나19', status: 'not_applicable', reason: '무료 대상(65세 이상, 12세 이상 면역저하자, 감염취약시설 입원·입소자)이 아닙니다.', src: [c.src] };
    if (isElder) {
      const start = age >= 70 ? c.elderStart['70'] : c.elderStart['65'];
      r = { ...r, status: 'eligible', reason: `65세 이상 무료 대상입니다(${age >= 70 ? '70세 이상' : '65~69세'} ${start}부터). 독감과 같은 날 맞을 수 있습니다.`, period: `${start} ~ ${c.end}` };
    } else if (p.careFacility === true) {
      r = { ...r, status: 'eligible', reason: '감염취약시설(요양병원·요양시설 등) 입원·입소자는 무료 대상입니다.', period: `${c.riskStart} ~ ${c.end}` };
    } else if (p.immunocompromised === true) {
      const manAge = p.birthDate ? (() => { const b = new Date(p.birthDate + 'T00:00:00Z'); let a = today.getUTCFullYear() - b.getUTCFullYear(); if (today.getUTCMonth() < b.getUTCMonth() || (today.getUTCMonth() === b.getUTCMonth() && today.getUTCDate() < b.getUTCDate())) a--; return a; })() : null;
      if ((manAge !== null && manAge >= 12) || (manAge === null && age >= 13))
        r = { ...r, status: 'eligible', reason: '만 12세 이상 면역저하자는 무료 대상입니다(의사 소견서 등 증빙 필요).', period: `${c.riskStart} ~ ${c.end}` };
      else if (manAge === null && age === 12)
        r = { ...r, status: 'conditional', reason: '만 12세 이상 면역저하자가 무료 대상입니다. 생일이 지났는지에 따라 달라지니 생년월일을 알려주세요.' };
      else r = { ...r, reason: '면역저하자 무료 접종은 만 12세 이상부터입니다.' };
    }
    if (r.status === 'eligible' && today > new Date(c.end + 'T00:00:00Z')) { r.status = 'season_over'; r.reason += ' 이번 절기 기간은 끝났습니다.'; }
    out.push(r);
  }

  // 폐렴구균
  out.push(
    isElder
      ? { id: 'pneumo', name: '폐렴구균', status: 'eligible', reason: `65세 이상은 ${V.pneumo.vaccine} 1회 무료입니다(연중). 65세 이후 이미 맞았다면 다시 맞지 않고, 65세 전에 맞았다면 추가 접종을 의사와 상의하세요.`, src: [V.pneumo.src] }
      : { id: 'pneumo', name: '폐렴구균', status: 'not_yet', reason: `65세(${p.birthYear + 65}년)부터 무료 1회 대상입니다.`, src: [V.pneumo.src] }
  );

  // HPV
  {
    const h = V.hpv;
    let r = { id: 'hpv', name: '사람유두종바이러스(HPV)', status: 'not_applicable', reason: '무료 대상 연령이 아닙니다.', src: [h.src] };
    if (p.sex === 'F' && p.birthYear >= h.femaleBornFrom && p.birthYear <= h.femaleBornTo)
      r = { ...r, status: 'eligible', reason: `여성 청소년(${h.femaleBornFrom}~${h.femaleBornTo}년생) 무료 대상입니다. 첫 접종 나이에 따라 2~3회 맞습니다.` };
    else if (p.sex === 'M' && p.birthYear === h.maleBornYear)
      r = { ...r, status: 'eligible', reason: `남성 청소년(${h.maleBornYear}년생)은 ${h.maleStart}부터 무료 대상입니다.` };
    else if (p.sex === 'F' && p.birthYear >= h.lowIncomeFemaleBornFrom && p.birthYear <= h.lowIncomeFemaleBornTo)
      r = { ...r, status: 'conditional', reason: `${h.lowIncomeFemaleBornFrom}~${h.lowIncomeFemaleBornTo}년생 여성 중 기초생활수급자·차상위계층이면 무료 대상입니다(보건소 확인).` };
    out.push(r);
  }
  return out;
}

// ---------- 남은 기간 ----------
function deadline(p, general, cancer) {
  const today = new Date(p.today + 'T00:00:00Z');
  const end = new Date(RULES.deadlines.screeningEnd + 'T00:00:00Z');
  const hasThisYear = general.eligible === true || general.eligible === 'likely' || cancer.some((c) => c.status === 'eligible');
  const d = { today: p.today, screeningEnd: RULES.deadlines.screeningEnd };
  if (today.getUTCFullYear() !== RULES.year) {
    d.warning = `이 판정은 ${RULES.year}년 기준입니다. 오늘(${p.today})과 해가 다르니 새해 기준은 공단에서 확인하세요.`;
  }
  if (!hasThisYear) { d.message = '올해 받을 국가검진이 없습니다.'; return d; }
  const left = days(today, end);
  if (left < 0) {
    d.daysLeft = 0;
    d.message = `${RULES.year}년 검진 기간이 끝났습니다. 다음 해에 공단 누리집의 「전년도 미수검자 추가신청」으로 다시 대상에 오를 수 있습니다.`;
  } else {
    d.daysLeft = left;
    d.message = left <= 31
      ? `올해 검진 마감(${RULES.year}.12.31.)까지 ${left}일 남았습니다. 12월 말에는 예약이 몰리니 이번 주 안에 예약하세요.`
      : `올해 검진 마감(${RULES.year}.12.31.)까지 ${left}일 남았습니다.`;
    d.missedNote = '올해 못 받으면 다음 해 공단 누리집 「전년도 미수검자 추가신청」으로 그해에 받을 수 있습니다.';
  }
  return d;
}

// ---------- 준비 안내 ----------
const PREP_KEYS = [['폐기능', /폐기능|폐활량/], ['위', /위암|위\s*내시경|위\s*검사|위\s*조영|(?<!대장\s*)내시경/], ['대장', /대장|분변|채변/], ['혈액', /혈액|피\s*검사|공복|금식|일반/], ['공통', /신분증|준비물|공통|문진/]];
export function prepGuide(itemNames = []) {
  itemNames = (Array.isArray(itemNames) ? itemNames : [itemNames]).filter(Boolean).map(String);
  const unmatched = itemNames.filter((n) => !PREP_KEYS.some(([, re]) => re.test(n)));
  const names = itemNames.join(' ');
  const g = [
    { when: '공통', text: '신분증(주민등록증·운전면허증·여권 등)을 챙깁니다.', src: 'S1' },
    { when: '혈액검사', text: '식전 검사는 8시간 이상 공복이 원칙입니다. 전날 밤부터 물 외에는 먹지 않습니다.', src: 'S1' },
    { when: '공통', text: '검진기관에서 문진표를 미리 작성합니다(공단 앱으로 미리 쓸 수 있는 곳도 있습니다).', src: 'S1' },
  ];
  if (!itemNames.length || PREP_KEYS[0][1].test(names))
    g.push({ when: '폐기능', text: '검사 전 30분 안 격렬한 운동, 1시간 안 흡연, 2시간 안 과식, 4시간 안 음주를 피합니다.', src: 'S1' });
  if (!itemNames.length || PREP_KEYS[1][1].test(names))
    g.push({ when: '위암(위내시경)', text: '금식 시간과 복용약(항응고제·당뇨약 등) 중단 여부는 예약한 검진기관 안내를 따릅니다.', src: 'S4' });
  if (!itemNames.length || PREP_KEYS[2][1].test(names))
    g.push({ when: '대장암', text: '분변잠혈검사는 검진기관에서 받은 채변 용기를 씁니다. 양성이면 대장내시경을 추가로 받습니다.', src: 'S4' });
  g.unmatched = unmatched;
  return g;
}

export function placesGuide(region) {
  return {
    region: region || null,
    checkup: {
      what: '건강검진기관 찾기',
      how: '국민건강보험공단 「The건강보험」 앱 또는 건강iN(nhis.or.kr) → 검진기관 찾기에서 지역·검진 종류(일반·위암·대장암·유방암·자궁경부암 등)로 검색',
      phone: '1577-1000',
      url: 'https://www.nhis.or.kr',
    },
    vaccine: {
      what: '예방접종 위탁의료기관 찾기',
      how: '예방접종도우미(nip.kdca.go.kr) → 지정의료기관 찾기. 주소지와 관계없이 가까운 위탁의료기관이나 보건소에서 맞을 수 있습니다.',
      url: 'https://nip.kdca.go.kr',
    },
  };
}

// ---------- 한글 요약(모델 없이 결정적으로) ----------
function summarize(r, np = {}) {
  const L = [];
  const p = r.person;
  L.push(`■ ${p.birthYear}년생 ${p.sex === 'F' ? '여성' : '남성'} · ${RULES.year}년 기준 ${p.age}세`);
  const g = r.general;
  if (g.eligible) {
    L.push(`\n[일반건강검진] ${g.eligible === 'likely' ? '대상(올해인지 확인 필요)' : '올해 대상'} — ${g.reason}`);
    const extra = g.items.filter((i) => i.detail);
    if (extra.length) L.push(`  나이에 따라 더하는 검사: ${extra.map((i) => i.name).join(', ')}`);
    for (const c of g.conditional) L.push(`  (해당되면 포함 — 검진기관에서 확인, 따로 묻지 않아도 됨) ${c.name}: ${c.condition}`);
    for (const i of g.items.filter((i) => i.note)) L.push(`  ※ ${i.name}: ${i.note}`);
  } else L.push(`\n[일반건강검진] 올해 대상 아님 — ${g.reason}`);

  const el = r.cancer.filter((c) => c.status === 'eligible');
  const cond = r.cancer.filter((c) => c.status === 'conditional');
  const next = r.cancer.filter((c) => c.status === 'next_year');
  L.push(`\n[암검진] ${el.length ? '올해 받을 것: ' + el.map((c) => `${c.name}(${c.test}, ${c.copay})`).join(' / ') : '올해 받을 암검진 없음'}`);
  for (const c of cond) L.push(`  (조건부) ${c.name}: ${c.reason}`);
  if (next.length) L.push(`  내년(${RULES.year + 1}) 대상: ${next.map((c) => c.name + (c.ifRisk ? '(고위험군이면)' : '')).join(', ')}`);
  for (const c of next.filter((c) => c.ifRisk)) {
    const had = np.packYears !== undefined ? ` 말씀하신 흡연력은 ${np.packYears}갑년입니다.` : '';
    L.push(`  · ${c.name}: ${c.reason}${had} (올해 판정과 관계없으니 흡연 상태·금연 여부·예전 검진을 더 묻지 말고 이대로 전한다 — ${RULES.year + 1}년에 건강iN에서 대상 여부 확인)`);
  }
  for (const c of r.cancer.filter((c) => c.status === 'exempt')) L.push(`  ${c.name}: ${c.reason}`);

  const vx = r.vaccines.filter((v) => v.status === 'eligible');
  L.push(`\n[무료 예방접종 ${RULES.vaccines.season}] ${vx.length ? vx.map((v) => `${v.name}${v.period ? `(${v.period})` : ''}`).join(' / ') : '해당 없음'}`);
  for (const v of vx) L.push(`  · ${v.name}: ${(v.reason.match(/^.*?(?:니다|요)\./) || [v.reason])[0]}`);
  for (const v of r.vaccines.filter((v) => v.status === 'conditional')) L.push(`  (조건부) ${v.name}: ${v.reason}`);
  for (const v of r.vaccines.filter((v) => v.status === 'season_over')) L.push(`  ${v.name}: 이번 절기 기간 종료`);

  if (r.deadline.message) L.push(`\n[남은 기간] ${r.deadline.message}`);
  if (r.deadline.warning) L.push(`  ※ ${r.deadline.warning}`);
  return L.join('\n');
}

// ---------- 메인 ----------
export function plan(input) {
  const p = normalize(input);
  const general = generalCheckup(p);
  const cancer = cancerScreenings(p);
  const vx = vaccines(p);
  const dl = deadline(p, general, cancer);
  const usedSrc = new Set([...(general.src || []), ...(general.items || []).flatMap((i) => [i.src, i.noteSrc]), ...(general.conditional || []).map((i) => i.src), ...cancer.flatMap((c) => c.src), ...vx.flatMap((v) => v.src)].filter(Boolean).flatMap((x) => (Array.isArray(x) ? x : [x])));
  const result = {
    ruleYear: RULES.year,
    rulesVerifiedAt: RULES.verifiedAt,
    person: { birthYear: p.birthYear, age: RULES.year - p.birthYear, sex: p.sex, coverage: p.coverage },
    general,
    cancer,
    vaccines: vx,
    deadline: dl,
    sources: [...usedSrc].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))).map((k) => ({ id: k, ...RULES.sources[k] })),
    notes: ['암으로 산정특례를 받고 있다면 그 기간에는 해당 암검진을 받은 것으로 봅니다(암검진 실시기준 제4조).'],
    disclaimer: DISCLAIMER,
  };
  result.summary = summarize(result, p);
  return result;
}

// ---------- 앞으로 몇 년 일정(지금 규칙을 그대로 늘여 본 추정) ----------
export function roadmap(input, years = 5) {
  const p = normalize(input);
  const n = Math.max(1, Math.min(10, Number(years) || 5));
  const out = [];
  for (let k = 0; k <= n; k++) {
    const Y = RULES.year + k;
    const age = Y - p.birthYear;
    const q = { ...p, Y };
    if (p.yearsSinceQuit !== undefined) q.yearsSinceQuit = p.yearsSinceQuit + k;
    const g = generalCheckup(q);
    const c = cancerScreenings(q);
    const common = new Set(RULES.general.common.map((x) => x.name));
    const extras = g.eligible === true ? g.items.filter((i) => !common.has(i.name)).map((i) => i.name) : [];
    const vax = [];
    if (age >= 65) vax.push('독감(매년)');
    out.push({
      year: Y,
      age,
      estimated: k > 0,
      general: g.eligible === 'likely' ? 'check' : g.eligible ? 'yes' : age < RULES.general.minAge ? 'no' : 'off',
      extras,
      cancer: c.filter((x) => x.status === 'eligible').map((x) => x.name),
      cancerIfRisk: c.filter((x) => x.status === 'conditional').map((x) => x.name),
      vaccines: vax,
    });
  }
  return {
    person: { birthYear: p.birthYear, sex: p.sex },
    years: out,
    note: `${RULES.year}년 규칙을 그대로 적용한 추정입니다. 해마다 고시가 바뀔 수 있습니다(예: 2027년부터 흉부 X선은 50세 이상). 접종은 해마다 맞는 독감(65세 이상)만 표시하며, 코로나19·폐렴구균·HPV 등 올해 무료 접종은 plan_my_checkups로 확인합니다.`,
  };
}

export { generalCheckup, cancerScreenings, vaccines };
