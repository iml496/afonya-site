// Foglalt éjszakák: szallas.hu iCal + a saját adatbázis (D1, BOOKINGS)
const MAX_ICAL_CHARS = 2000000;
export async function onRequestGet({ env }) {
  const { status, data } = await loadAvailability(env);
  const { ranges, partial, error, updated } = data;
  return json({ ok: data.ok, ranges, partial, error, updated }, status);
}

export async function loadAvailability(env) {
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Budapest" });
  let ranges = [];
  let partial = false;

  // 1) iCal források (szallas.hu) – ICAL_URLS: vesszővel elválasztott linkek
  const urls = (env.ICAL_URLS || "").split(",").map(s => s.trim()).filter(Boolean);
  let failed = 0;
  const feeds = [];
  for (let i = 0; i < urls.length; i++) {
    const original = urls[i];
    // Calendar providers sometimes give webcal:// links; Workers fetch requires HTTP(S).
    const u = original.replace(/^webcal:\/\//i, "https://");
    let host = null;
    let status = null;
    let contentType = null;
    try {
      host = new URL(u).host;
      const r = await fetch(u, {
        headers: { "User-Agent": "afonya-site/1.0" },
        signal: AbortSignal.timeout(12000),
      });
      status = r.status;
      contentType = r.headers.get("content-type");
      if (!r.ok) throw new Error("http_" + r.status);
      const declaredLength = Number(r.headers.get("content-length") || 0);
      if (declaredLength > MAX_ICAL_CHARS) throw new Error("feed_too_large");
      const body = await r.text();
      if (body.length > MAX_ICAL_CHARS) throw new Error("feed_too_large");
      if (!body.includes("BEGIN:VCALENDAR") || !body.includes("END:VCALENDAR")) {
        throw new Error("invalid_ical_response");
      }
      const parsed = parseIcs(body);
      ranges = ranges.concat(parsed);
      feeds.push({ source: i + 1, host, ok: true, status, contentType, bytes: body.length, events: parsed.length });
    } catch (error) {
      failed++;
      const reason = error?.name === "TimeoutError" ? "timeout" :
        error?.message?.startsWith("http_") ? error.message :
        error?.message === "invalid_ical_response" ? "invalid_ical_response" :
        error?.message === "feed_too_large" ? "feed_too_large" :
        error?.message === "unsupported_ical_recurrence" ? "unsupported_ical_recurrence" :
        error?.message === "invalid_ical_date" ? "invalid_ical_date" :
        error instanceof TypeError ? "invalid_url_or_network_error" : "fetch_failed";
      feeds.push({ source: i + 1, host, ok: false, status, contentType, error: reason });
      console.error("iCal feed failed", { source: i + 1, host, status, error: reason });
    }
  }
  // A booking calendar must be complete: no configured iCal feed or any failed
  // feed means we cannot safely advertise availability.
  if (failed > 0 || urls.length === 0) partial = true;

  // 2) saját foglalások az adatbázisból. D1 nélkül a naptár nem teljes.
  if (!env.BOOKINGS) {
    partial = true;
  } else {
    try {
      const { results } = await env.BOOKINGS.prepare(
        `SELECT checkin AS start, checkout AS end FROM bookings
         WHERE checkout > ?
           AND (
             status IN ('confirmed', 'payment_review')
             OR (status = 'request' AND COALESCE(expires_at, datetime(created_at, '+48 hours')) > datetime('now'))
             OR (status = 'hold' AND expires_at > datetime('now'))
           )`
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

  return {
    status: partial ? 503 : 200,
    data: {
      ok: !partial,
      ranges,
      partial,
      feeds,
      error: partial ? "A foglaltsági naptár nem ellenőrizhető teljes körűen." : undefined,
      updated: new Date().toISOString(),
    },
  };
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
        if (!end) end = addDays(ev.start, 1);
        else if (end <= ev.start) throw new Error("invalid_ical_date");
        out.push({ start: ev.start, end });
      }
      ev = null;
    } else if (ev) {
      if (/^(RRULE|RDATE|EXDATE|RECURRENCE-ID)(?:;|:)/i.test(line)) {
        throw new Error("unsupported_ical_recurrence");
      }
      if (line === "STATUS:CANCELLED") ev.cancelled = true;
      const m = line.match(/^(DTSTART|DTEND)[^:]*:(\d{4})(\d{2})(\d{2})/);
      if (m) {
        const date = `${m[2]}-${m[3]}-${m[4]}`;
        if (!isValidIcsDate(date)) throw new Error("invalid_ical_date");
        ev[m[1] === "DTSTART" ? "start" : "end"] = date;
      }
    }
  }
  return out;
}

function isValidIcsDate(value) {
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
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
