import { readFileSync, writeFileSync } from "node:fs";

const path = "public/index.html";
let html = readFileSync(path, "utf8");

function replaceExactlyOnce(before, after, label) {
  const first = html.indexOf(before);
  if (first < 0 || html.indexOf(before, first + before.length) >= 0) {
    throw new Error(`Expected exactly one occurrence of ${label}`);
  }
  html = html.slice(0, first) + after + html.slice(first + before.length);
}

replaceExactlyOnce(
  "var MIN_NIGHTS = 2, MAX_NIGHTS = 60, SAME_DAY = false;",
  "var MIN_NIGHTS = 2, MAX_NIGHTS = 14, SAME_DAY = false;",
  "frontend maximum stay"
);

replaceExactlyOnce(
  'var booked = {}, a = null, b = null, lastLoad = 0, calMsg = "";',
  'var booked = {}, a = null, b = null, lastLoad = 0, calMsg = "", calendarReady = false, calendarLoading = false;',
  "calendar state"
);

replaceExactlyOnce(
  "function okIn(d){ return (SAME_DAY ? d >= TODAY : d > TODAY) && free(d, MIN_NIGHTS); }",
  "function okIn(d){ return calendarReady && (SAME_DAY ? d >= TODAY : d > TODAY) && free(d, MIN_NIGHTS + 1); }",
  "arrival availability guard"
);

replaceExactlyOnce(
  "function okOut(c){ if (!a) return false; var n = diff(a, c); return n >= MIN_NIGHTS && n <= MAX_NIGHTS && free(a, n); }",
  "function okOut(c){ if (!calendarReady || !a) return false; var n = diff(a, c); return n >= MIN_NIGHTS && n <= MAX_NIGHTS && free(a, n + 1); }",
  "departure availability guard"
);

replaceExactlyOnce(
  'h += \'</div><div class="cl2">Az áthúzott napok foglaltak. Minimum \' + MIN_NIGHTS + \' éjszaka.</div>\' + (calMsg ? \'<div class="cl2">\' + calMsg + "</div>" : "");',
  'h += \'</div><div class="cl2">Az áthúzott napok foglaltak. Minimum \' + MIN_NIGHTS + \', maximum \' + MAX_NIGHTS + \' éjszaka.</div>\' + (calendarLoading ? \'<div class="cl2">A foglaltsági naptár betöltése…</div>\' : "") + (calMsg ? \'<div class="cl2">\' + calMsg + "</div>" : "");',
  "calendar status text"
);

replaceExactlyOnce(
  `function loadCal(force){\r
  if (!force && Date.now() - lastLoad < 60000) return;\r
  lastLoad = Date.now();\r
  fetch("/api/availability").then(function(r){ return r.json(); }).then(function(d){\r
    if (!d.ok) throw 0;\r
    booked = {};\r
    d.ranges.forEach(function(r){ for (var x = r.start; x < r.end; x = addD(x, 1)) booked[x] = 1; });\r
    calMsg = "";\r
    if (a && !okIn(a)) { a = null; b = null; } else if (b && !okOut(b)) { b = null; }\r
    sync(); render();\r
  }).catch(function(){ calMsg = "A foglaltsági naptár most nem érhető el, ezért a foglalási kérést kézzel is ellenőrizzük."; render(); });\r
}`,
  `function loadCal(force){\r
  if (calendarLoading || (!force && calendarReady && Date.now() - lastLoad < 60000)) return;\r
  lastLoad = Date.now(); calendarLoading = true; calendarReady = false; booked = {}; calMsg = ""; render();\r
  fetch("/api/availability", {cache:"no-store"}).then(function(r){\r
    if (!r.ok) throw new Error("availability_http_" + r.status);\r
    return r.json();\r
  }).then(function(d){\r
    if (!d.ok || d.partial || !Array.isArray(d.ranges)) throw new Error("availability_incomplete");\r
    var nextBooked = {};\r
    d.ranges.forEach(function(r){\r
      if (!r || typeof r.start !== "string" || typeof r.end !== "string" || r.end <= r.start) throw new Error("availability_invalid_range");\r
      for (var x = r.start; x < r.end; x = addD(x, 1)) nextBooked[x] = 1;\r
    });\r
    booked = nextBooked; calendarReady = true; calendarLoading = false; calMsg = "";\r
    if (a && !okIn(a)) { a = null; b = null; } else if (b && !okOut(b)) { b = null; }\r
    sync(); render();\r
  }).catch(function(){\r
    booked = {}; calendarReady = false; calendarLoading = false; lastLoad = 0; a = null; b = null;\r
    calMsg = "A foglaltsági naptár jelenleg nem érhető el. Dátumot választani és foglalást küldeni most nem lehet.";\r
    sync(); render();\r
  });\r
}`,
  "calendar loading and fail-closed behavior"
);

