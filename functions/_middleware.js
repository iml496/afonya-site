const MOBILE_OVERRIDES = `
/* Mobile booking panel: full-screen, safe-area aware and touch-friendly. */
@media (max-width: 640px) {
  #book { top: 0; }
  #book .bw {
    width: 100%;
    height: 100%;
    max-height: 100dvh;
    overflow-y: auto;
    overscroll-behavior: contain;
    border: 0;
    border-radius: 0;
    padding: calc(16px + env(safe-area-inset-top, 0px)) 14px calc(22px + env(safe-area-inset-bottom, 0px));
  }
  #book .cal { width: 100%; max-width: none; padding: 10px 8px 12px; }
  #book .cal .cg { gap: 2px; }
  #book .cal .d { min-height: 38px; border-radius: 7px; font-size: .9rem; }
  #book .cal .cn { width: 44px; height: 44px; flex: none; }
  #book .dv,
  #book input,
  #book select,
  #book textarea { font-size: 16px; max-width: 100%; }
}
`;

export async function onRequest({ next }) {
  const response = await next();
  const contentType = response.headers.get("content-type") || "";
  if (!contentType.includes("text/html")) return response;

  let collectingInlineScript = false;
  let scriptChunks = [];

  return new HTMLRewriter()
    .on("head", {
      element(element) {
        element.append("<style id=\"mobile-booking-overrides\">" + MOBILE_OVERRIDES + "</style>", { html: true });
      }
    })
    .on("script", {
      element(element) {
        collectingInlineScript = !element.hasAttribute("src");
        scriptChunks = [];
      },
      text(chunk) {
        if (!collectingInlineScript) return;
        scriptChunks.push(chunk.text);
        if (chunk.lastInTextNode) {
          const original = scriptChunks.join("");
          const updated = original.replace(
            "var MIN_NIGHTS = 2, MAX_NIGHTS = 60",
            "var MIN_NIGHTS = 2, MAX_NIGHTS = 14"
          );
          chunk.replace(updated);
          scriptChunks = [];
          collectingInlineScript = false;
        } else {
          chunk.replace("");
        }
      }
    })
    .transform(response);
}
