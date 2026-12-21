import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const path = "public/index.html";
let html = readFileSync(path, "utf8");

// Move embedded image payloads into separate static files. This keeps the HTML
// small and lets the browser genuinely defer gallery image downloads.
const imageDir = "public/images";
mkdirSync(imageDir, { recursive: true });
const imageFiles = new Map();
let nextImage = 1;
html = html.replace(/data:image\\/(jpeg|png|webp|gif);base64,([A-Za-z0-9+/=]+)/g, (match, mime, encoded) => {
  const key = mime + ":" + encoded;
  if (imageFiles.has(key)) return imageFiles.get(key);
  const extension = mime === "jpeg" ? "jpg" : mime;
  const filename = "photo-" + String(nextImage++).padStart(2, "0") + "." + extension;
  writeFileSync(imageDir + "/" + filename, Buffer.from(encoded, "base64"));
  const url = "/images/" + filename;
  imageFiles.set(key, url);
  return url;
});
console.log("Extracted " + imageFiles.size + " embedded images into static assets.");

function replaceExactlyOnce(before, after, label) {
  const first = html.indexOf(before);
  if (first < 0 || html.indexOf(before, first + before.length) >= 0) {
    throw new Error(`Expected exactly one occurrence of ${label}`);
  }
  html = html.slice(0, first) + after + html.slice(first + before.length);
}

replaceExactlyOnce(
  '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
  '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\r\n<meta name="description" content="Pihenjen az Őrség szívében, az Áfonya Vendégházban, Őriszentpéteren. Cserépkályhás nappali, felszerelt konyha, több hálószoba és hangulatos kert várja.">\r\n<meta name="robots" content="index,follow,max-image-preview:large">\r\n<meta name="theme-color" content="#2f5d3a">\r\n<meta property="og:type" content="website">\r\n<meta property="og:locale" content="hu_HU">\r\n<meta property="og:site_name" content="Áfonya Vendégház">\r\n<meta property="og:title" content="Áfonya Vendégház – Őriszentpéter, Őrség">\r\n<meta property="og:description" content="Pihenjen az Őrség szívében, az Áfonya Vendégházban. Ismerje meg a házat, a kertet és a környék látnivalóit.">\r\n<meta name="twitter:card" content="summary">',
  "SEO and social metadata"
);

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
  'msg.textContent = "Köszönjük! A foglalási kérését megkaptuk, hamarosan válaszolunk.";',
  'msg.textContent = d.guestEmailSent === false ? "A foglalási kérelmet rögzítettük, de az automatikus visszaigazoló e-mailt nem sikerült elküldeni. A szállásadó hamarosan visszajelez." : "Köszönjük! A foglalási kérését megkaptuk, hamarosan válaszolunk.";',
  "guest email delivery feedback"
);

replaceExactlyOnce(
  '  <p>📞 <a href="tel:+36000000000" id="tel">+36 00 000 0000</a></p>\r\n  <p>✉️ <a href="mailto:info@pelda.hu" id="mail">info@pelda.hu</a></p>',
  '  <p>Elérhetőség és közvetlen foglalás: <a href="https://szallas.hu/afonya-vendeghaz-oriszentpeter" target="_blank" rel="noopener">Áfonya Vendégház a Szallas.hu oldalon</a>.</p>',
  "placeholder contact details"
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

// Gallery photos are below the fold or inside the photo viewer: defer decode/paint.
html = html.replace(/<img\b(?![^>]*\bloading=)([^>]*)>/gi, '<img loading="lazy" decoding="async"$1>');

writeFileSync(path, html, "utf8");
console.log("Patched frontend: MAX_NIGHTS=14; calendar selection and submit require a complete availability response.");
// This build-time patch keeps the large image-heavy HTML source unchanged in Git.
