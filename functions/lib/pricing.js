const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function loadPriceTable(raw) {
  if (!raw) throw new Error("pricing_not_configured");
  let table;
  try { table = JSON.parse(raw); } catch { throw new Error("pricing_config_invalid_json"); }
  if (!table || table.version !== 1 || table.currency !== "HUF" ||
      !["accommodation_per_night", "per_guest_per_night"].includes(table.rateUnit) ||
      !Array.isArray(table.weekendDays) || !table.weekendDays.length ||
      table.weekendDays.some(day => !Number.isInteger(day) || day < 0 || day > 6) ||
      new Set(table.weekendDays).size !== table.weekendDays.length ||
      !Array.isArray(table.guestBands) || !table.guestBands.length) {
    throw new Error("pricing_config_invalid");
  }
  const sortedBands = [...table.guestBands].sort((a, b) => a.minGuests - b.minGuests);
  for (let i = 1; i < sortedBands.length; i++) {
    if (sortedBands[i].minGuests <= sortedBands[i - 1].maxGuests) {
      throw new Error("pricing_config_overlapping_guest_bands");
    }
  }
  for (const band of table.guestBands) {
    if (!Number.isInteger(band.minGuests) || !Number.isInteger(band.maxGuests) ||
        band.minGuests < 1 || band.maxGuests < band.minGuests ||
        !validRate(band.weekdayHuf) || !validRate(band.weekendHuf)) {
      throw new Error("pricing_config_invalid_band");
    }
    if (band.specialPeriods !== undefined && !Array.isArray(band.specialPeriods)) {
      throw new Error("pricing_config_invalid_special_periods");
    }
    const periods = [...(band.specialPeriods || [])].sort((a, b) => a.from.localeCompare(b.from));
    for (let i = 1; i < periods.length; i++) {
      if (periods[i].from < periods[i - 1].to) throw new Error("pricing_config_overlapping_special_periods");
    }
    for (const period of band.specialPeriods || []) {
      if (!validDate(period.from) || !validDate(period.to) ||
          period.to <= period.from || !validRate(period.weekdayHuf) || !validRate(period.weekendHuf)) {
        throw new Error("pricing_config_invalid_special_period");
      }
    }
  }
  if (!table.touristTax ||
      !Number.isSafeInteger(table.touristTax.perAdultPerNightHuf) ||
      table.touristTax.perAdultPerNightHuf < 0 ||
      !Number.isInteger(table.touristTax.ageThreshold) ||
      table.touristTax.ageThreshold < 1) {
    throw new Error("pricing_config_invalid_tax");
  }
  return table;
}

export function calculateBookingPrice(table, { checkin, checkout, guests, adults }) {
  if (!validDate(checkin) || !validDate(checkout) || checkout <= checkin ||
      !Number.isInteger(guests) || guests < 1 || guests > 12 ||
      !Number.isInteger(adults) || adults < 0 || adults > guests) {
    throw new Error("invalid_booking_details");
  }
  const band = table.guestBands.find(x => guests >= x.minGuests && guests <= x.maxGuests);
  if (!band) throw new Error("guest_band_not_configured");

  const nights = Math.round((Date.parse(checkout + "T00:00:00Z") - Date.parse(checkin + "T00:00:00Z")) / 86400000);
  if (nights < 1 || nights > 14) throw new Error("invalid_night_count");

  const nightly = [];
  let accommodationHuf = 0;
  for (let i = 0; i < nights; i++) {
    const date = new Date(Date.parse(checkin + "T00:00:00Z") + i * 86400000).toISOString().slice(0, 10);
    const special = (band.specialPeriods || []).find(p => date >= p.from && date < p.to);
    const weekday = new Date(date + "T00:00:00Z").getUTCDay();
    const isWeekend = table.weekendDays.includes(weekday);
    const baseRateHuf = isWeekend
      ? (special?.weekendHuf ?? band.weekendHuf)
      : (special?.weekdayHuf ?? band.weekdayHuf);
    const amountHuf = table.rateUnit === "per_guest_per_night"
      ? baseRateHuf * guests
      : baseRateHuf;
    if (!Number.isSafeInteger(amountHuf)) throw new Error("invalid_nightly_total");
    nightly.push({ date, baseRateHuf, amountHuf, specialRate: Boolean(special) });
    accommodationHuf += amountHuf;
  }

  const touristTaxRate = table.touristTax.perAdultPerNightHuf;
  const touristTaxHuf = touristTaxRate * adults * nights;
  const totalHuf = accommodationHuf + touristTaxHuf;
  if (!Number.isSafeInteger(totalHuf) || totalHuf <= 0) throw new Error("invalid_total");

  return {
    currency: "HUF",
    guests,
    nights,
    accommodationHuf,
    touristTax: { ratePerAdultPerNightHuf: touristTaxRate, adults, amountHuf: touristTaxHuf },
    totalHuf,
    nightly,
  };
}

function validDate(value) {
  if (!DATE_RE.test(value || "")) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validRate(value) {
  return Number.isSafeInteger(value) && value > 0;
}
