// Google Gemini, called straight from the phone with the owner's own key. The key is never part of this code.
const HOST = "https://generativelanguage.googleapis.com/v1beta/";
const IMAGE = ["gemini-nano-banana-2.1", "gemini-3.1-flash-image", "gemini-3-pro-image", "gemini-2.5-flash-image"], BEST = ["gemini-3-pro-image", ...IMAGE];
const TEXT = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash", "gemini-3-flash-preview", "gemini-2.5-flash"];
export const cfg = { key: "", models: null, best: false, spend: () => {} };
export class AIError extends Error { constructor(code, msg) { super(msg || code); this.code = code; } }

async function call(path, body, signal) {
  if (!cfg.key) throw new AIError("nokey");
  let r;
  for (let n = 0; ; n++) {
    try { r = await fetch(HOST + path, { method: body ? "POST" : "GET", signal, headers: { "x-goog-api-key": cfg.key, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body && JSON.stringify(body) }); }
    catch (e) { if (e.name === "AbortError") throw new AIError("cancelled"); throw new AIError("offline"); }
    if ((r.status === 503 || r.status === 500) && n < 2) { await new Promise(ok => setTimeout(ok, 1500 * (n + 1))); continue; }
    break;
  }
  const j = await r.json().catch(() => ({}));
  if (r.ok) return j;
  const m = j.error?.message || "", s = r.status;
  if (/api key|API_KEY/i.test(m) || s === 401) throw new AIError("badkey", m);
  if (s === 429) throw new AIError(/limit: 0|free_tier|billing|prepay|credit/i.test(m) ? "billing" : "busy", m);
  if (s === 403) throw new AIError(/billing/i.test(m) ? "billing" : "badkey", m);
  if (s === 400 && /location|region/i.test(m)) throw new AIError("billing", m);
  if (s === 404) throw new AIError("model", m);
  throw new AIError(s >= 500 ? "busy" : "failed", m);
}
export async function connect(key) {
  const was = cfg.key; cfg.key = key.trim();
  try { const names = []; let t = ""; do { const j = await call("models?pageSize=200" + (t && "&pageToken=" + t)); names.push(...(j.models || []).map(m => m.name.replace("models/", ""))); t = j.nextPageToken; } while (t);
    const text = TEXT.find(m => names.includes(m)) || names.find(m => /^gemini-[\d.]+-flash$/.test(m)), image = IMAGE.filter(m => names.includes(m));
    if (!text || !image.length) throw new AIError("model"); return cfg.models = { text, image: image[0], best: BEST.find(m => names.includes(m)) };
  } catch (e) { cfg.key = was; throw e; }
}
const b64 = b => new Promise((ok, no) => { const f = new FileReader; f.onload = () => ok(f.result.split(",")[1]); f.onerror = no; f.readAsDataURL(b); });
const parts = async list => Promise.all(list.map(async p => typeof p === "string" ? { text: p } : { inlineData: { mimeType: p.type || "image/jpeg", data: await b64(p) } }));
export async function json(list, signal) {
  const j = await call(`models/${cfg.models.text}:generateContent`, { contents: [{ role: "user", parts: await parts(list) }], generationConfig: { responseMimeType: "application/json" } }, signal);
  const u = j.usageMetadata || {}; cfg.spend(((u.promptTokenCount || 0) * 1.5 + ((u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0)) * 9) / 1e6);
  const t = (j.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text || "").join("");
  if (!t) throw new AIError("refused"); try { return JSON.parse(t.replace(/^```\w*|```$/g, "").trim()); } catch { throw new AIError("failed", "answer"); }
}
export async function picture(list, ratio, signal) {
  const model = cfg.best ? cfg.models.best : cfg.models.image;
  const j = await call(`models/${model}:generateContent`, { contents: [{ role: "user", parts: await parts(list) }], generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: ratio, ...(model.includes("2.5") ? {} : { imageSize: "1K" }) } } }, signal);
  cfg.spend(model.includes("pro") ? .14 : model.includes("3.1") ? .07 : .042);
  const d = (j.candidates?.[0]?.content?.parts || []).filter(p => p.inlineData && !p.thought).pop()?.inlineData;
  if (!d) throw new AIError("refused");
  const bin = atob(d.data), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
  return new Blob([a], { type: d.mimeType || "image/png" });
}
export const say = e => ({ nokey: "Add your Google key in Settings.", badkey: "Google doesn’t accept this key.", billing: "Turn on billing for this key at Google.", busy: "Google is busy. Try again in a minute.", offline: "No internet connection.", model: "This key has no image model.", refused: "Google declined this picture." }[e?.code] || "That didn’t work. Try again.");
