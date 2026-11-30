// Deacon Plate: reads a calendar file (.ics, the format Google Calendar's private link gives)
// and returns the busy times on one day. Handles weekly and daily repeating events (classes),
// skipped dates, single moved or cancelled classes, and all-day events.
(function (root) {
  'use strict';

  function unfold(text) {
    return String(text || '').replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  }

  // "DTSTART;TZID=America/New_York:20260826T100000" -> { name, params, value }
  function parseLine(line) {
    const i = line.indexOf(':');
    if (i < 0) return null;
    const left = line.slice(0, i).split(';');
    const params = {};
    for (const p of left.slice(1)) { const [k, v] = p.split('='); params[k.toUpperCase()] = v; }
    return { name: left[0].toUpperCase(), params, value: line.slice(i + 1) };
  }

  // Returns a local Date. Times with a Z are converted from UTC; times with a TZID or none are
  // read as wall-clock time on this computer (fine for a student whose calendar and laptop share a time zone).
  function parseDate(value, params) {
    const m = String(value).match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
    if (!m) return null;
    const [, y, mo, d, h, mi, s, z] = m;
    if (h === undefined || (params && params.VALUE === 'DATE')) return { date: new Date(+y, +mo - 1, +d), allDay: true };
    if (z) return { date: new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +(s || 0))), allDay: false };
    return { date: new Date(+y, +mo - 1, +d, +h, +mi, +(s || 0)), allDay: false };
  }

  function parseEvents(text) {
    const events = [];
    let ev = null;
    for (const raw of unfold(text)) {
      const line = raw.trim();
      if (line === 'BEGIN:VEVENT') { ev = { exdates: [] }; continue; }
      if (line === 'END:VEVENT') { if (ev && ev.start) events.push(ev); ev = null; continue; }
      if (!ev) continue;
      const p = parseLine(line);
      if (!p) continue;
      if (p.name === 'SUMMARY') ev.title = p.value.replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\n/g, ' ').trim();
      else if (p.name === 'DTSTART') { const d = parseDate(p.value, p.params); if (d) { ev.start = d.date; ev.allDay = d.allDay; } }
      else if (p.name === 'DTEND') { const d = parseDate(p.value, p.params); if (d) ev.end = d.date; }
      else if (p.name === 'DURATION') ev.duration = p.value;
      else if (p.name === 'RRULE') ev.rrule = Object.fromEntries(p.value.split(';').map((kv) => kv.split('=')));
      else if (p.name === 'EXDATE') p.value.split(',').forEach((v) => { const d = parseDate(v, p.params); if (d) ev.exdates.push(d.date); });
      else if (p.name === 'RECURRENCE-ID') { const d = parseDate(p.value, p.params); if (d) ev.recurrenceId = d.date; }
      else if (p.name === 'UID') ev.uid = p.value;
      else if (p.name === 'STATUS') ev.status = p.value.toUpperCase();
      else if (p.name === 'TRANSP') ev.transp = p.value.toUpperCase();
    }
    for (const e of events) {
      if (!e.end) {
        const dur = String(e.duration || '').match(/P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/);
        const mins = dur ? ((+dur[1] || 0) * 1440 + (+dur[2] || 0) * 60 + (+dur[3] || 0)) : (e.allDay ? 1440 : 60);
        e.end = new Date(e.start.getTime() + mins * 60000);
      }
    }
    return events;
  }

  const DAY = 86400000;
  const BYDAY = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
  const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const dayDiff = (a, b) => Math.round((midnight(b) - midnight(a)) / DAY);

  // Does a repeating event happen on this date?
  function occursOn(e, day) {
    const r = e.rrule;
    const start = midnight(e.start);
    if (day < start) return false;
    if (r.UNTIL) { const u = parseDate(r.UNTIL, {}); if (u && midnight(day) > midnight(u.date)) return false; }
    const interval = Math.max(1, parseInt(r.INTERVAL || '1', 10));
    const freq = (r.FREQ || '').toUpperCase();
    let hit = false;
    if (freq === 'DAILY') hit = dayDiff(start, day) % interval === 0;
    else if (freq === 'WEEKLY') {
      const days = r.BYDAY ? r.BYDAY.split(',').map((x) => BYDAY[x.slice(-2)]) : [e.start.getDay()];
      // weeks counted Monday to Sunday, like Google Calendar's default
      const weekStart = (d) => { const x = midnight(d); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
      hit = days.includes(day.getDay()) && (dayDiff(weekStart(start), weekStart(day)) / 7) % interval === 0;
    } else if (freq === 'MONTHLY') hit = day.getDate() === e.start.getDate();
    if (!hit) return false;
    if (r.COUNT) {
      let n = 0;
      for (let d = new Date(start); d <= day; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
        if (occursOn({ start: e.start, rrule: Object.assign({}, r, { COUNT: undefined }) }, d)) n += 1;
        if (n > +r.COUNT) return false;
      }
    }
    return !e.exdates || !e.exdates.some((x) => sameDay(x, day));
  }

  // Busy blocks on one day: [{ start, end, title }] in minutes after midnight, sorted.
  function busyOn(events, day) {
    day = midnight(day);
    const moved = new Set(events.filter((e) => e.recurrenceId).map((e) => e.uid + '|' + midnight(e.recurrenceId).getTime()));
    const out = [];
    for (const e of events) {
      if (e.status === 'CANCELLED' || e.transp === 'TRANSPARENT' || e.allDay) continue;
      let start;
      if (e.rrule && !e.recurrenceId) {
        if (!occursOn(e, day) || moved.has(e.uid + '|' + day.getTime())) continue;
        start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), e.start.getHours(), e.start.getMinutes());
      } else {
        if (!sameDay(e.start, day)) continue;
        start = e.start;
      }
      const len = Math.max(5, Math.round((e.end - e.start) / 60000));
      const s = start.getHours() * 60 + start.getMinutes();
      out.push({ start: s, end: Math.min(1440, s + len), title: e.title || 'Busy' });
    }
    return out.sort((a, b) => a.start - b.start);
  }

  const Cal = { parseEvents, busyOn };
  if (typeof module !== 'undefined' && module.exports) module.exports = Cal;
  else root.Cal = Cal;
})(typeof window !== 'undefined' ? window : globalThis);