replaceExactlyOnce(
  'if (n < MIN_NIGHTS) { msg.textContent = "Kérjük, válassza ki az érkezés és a távozás napját a naptárban."; return; }',
  'if (!calendarReady) { msg.textContent = "A foglaltsági naptár még nem ellenőrizhető. Kérjük, próbálja újra, ha a naptár betöltődött."; loadCal(true); return; }\r\n  if (n < MIN_NIGHTS || n > MAX_NIGHTS) { msg.textContent = "Kérjük, válasszon " + MIN_NIGHTS + " és " + MAX_NIGHTS + " éjszaka közötti időszakot."; return; }',
  "booking submit validation"
);


replaceExactlyOnce(
  \`    : a ? "Válassza ki a távozás napját (legalább " + MIN_NIGHTS + " éjszaka)."\r
    : "Válassza ki az érkezés napját. A foglalt napok nem választhatók, minimum " + MIN_NIGHTS + " éjszaka.";\`,
  \`    : a ? "Válassza ki a távozás napját (" + MIN_NIGHTS + "–" + MAX_NIGHTS + " éjszaka)."
    : "Válassza ki az érkezés napját. A foglalt napok nem választhatók (" + MIN_NIGHTS + "–" + MAX_NIGHTS + " éjszaka).";\`,
  "booking length helper text"
);

const styleEnd = "</style>";
if (html.split(styleEnd).length !== 2) throw new Error("Expected exactly one page style block");
const polish = `
/* Áfonya – subtle interaction and accessibility polish */
@keyframes afonya-hero-in {
  from { opacity: 0; transform: translateY(12px); }
  to { opacity: 1; transform: translateY(0); }
}
.hero .badge { animation: afonya-hero-in .65s ease both; animation-delay: .04s; }
.hero h1 { animation: afonya-hero-in .65s ease both; animation-delay: .12s; }
.hero p { animation: afonya-hero-in .65s ease both; animation-delay: .20s; }
.hero .btn { animation: afonya-hero-in .65s ease both; animation-delay: .28s; }
.btn, nav a.keep, .mos .all, .cal .cn {
  transition: transform .2s ease, box-shadow .2s ease, background-color .2s ease, border-color .2s ease;
}
.card, .pc, .ev {
  transition: transform .22s ease, box-shadow .22s ease, border-color .22s ease;
}
.cal .d:not(:disabled) { transition: background-color .15s ease, outline-color .15s ease; }
a:focus-visible, button:focus-visible, .mos>button:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 3px;
}
@media (hover:hover) and (pointer:fine) {
  .btn:hover, nav a.keep:hover, .mos .all:hover {
    transform: translateY(-2px);
    box-shadow: 0 8px 20px rgba(0,0,0,.16);
  }
  .card:hover, .pc:hover, .ev:hover {
    transform: translateY(-3px);
    box-shadow: 0 14px 32px rgba(0,0,0,.13);
    border-color: var(--green);
  }
  .cal .cn:not(:disabled):hover { transform: scale(1.05); }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    scroll-behavior: auto !important;
    animation-duration: .01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: .01ms !important;
  }
}
`;
html = html.replace(styleEnd, polish + "\n" + styleEnd);

writeFileSync(path, html, "utf8");
console.log("Patched frontend: MAX_NIGHTS=14; calendar selection and submit require a complete availability response.");
// This build-time patch keeps the large image-heavy HTML source unchanged in Git.
