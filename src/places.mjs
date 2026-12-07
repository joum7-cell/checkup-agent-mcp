// 검진기관 찾기 — 공단 검진기관 목록 + 심평원 주소·전화(scripts/build_places.py로 만든 data/places.json)
import { readFileSync } from 'node:fs';

const DATA = JSON.parse(readFileSync(new URL('../data/places.json', import.meta.url), 'utf8'));
export const PLACES_META = DATA.meta;
const P = DATA.places;

const n = (s) => String(s || '').replace(/\s/g, '');
const SIDO_ALIAS = {
  서울특별시: ['서울'], 경기도: ['경기'], 부산광역시: ['부산'], 인천광역시: ['인천'], 경상남도: ['경남'], 대구광역시: ['대구'], 경상북도: ['경북'],
  전북특별자치도: ['전북', '전라북도'], 광주광역시: ['광주'], 충청남도: ['충남'], 대전광역시: ['대전'], 충청북도: ['충북'], 전라남도: ['전남'],
  강원특별자치도: ['강원', '강원도'], 울산광역시: ['울산'], 제주특별자치도: ['제주'], 세종특별자치시: ['세종'],
};
// 시군구 이름 → [시도, 시군구]
const AREAS = [...new Set(P.map((p) => p.s + '|' + p.g))].filter((k) => !k.endsWith('|')).map((k) => k.split('|'));
const areaKeys = (g) => {
  const k = [n(g)];
  const m = g.match(/^(\S+?)시\s+(\S+구)$/); // 「수원시 영통구」 → 「수원영통구」, 「영통구」
  if (m) k.push(m[1] + m[2], m[2], m[1] + '시' + m[2]);
  if (/[시군]$/.test(g) && g.length > 2) k.push(g.slice(0, -1)); // 「평택시」 → 「평택」
  return k;
};
const NO_SGG = new Set([...new Set(P.map((p) => p.s))].filter((s) => P.filter((p) => p.s === s).every((p) => !p.g)));
const AREA_INDEX = AREAS.flatMap(([s, g]) => areaKeys(g).map((key) => ({ key, s, g }))).sort((a, b) => b.key.length - a.key.length);

const KIND_WORDS = [
  ['일반', /일반\s*(?:건강)?검진|건강검진/], ['위암', /위암|위\s*내시경|위\s*검사/], ['대장암', /대장/], ['간암', /간암|간\s*초음파/],
  ['유방암', /유방/], ['자궁경부암', /자궁/], ['폐암', /폐암|폐\s*CT/i],
];
export const kindsIn = (text) => KIND_WORDS.filter(([, re]) => re.test(text || '')).map(([k]) => k);

/** 글에서 지역을 찾는다. 「중구」처럼 여러 시도에 있으면 candidates를 돌려준다. */
export function findArea(text) {
  const t = n(text);
  const sido = Object.entries(SIDO_ALIAS).find(([full, al]) => t.includes(n(full)) || al.some((a) => t.includes(a)))?.[0];
  const hits = AREA_INDEX.filter((a) => t.includes(a.key) && (!sido || a.s === sido));
  if (!hits.length) return sido ? { sido, sigungu: NO_SGG.has(sido) ? '' : undefined } : null;
  const best = hits[0].key.length;
  const top = [...new Map(hits.filter((h) => h.key.length === best).map((h) => [h.s + h.g, h])).values()];
  if (top.length > 1) return { candidates: top.map((h) => ({ sido: h.s, sigungu: h.g })) };
  return { sido: top[0].s, sigungu: top[0].g };
}

// 심평원 자료에 지역번호 없이 적힌 번호(「430-5000」)는 시·도 지역번호를 붙인다. 15xx·16xx·18xx 대표번호는 그대로.
const AREA_CODE = { 서울특별시: '02', 부산광역시: '051', 대구광역시: '053', 인천광역시: '032', 광주광역시: '062', 대전광역시: '042', 울산광역시: '052', 세종특별자치시: '044',
  경기도: '031', 강원특별자치도: '033', 충청북도: '043', 충청남도: '041', 전북특별자치도: '063', 전라남도: '061', 경상북도: '054', 경상남도: '055', 제주특별자치도: '064' };
