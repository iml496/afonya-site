import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";

const path = "public/index.html";
let html = readFileSync(path, "utf8");

// Move embedded image payloads into separate static files. This keeps the HTML
// small and lets the browser genuinely defer gallery image downloads.
const imageDir = "public/images";
mkdirSync(imageDir, { recursive: true });
const imageFiles = new Map();
let nextImage = 1;
html = html.replace(/data:image\/(jpeg|png|webp|gif);base64,([A-Za-z0-9+/=]+)/g, (match, mime, encoded) => {
  const key = mime + ":" + encoded;
  if (imageFiles.has(key)) return imageFiles.get(key);
  const extension = mime === "jpeg" ? "jpg" : mime;
  const bytes = Buffer.from(encoded, "base64");
  // Content-addressed names prevent browsers/CDNs from reusing stale photos
  // when a gallery image changes between deployments.
  const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  const filename = "photo-" + digest + "." + extension;
  writeFileSync(imageDir + "/" + filename, bytes);
  nextImage++;
  const url = "/images/" + filename;
  imageFiles.set(key, url);
  return url;
});
if (/data:image\/(?:jpeg|png|webp|gif);base64,/i.test(html)) {
  throw new Error("Unconverted embedded image data URI remains in generated HTML");
}
console.log("Extracted " + imageFiles.size + " embedded images into content-hashed static assets.");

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
  
// Use the content-hashed hero image for rich link previews. PUBLIC_SITE_URL
// can be switched to the custom domain without changing the page source.
const publicSiteUrl = new URL(process.env.PUBLIC_SITE_URL || "https://afonya-site10.pages.dev").origin;
const heroImagePath = html.match(/\\.hero\\{[^}]*url\\((\\/images\\/[^)]+)\\)/)?.[1];
const socialImageTags = heroImagePath
  ? `\\r\\n<meta property="og:image" content="${publicSiteUrl}${heroImagePath}">\\r\\n<meta property="og:image:alt" content="Az Áfonya Vendégház az Őrségben">`
  : "";
replaceExactlyOnce(
  '<meta name="twitter:card" content="summary">',
  '<meta name="twitter:card" content="summary_large_image">' + socialImageTags,
  "large social preview image"
);

const lodgingSchema = {
  "@context": "https://schema.org",
  "@type": "LodgingBusiness",
  "name": "Áfonya Vendégház",
  "url": publicSiteUrl,
  "description": "Vendégház Őriszentpéteren, az Őrségben, cserépkályhás nappalival, felszerelt konyhával, több hálószobával és kerttel.",
  "address": {
    "@type": "PostalAddress",
    "streetAddress": "Alszer 23/a",
    "postalCode": "9941",
    "addressLocality": "Őriszentpéter",
    "addressCountry": "HU"
  },
  "amenityFeature": [
    { "@type": "LocationFeatureSpecification", "name": "Felszerelt konyha", "value": true },
    { "@type": "LocationFeatureSpecification", "name": "Cserépkályhás nappali", "value": true },
    { "@type": "LocationFeatureSpecification", "name": "Kert és filagória", "value": true },
    { "@type": "LocationFeatureSpecification", "name": "Tűzrakóhely", "value": true },
    { "@type": "LocationFeatureSpecification", "name": "Fedett terasz", "value": true }
  ]
};
replaceExactlyOnce(
  "</head>",
  '<script type="application/ld+json">' + JSON.stringify(lodgingSchema) + '</script>\\r\\n</head>',
  "LodgingBusiness structured data"
);


replaceExactlyOnce(
  '$("mail").textContent = EMAIL; $("mail").href = "mailto:" + EMAIL;',
  'if ($("mail")) { $("mail").textContent = EMAIL; $("mail").href = "mailto:" + EMAIL; }',
  "optional email link"
);

