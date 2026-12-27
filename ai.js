// Google Gemini, called straight from the phone with the owner's own key. The key is never part of this code.
const HOST = "https://generativelanguage.googleapis.com/v1beta/";
const IMAGE = ["gemini-nano-banana-2.1", "gemini-3.1-flash-image", "gemini-3-pro-image", "gemini-2.5-flash-image"], BEST = ["gemini-3-pro-image", ...IMAGE];
const TEXT = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash", "gemini-3-flash-preview", "gemini-2.5-flash"];
export const cfg = { key: "", models: null, best: false, spend: () => {} };
export class AIError extends Error { constructor(code, msg) { super(msg || code); this.code = code; } }

const nap = ms => new Promise(ok => setTimeout(ok, ms));
function fail(s, m) {
  if (/api key|API_KEY/i.test(m) || s === 401) return new AIError("badkey", m);
  if (s === 429) return new AIError(/limit: 0|free_tier|billing|prepay|credit/i.test(m) ? "billing" : "busy", m);
  if (s === 403) return new AIError(/billing/i.test(m) ? "billing" : "badkey", m);
  if (s === 400 && /location|region/i.test(m)) return new AIError("billing", m);
  if (s === 404) return new AIError("model", m);
  return new AIError(s >= 500 ? "busy" : "failed", m);
}
/* One request. iPhones drop a request that stays silent for 60 seconds, so answers are streamed and a silent one is cut early. */
async function once(path, body, signal, quiet) {
  const c = new AbortController, stop = () => c.abort(); let t, slow = false;
  const alive = () => { clearTimeout(t); t = setTimeout(() => { slow = true; c.abort(); }, quiet); };
  if (signal?.aborted) throw new AIError("cancelled"); signal?.addEventListener("abort", stop); alive();
  try {
    const r = await fetch(HOST + path, { method: body ? "POST" : "GET", cache: "no-store", signal: c.signal, headers: { "x-goog-api-key": cfg.key, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body && JSON.stringify(body) });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw fail(r.status, (Array.isArray(j) ? j[0] : j)?.error?.message || ""); }
    if (!body) return await r.json();
    const out = { parts: [], usage: {} }, rd = r.body.getReader(), td = new TextDecoder; let buf = [];
    const eat = l => { if (!l.startsWith("data:")) return; const j = JSON.parse(l.slice(5)); if (j.error) throw fail(j.error.code || 500, j.error.message || ""); out.parts.push(...(j.candidates?.[0]?.content?.parts || [])); if (j.usageMetadata) out.usage = j.usageMetadata; };
    for (;;) { const { done, value } = await rd.read(); if (done) break; alive(); const L = td.decode(value, { stream: true }).split("\n"); buf.push(L[0]); for (let i = 1; i < L.length; i++) { eat(buf.join("")); buf = [L[i]]; } }
    eat(buf.join("") + td.decode()); return out;
  } catch (e) { if (e instanceof AIError) throw e; if (signal?.aborted) throw new AIError("cancelled"); console.warn(e); throw new AIError(navigator.onLine === false ? "offline" : "silent", slow ? "slow" : e.message); }
  finally { clearTimeout(t); signal?.removeEventListener("abort", stop); }
}
let woke = 0; document.addEventListener("visibilitychange", () => { if (!document.hidden) woke = Date.now(); });
async function call(models, body, signal, quiet) {
  if (!cfg.key) throw new AIError("nokey");
  const w = 1200 - (Date.now() - woke); if (w > 0) await nap(w); // iOS hangs requests sent right after returning from the photo picker
  let plain = false, last;
  for (let n = 0; n < models.length; n++) {
    try { return await once(`models/${models[n]}:streamGenerateContent?alt=sse`, plain ? { ...body, generationConfig: { ...body.generationConfig, thinkingConfig: undefined } } : body, signal, quiet); }
    catch (e) {
      if (e.code === "failed" && !plain && body.generationConfig.thinkingConfig) { plain = true; n--; continue; }
      if (e.code === "model" && last) throw last;
      if (!["busy", "silent"].includes(e.code)) throw e; last = e; if (n < models.length - 1) await nap(e.code === "busy" ? 2000 : 300);
    }
  }
  throw last;
}
export async function connect(key) {
  const was = cfg.key; cfg.key = key.trim();
  try { const names = []; let t = ""; do { const j = await once("models?pageSize=200" + (t && "&pageToken=" + t), null, null, 25000); names.push(...(j.models || []).map(m => m.name.replace("models/", ""))); t = j.nextPageToken; } while (t);
    const text = TEXT.find(m => names.includes(m)) || names.find(m => /^gemini-[\d.]+-flash$/.test(m)), image = IMAGE.filter(m => names.includes(m));
    if (!text || !image.length) throw new AIError("model"); return cfg.models = { text, image: image[0], best: BEST.find(m => names.includes(m)) };
  } catch (e) { cfg.key = was; throw e; }
}
const b64 = b => new Promise((ok, no) => { const f = new FileReader; f.onload = () => ok(f.result.split(",")[1]); f.onerror = no; f.readAsDataURL(b); });
const parts = async list => Promise.all(list.map(async p => typeof p === "string" ? { text: p } : { inlineData: { mimeType: p.type || "image/jpeg", data: await b64(p) } }));
export async function json(list, signal, think = "low") {
  const m = cfg.models.text, alt = TEXT.find(x => x !== m && !x.includes("2.5"));
  const j = await call([m, m, alt], { contents: [{ role: "user", parts: await parts(list) }], generationConfig: { responseMimeType: "application/json", thinkingConfig: { thinkingLevel: think, includeThoughts: true } } }, signal, think === "low" ? 30000 : 50000);
  const u = j.usage; cfg.spend(((u.promptTokenCount || 0) * 1.5 + ((u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0)) * 9) / 1e6);
  const t = j.parts.filter(p => !p.thought).map(p => p.text || "").join("");
  if (!t) throw new AIError("refused"); try { return JSON.parse(t.replace(/^```\w*|```$/g, "").trim()); } catch { throw new AIError("failed", "answer"); }
}
export async function picture(list, ratio, signal) {
  const model = cfg.best ? cfg.models.best : cfg.models.image;
  const j = await call([model, model], { contents: [{ role: "user", parts: await parts(list) }], generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: ratio, ...(model.includes("2.5") ? {} : { imageSize: "1K" }) } } }, signal, 58000);
  cfg.spend(model.includes("pro") ? .14 : model.includes("3.1") ? .07 : .042);
  const d = j.parts.filter(p => p.inlineData && !p.thought).pop()?.inlineData;
  if (!d) throw new AIError("refused");
  const bin = atob(d.data), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
  return new Blob([a], { type: d.mimeType || "image/png" });
}
export const say = e => ({ nokey: "Add your Google key in Settings.", badkey: "Google doesn’t accept this key.", billing: "Turn on billing for this key at Google.", busy: "Google is busy. Try again in a minute.", offline: "No internet connection.", silent: "Google didn’t answer. Try again.", model: "This key has no image model.", refused: "Google declined this picture." }[e?.code] || (e?.code === "failed" && e.message.length > 9 ? "Google: " + e.message.slice(0, 120) : "That didn’t work. Try again."));
