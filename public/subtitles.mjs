// English subtitles under the driver's Greek captions.
// Self-contained: watches #caption and #passengerCaption, never touches app.js state.
// Disable with ?subs=0 in the URL.

const CAPTION_IDS = ["caption", "passengerCaption"];
const DEBOUNCE_MS = 150;
const MAX_CHARS = 600;
const GREEK = /[\u0370-\u03ff\u1f00-\u1fff]/;

const enabled = new URLSearchParams(location.search).get("subs") !== "0";
const cache = new Map();     // Greek text -> English
const inflight = new Map();  // Greek text -> Promise<English | "">
const watchers = [];
let unavailable = false;     // server answered 204: translation is not configured

function captionText(el) {
  return (el.textContent || "").replace(/\s+/g, " ").trim();
}

function requestTranslation(text) {
  if (cache.has(text)) return Promise.resolve(cache.get(text));
  if (inflight.has(text)) return inflight.get(text);
  const pending = fetch("/api/translate", {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({text})
  })
    .then(async (res) => {
      if (res.status === 204) {
        unavailable = true;
        return "";
      }
      if (!res.ok) return "";
      const data = await res.json();
      const en = typeof data?.en === "string" ? data.en.trim() : "";
      if (en) {
        cache.set(text, en);
        if (cache.size > 200) cache.delete(cache.keys().next().value);
      }
      return en;
    })
    .catch(() => "")
    .finally(() => inflight.delete(text));
  inflight.set(text, pending);
  return pending;
}

function shutdown() {
  for (const w of watchers) {
    w.observer.disconnect();
    clearTimeout(w.timer);
    w.subtitle.remove();
  }
  watchers.length = 0;
}

function watch(caption) {
  const subtitle = document.createElement("p");
  subtitle.className = "subtitle-en";
  subtitle.lang = "en";
  subtitle.setAttribute("aria-hidden", "false");
  caption.after(subtitle);

  const w = {caption, subtitle, timer: 0, lastText: ""};

  const update = () => {
    const text = captionText(caption);
    if (text === w.lastText) return;
    // The caption changed: drop the old subtitle straight away.
    w.lastText = text;
    subtitle.textContent = "";
    clearTimeout(w.timer);
    if (!text || text.length > MAX_CHARS || !GREEK.test(text)) return;

    const cached = cache.get(text);
    if (cached) {
      subtitle.textContent = cached;
      return;
    }
    w.timer = setTimeout(async () => {
      const en = await requestTranslation(text);
      if (unavailable) return shutdown();
      // Race guard: only show it if the caption still says what we translated.
      if (en && captionText(caption) === text) subtitle.textContent = en;
    }, DEBOUNCE_MS);
  };

  w.observer = new MutationObserver(update);
  w.observer.observe(caption, {characterData: true, childList: true, subtree: true});
  watchers.push(w);
  update();
}

if (enabled && "MutationObserver" in window) {
  for (const id of CAPTION_IDS) {
    const el = document.getElementById(id);
    if (el) watch(el);
  }
}