export function fixPhone(phone, sido) {
  const t = String(phone || '').trim();
  if (!/\d/.test(t)) return null;
  if (/^0/.test(t) || /^1[5-8]\d{2}-\d{4}$/.test(t)) return t;
  return AREA_CODE[sido] ? `${AREA_CODE[sido]}-${t}` : t;
}

const MAIN = ['일반', '위암', '대장암', '간암', '유방암', '자궁경부암', '폐암'];
const TYPE_RANK = { 종합병원: 0, 병원: 1, 보건기관: 2, 의원: 3, 한방기관: 4, 치과병원: 5 };

export function searchPlaces({ region, items = [], limit = 8 } = {}) {
  const base = { asOf: PLACES_META.source[0].date, sources: PLACES_META.source, note: '공공데이터(국민건강보험공단 검진기관 목록, 심평원 주소·전화) 기준이라 바뀌었을 수 있습니다. 가기 전에 전화로 검진 가능 여부와 예약을 확인하세요.' };
  const kinds = (Array.isArray(items) ? items : [items]).flatMap((x) => kindsIn(x).length ? kindsIn(x) : [x]).filter((k) => KIND_WORDS.some(([w]) => w === k));
  const want = kinds.length ? [...new Set(kinds)] : ['일반'];
  const area = findArea(region);
  if (!area) return { ...base, found: false, need: 'region', items: want, message: '어느 시·군·구에서 찾을지 알려 주세요(예: 서울 마포구, 수원시 영통구).' };
  if (area.candidates) return { ...base, found: false, need: 'sido', items: want, candidates: area.candidates, message: `「${area.candidates[0].sigungu}」는 여러 곳에 있습니다. 어느 시·도인지 알려 주세요: ${area.candidates.map((c) => c.sido).join(', ')}` };
  if (area.sigungu === undefined) return { ...base, found: false, need: 'sigungu', items: want, sido: area.sido, message: `${area.sido}의 어느 시·군·구인지 알려 주세요.` };
  const list = P.filter((p) => p.s === area.sido && p.g === area.sigungu && want.every((k) => p.k[k] === '내원'));
  const main = (p) => MAIN.filter((k) => p.k[k] === '내원').length;
  list.sort((a, b) => Number(!fixPhone(a.p)) - Number(!fixPhone(b.p)) || main(b) - main(a) || (TYPE_RANK[a.t] ?? 9) - (TYPE_RANK[b.t] ?? 9) || a.n.localeCompare(b.n, 'ko'));
  return {
    ...base, found: list.length > 0, sido: area.sido, sigungu: area.sigungu, items: want, total: list.length,
    places: list.slice(0, Math.max(1, Math.min(20, limit))).map((p) => ({ name: p.n, type: p.t, address: p.a || null, phone: fixPhone(p.p, p.s), kinds: Object.keys(p.k).filter((k) => p.k[k] === '내원') })),
  };
}

export function placesText(r) {
  if (!r.found && r.message) return r.message;
  if (!r.found) return `${r.sido}${r.sigungu ? ' ' + r.sigungu : ''}에서 ${r.items.join('·')} 검진을 하는 곳을 목록에서 찾지 못했습니다. 이웃 시·군·구로 찾거나 국민건강보험공단(1577-1000)에 물어보세요.`;
  const L = [`${r.sido}${r.sigungu ? ' ' + r.sigungu : ''} ${r.items.join('·')} 검진기관 ${r.total}곳 중 ${r.places.length}곳(여러 검진을 한 번에 받을 수 있는 곳 먼저):`];
  r.places.forEach((p, i) => L.push(`${i + 1}. ${p.name}(${p.type})${p.phone ? ` ☎ ${p.phone}` : ''}${p.address ? ` — ${p.address}` : ''}`));
  L.push(`※ 자료 기준 ${r.asOf}. ${r.note}`);
  return L.join('\n');
}
