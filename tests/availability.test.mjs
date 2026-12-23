import test from "node:test";
import assert from "node:assert/strict";
import { loadAvailability, onRequestGet } from "../functions/api/availability.js";

const ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VEVENT",
  "DTSTART;VALUE=DATE:20300110",
  "DTEND;VALUE=DATE:20300112",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

function makeEnv({ icalUrls = "https://calendar.example/feed", all = async () => ({ results: [] }) } = {}) {
  return {
    ICAL_URLS: icalUrls,
    BOOKINGS: {
      prepare() {
        return {
          bind() {
            return { all };
          },
        };
      },
    },
  };
}

test("availability loader keeps feed diagnostics internal while public API omits them", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(ICS, {
    status: 200,
    headers: { "content-type": "text/calendar" },
  });
  try {
    const env = makeEnv();
    const internal = await loadAvailability(env);
    assert.equal(internal.status, 200);
    assert.equal(internal.data.feeds.length, 1);
    assert.equal(internal.data.feeds[0].ok, true);
    assert.deepEqual(internal.data.ranges, [
      { start: "2030-01-10", end: "2030-01-13" },
    ]);

    const publicResponse = await onRequestGet({ env });
    const publicData = await publicResponse.json();
    assert.equal(publicResponse.status, 200);
    assert.equal(publicData.ok, true);
    assert.equal("feeds" in publicData, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("availability fails closed when no iCal feed is configured", async () => {
  const result = await loadAvailability(makeEnv({ icalUrls: "" }));
  assert.equal(result.status, 503);
  assert.equal(result.data.ok, false);
  assert.equal(result.data.partial, true);
});

test("availability fails closed when an iCal feed cannot be fetched", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new TypeError("network unavailable");
  };
  try {
    const result = await loadAvailability(makeEnv());
    assert.equal(result.status, 503);
    assert.equal(result.data.ok, false);
    assert.equal(result.data.feeds.length, 1);
    assert.equal(result.data.feeds[0].ok, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("availability fails closed when the D1 booking query fails", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(ICS, { status: 200 });
  try {
    const env = makeEnv({
      all: async () => {
        throw new Error("D1 unavailable");
      },
    });
    const result = await loadAvailability(env);
    assert.equal(result.status, 503);
    assert.equal(result.data.ok, false);
    assert.equal(result.data.partial, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("availability fails closed when a feed contains unsupported recurrence rules", async () => {
  const originalFetch = globalThis.fetch;
  const recurringICS = ICS.replace("END:VEVENT", "RRULE:FREQ=WEEKLY\\r\\nEND:VEVENT");
  globalThis.fetch = async () => new Response(recurringICS, { status: 200 });
  try {
    const result = await loadAvailability(makeEnv());
    assert.equal(result.status, 503);
    assert.equal(result.data.ok, false);
    assert.equal(result.data.feeds[0].error, "unsupported_ical_recurrence");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("availability includes payment-review bookings as occupied ranges", async () => {
  const originalFetch = globalThis.fetch;
  let query = "";
  globalThis.fetch = async () => new Response(ICS, { status: 200 });
  const env = {
    ICAL_URLS: "https://calendar.example/feed",
    BOOKINGS: {
      prepare(sql) {
        query = sql;
        return {
          bind() {
            return {
              all: async () => ({ results: [{ start: "2030-01-20", end: "2030-01-22" }] }),
            };
          },
        };
      },
    },
  };
  try {
    const result = await loadAvailability(env);
    assert.equal(result.status, 200);
    assert.match(query, /status IN \\('confirmed', 'payment_review'\\)/);
    assert.ok(result.data.ranges.some(range =>
      range.start === "2030-01-20" && range.end === "2030-01-23"
    ));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
