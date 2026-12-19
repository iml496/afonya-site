// Foglalt éjszakák: szallas.hu iCal + a saját adatbázis (D1, BOOKINGS)
export async function onRequestGet({ env }) {
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Budapest" });
  let ranges = [];
  let partial = false;

  // 1) iCal források (szallas.hu) – ICAL_URLS: vesszővel elválasztott linkek
  const urls = (env.ICAL_URLS || "").split(",").map(s => s.trim()).filter(Boolean);
  let failed = 0;
  for (const u of urls) {
    try {
      const r = await fetch(u, { headers: { "User-Agent": "afonya-site/1.0" } });
      if (!r.ok) throw new Error("HTTP " + r.status);
      ranges = ranges.concat(parseIcs(await r.text()));
    } catch {
      failed++;
    }
  }
  if (urls.length && failed === urls.length && !env.BOOKINGS) {
    return json({ ok: false, error: "A naptár most nem érhető el." }, 502);
  }
  if (failed > 0) partial = true;

  // 2) saját foglalások az adatbázisból
  if (env.BOOKINGS) {
    try {
      const { results } = await env.BOOKINGS.prepare(
        `SELECT checkin AS start, checkout AS end FROM bookings
         WHERE checkout > ?
           AND (status IN ('request', 'confirmed')
                OR (status = 'hold' AND expires_at > datetime('now')))`
      ).bind(today).all();
      ranges = ranges.concat(results);
    } catch {
      partial = true;
    }
  }

  // A távozás napja is foglalt naptári nap: így aznap új vendég nem érkezhet.
  ranges = ranges
    .filter(x => x.end > today)
    .map(x => ({ ...x, end: addDays(x.end, 1) }))
    .sort((a, b) => a.start.localeCompare(b.start));

  return json({ ok: true, ranges, partial, updated: new Date().toISOString() });
}

// start = első foglalt éjszaka, end = távozás napja (az az éjszaka már szabad)
function parseIcs(text) {
  const lines = text.replace(/\r/g, "").replace(/\n[ \t]/g, "").split("\n");
  const out = [];
  let ev = null;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") ev = {};
    else if (line === "END:VEVENT") {
      if (ev && ev.start && !ev.cancelled) {
        let end = ev.end;
        if (!end || end <= ev.start) end = addDays(ev.start, 1);
        out.push({ start: ev.start, end });
      }
      ev = null;
    } else if (ev) {
      if (line === "STATUS:CANCELLED") ev.cancelled = true;
      const m = line.match(/^(DTSTART|DTEND)[^:]*:(\d{4})(\d{2})(\d{2})/);
      if (m) ev[m[1] === "DTSTART" ? "start" : "end"] = `${m[2]}-${m[3]}-${m[4]}`;
    }
  }
  return out;
}

function addDays(iso, n) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
