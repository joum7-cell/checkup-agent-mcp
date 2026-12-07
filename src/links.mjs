// 판정 결과를 「행동」으로 잇는 링크 — 캘린더 파일(.ics), 구글 캘린더, 가족에게 보낼 결과 링크
import { plan, RULES } from './engine.mjs';

const KEYS = ['label', 'birthYear', 'birthDate', 'sex', 'coverage', 'nonOfficeWorker', 'currentSmoker', 'packYears', 'packsPerDay', 'smokingYears', 'yearsSinceQuit', 'lungScreenedBefore', 'liverHighRisk', 'colonoscopyYear', 'colonoscopyWithin5y', 'lowPremium', 'pregnant', 'immunocompromised', 'careFacility'];
export const PUBLIC_URL = (process.env.PUBLIC_URL || 'https://checkup-agent-168-107-48-194.sslip.io/').replace(/\/?$/, '/');

const pick = (p) => Object.fromEntries(KEYS.filter((k) => p[k] !== undefined && p[k] !== null).map((k) => [k, p[k]]));
// 웹 화면의 #p= 과 같은 형식(UTF-8 JSON → base64 → URL 인코딩)
export const encodePeople = (people) => encodeURIComponent(Buffer.from(JSON.stringify(people.map(pick))).toString('base64'));
export function decodePeople(s) {
  try {
    const v = JSON.parse(Buffer.from(decodeURIComponent(String(s || '')), 'base64').toString('utf8'));
    return Array.isArray(v) ? v.slice(0, 8).filter((p) => p && typeof p === 'object').map(pick) : [];
  } catch { return []; }
}

const ymd = (s) => s.replace(/-/g, '');
const nextDay = (s) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
const esc = (s) => String(s).replace(/[\\,;]/g, (c) => '\\' + c).replace(/\n/g, '\\n');

/** 사람들의 판정으로 캘린더 일정(마감 7일 전 알림)을 만든다. today는 시험용. */
export function calendarEvents(people, today) {
  const rs = people.map((p) => ({ label: p.label || `${p.birthYear || String(p.birthDate).slice(0, 4)}년생`, r: plan({ ...p, label: undefined, today }) }));
  const ev = [];
  const who = rs.filter(({ r }) => r.general.eligible || r.cancer.some((c) => c.status === 'eligible')).map((x) => x.label);
  if (who.length) ev.push({ uid: `deadline-${RULES.year}`, date: RULES.deadlines.screeningEnd, title: `국가건강검진 마감(${who.join(', ')})`, desc: '올해 국가건강검진·암검진 마감일입니다. 12월 말에는 예약이 몰리니 미리 예약하세요. 대상 확인: 국민건강보험공단 1577-1000' });
  rs.forEach(({ label, r }, i) => r.vaccines.filter((v) => v.status === 'eligible' && v.period).forEach((v) => {
    const [s, e] = v.period.split(' ~ ');
    const t = today || new Date().toISOString().slice(0, 10);
    if (t < s) ev.push({ uid: `vx-start-${i}-${v.id}`, date: s, title: `${label} ${v.name} 무료접종 시작`, desc: `접종 기간 ${v.period}` });
    ev.push({ uid: `vx-${i}-${v.id}`, date: e, title: `${label} ${v.name} 무료접종 마감`, desc: `접종 기간 ${v.period}` });
  }));
  return ev;
}

export function icsText(events) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//checkup-agent//KO', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:올해 검진·접종'];
  for (const e of events) L.push('BEGIN:VEVENT', `UID:${e.uid}@checkup-agent`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${ymd(e.date)}`, `DTEND;VALUE=DATE:${ymd(nextDay(e.date))}`, `SUMMARY:${esc(e.title)}`, `DESCRIPTION:${esc(e.desc)}`, 'BEGIN:VALARM', 'TRIGGER:-P7D', 'ACTION:DISPLAY', `DESCRIPTION:${esc(e.title)}`, 'END:VALARM', 'END:VEVENT');
  L.push('END:VCALENDAR');
  return L.join('\r\n') + '\r\n';
}

const google = (e) => `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(e.title)}&dates=${ymd(e.date)}/${ymd(nextDay(e.date))}&details=${encodeURIComponent(e.desc)}`;

/** 에이전트가 사용자에게 그대로 건넬 링크 묶음 */
export function linksFor(people, today, base = PUBLIC_URL) {
  const enc = encodePeople(people);
  const ev = calendarEvents(people, today);
  const out = { web: `${base}#p=${enc}` };
  if (ev.length) { out.calendar = `${base}ics?p=${enc}`; out.googleCalendar = google(ev[0]); out.events = ev.map(({ date, title }) => ({ date, title })); }
  return out;
}

export function linksText(l) {
  const L = [`결과 화면(가족에게 보내기 좋음): ${l.web}`];
  if (l.calendar) {
    L.push(`캘린더에 넣기(마감 7일 전 알림, 일정 ${l.events.length}개): ${l.calendar}`);
    L.push(`(구글 캘린더를 쓰면 — 가장 가까운 일정 하나: ${l.googleCalendar})`);
  }
  return L.join('\n');
}