replaceExactlyOnce(
  '$("tel").textContent = PHONE; $("tel").href = "tel:" + PHONE.replace(/\\s/g, "");',
  'if ($("tel")) { $("tel").textContent = PHONE; $("tel").href = "tel:" + PHONE.replace(/\\s/g, ""); }',
  "optional phone link"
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

replaceExactlyOnce(
  "Az idegenforgalmi adót (a 18 éves vagy idősebb vendégek után, személyenként és éjszakánként) a helyszínen, készpénzben kell fizetni.",
  "Az idegenforgalmi adó pontos összegéről és fizetési módjáról a szállásadó ad tájékoztatást.",
  "tourist tax payment wording"
);

replaceExactlyOnce(
  '<label>Válassza ki az érkezés és a távozás napját</label><div id="cal" class="cal"></div>',
  '<label id="calendar-label">Válassza ki az érkezés és a távozás napját</label><div id="cal" class="cal" role="group" aria-labelledby="calendar-label"></div>',
  "calendar accessible name"
);

replaceExactlyOnce(
  'var tour=$("tour"),secs=[0,1,2].map(function(i){return $("s"+i)}),tb=tour.querySelectorAll(".tabs button");',
  'var tour=$("tour"),tourReturnFocus=null,bookingReturnFocus=null,secs=[0,1,2].map(function(i){return $("s"+i)}),tb=tour.querySelectorAll(".tabs button");',
  "modal focus restoration state"
);

replaceExactlyOnce(
  'function openT(id){tour.classList.add("on");document.body.style.overflow="hidden";tour.style.scrollBehavior="auto";var el=id&&$(id);tour.scrollTop=el?el.getBoundingClientRect().top-tour.getBoundingClientRect().top+tour.scrollTop-100:0;tour.style.scrollBehavior="";$("cl").focus()}',
  'function openT(id){tourReturnFocus=document.activeElement;tour.classList.add("on");document.body.style.overflow="hidden";tour.style.scrollBehavior="auto";var el=id&&$(id);tour.scrollTop=el?el.getBoundingClientRect().top-tour.getBoundingClientRect().top+tour.scrollTop-100:0;tour.style.scrollBehavior="";$("cl").focus()}',
  "photo dialog focus entry"
);

replaceExactlyOnce(
  'function closeT(){tour.classList.remove("on");document.body.style.overflow=""}',
  'function closeT(){tour.classList.remove("on");document.body.style.overflow="";if(tourReturnFocus&&tourReturnFocus.focus)tourReturnFocus.focus()}',
  "photo dialog focus return"
);

replaceExactlyOnce(
  'function openB(){bk.style.top=document.querySelector("header").getBoundingClientRect().height+"px";',
  'function openB(){bookingReturnFocus=document.activeElement;bk.style.top=document.querySelector("header").getBoundingClientRect().height+"px";',
  "booking dialog focus entry"
);

replaceExactlyOnce(
  'function closeB(){bk.classList.remove("on");document.body.style.overflow=""}',
  'function closeB(){bk.classList.remove("on");document.body.style.overflow="";if(bookingReturnFocus&&bookingReturnFocus.focus)bookingReturnFocus.focus()}',
  "booking dialog focus return"
);

replaceExactlyOnce(
  'document.addEventListener("keydown",function(e){if(e.key==="Escape"){closeT();closeB()}});',
  'function trapModalTab(e,modal){var nodes=modal.querySelectorAll(\'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])\');var first=nodes[0],last=nodes[nodes.length-1];if(!first){e.preventDefault();return}if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus()}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus()}}document.addEventListener("keydown",function(e){if(e.key==="Escape"){closeT();closeB();return}if(e.key==="Tab"){if(tour.classList.contains("on"))trapModalTab(e,tour);else if(bk.classList.contains("on"))trapModalTab(e,bk)}});',
  "modal keyboard focus containment"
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

// ---- Optional bot protection: Cloudflare Turnstile ----
const turnstileSiteKey = (process.env.TURNSTILE_SITEKEY || "").trim();
if (turnstileSiteKey) {
  if (!/^[0-9A-Za-z_-]{10,64}$/.test(turnstileSiteKey)) {
    throw new Error("TURNSTILE_SITEKEY has an unexpected format");
  }
  replaceExactlyOnce(
    '<button type="submit" class="btn go">',
    '<div id="ts" style="margin:0 0 14px;min-height:65px"></div>\r\n      <button type="submit" class="btn go">',
    "turnstile container"
  );
  replaceExactlyOnce(
    'website: $("hp").value',
    'website: $("hp").value, turnstile: tsToken()',
    "turnstile token in booking payload"
  );
  replaceExactlyOnce(
    '  btn.disabled = true; msg.textContent = "Küldés…";',
    '  if (!tsToken()) { msg.textContent = "Kérjük, várja meg az automatikus ellenőrzés befejezését, majd próbálja újra."; return; }\r\n  btn.disabled = true; msg.textContent = "Küldés…";',
    "turnstile client check"
  );
  replaceExactlyOnce(
    'function openB(){bookingReturnFocus=document.activeElement;',
    'function openB(){tsRender();bookingReturnFocus=document.activeElement;',
    "render turnstile when booking opens"
  );
  const helper = `var TS_KEY = ${JSON.stringify(turnstileSiteKey)}, tsId = null, tsTok = "";
function tsToken() { return tsTok; }
function tsReset() { tsTok = ""; try { if (window.turnstile && tsId !== null) window.turnstile.reset(tsId); } catch (x) {} }
function tsRender() {
  if (tsId !== null || !window.turnstile || !document.getElementById("ts")) return;
  tsId = window.turnstile.render("#ts", {
    sitekey: TS_KEY, language: "hu",
    callback: function (t) { tsTok = t; },
    "expired-callback": function () { tsTok = ""; },
    "error-callback": function () { tsTok = ""; }
  });
}
(function () {
  var s = document.createElement("script");
  s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  s.async = true; s.defer = true;
  s.onload = function () { if (bk.classList.contains("on")) tsRender(); };
  document.head.appendChild(s);
})();
`;
  replaceExactlyOnce(
    '$("f").addEventListener("submit", async function(ev){',
    helper + '$("f").addEventListener("submit", async function(ev){',
    "turnstile helpers"
  );
  replaceExactlyOnce(
    '} finally { btn.disabled = false; }',
    '} finally { btn.disabled = false; tsReset(); }',
    "turnstile reset after submit"
  );
  console.log("Turnstile widget enabled for the booking form.");
}

writeFileSync(path, html, "utf8");
console.log("Patched frontend: MAX_NIGHTS=14; calendar selection and submit require a complete availability response.");
// This build-time patch keeps the large image-heavy HTML source unchanged in Git.
