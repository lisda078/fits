// Google Gemini, called straight from the phone with the owner's own key. The key is never part of this code.
const HOST = "https://generativelanguage.googleapis.com/v1beta/";
const IMAGE = ["gemini-nano-banana-2.1", "gemini-3.1-flash-lite-image", "gemini-3.1-flash-image"], BEST = ["gemini-3-pro-image", ...IMAGE];
// gemini-3.8-flash is left out on purpose: often overloaded, answers can take minutes
const FAST = ["gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-3-flash-preview"], SMART = ["gemini-3.6-flash", "gemini-3-flash-preview", "gemini-3.5-flash-lite"];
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
async function once(path, body, signal, quiet, heard) {
  const c = new AbortController, stop = () => c.abort(); let t, slow = false;
  const alive = () => { clearTimeout(t); t = setTimeout(() => { slow = true; c.abort(); }, quiet); };
  if (signal?.aborted) throw new AIError("cancelled"); signal?.addEventListener("abort", stop); alive();
  try {
    const r = await fetch(HOST + path, { method: body ? "POST" : "GET", cache: "no-store", signal: c.signal, headers: { "x-goog-api-key": cfg.key, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body && JSON.stringify(body) });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw fail(r.status, (Array.isArray(j) ? j[0] : j)?.error?.message || ""); }
    if (!body) return await r.json();
    const out = { parts: [], usage: {} }, rd = r.body.getReader(), td = new TextDecoder; let buf = [];
    const eat = l => { if (!l.startsWith("data:")) return; const j = JSON.parse(l.slice(5)); if (j.error) throw fail(j.error.code || 500, j.error.message || ""); out.parts.push(...(j.candidates?.[0]?.content?.parts || [])); const w = j.promptFeedback?.blockReason || j.candidates?.[0]?.finishReason; if (w) out.why = w; if (j.usageMetadata) out.usage = j.usageMetadata; };
    for (;;) { const { done, value } = await rd.read(); if (done) break; alive(); heard?.(); const L = td.decode(value, { stream: true }).split("\n"); buf.push(L[0]); for (let i = 1; i < L.length; i++) { eat(buf.join("")); buf = [L[i]]; } }
    eat(buf.join("") + td.decode()); return out;
  } catch (e) { if (e instanceof AIError) throw e; if (signal?.aborted) throw new AIError("cancelled"); console.warn(e); throw new AIError(navigator.onLine === false ? "offline" : "silent", slow ? "slow" : e.message); }
  finally { clearTimeout(t); signal?.removeEventListener("abort", stop); }
}
let woke = 0; document.addEventListener("visibilitychange", () => { if (!document.hidden) woke = Date.now(); });
/* Ask the first model. If nothing has come back after `gap`, also ask the next one; the first full answer wins. */
async function call(models, body, signal, gap) {
  if (!cfg.key) throw new AIError("nokey");
  const w = 1200 - (Date.now() - woke); if (w > 0) await nap(w); // iOS hangs requests sent right after returning from the photo picker
  if (signal?.aborted) throw new AIError("cancelled");
  const all = new AbortController, stop = () => all.abort(); signal?.addEventListener("abort", stop);
  let next = 0, open = 0, talking = false, timer, worst;
  try {
    return await new Promise((ok, no) => {
      const go = () => {
        clearTimeout(timer); if (next >= models.length) { if (!open) no(worst); return; }
        const m = models[next++]; open++; timer = setTimeout(() => talking || go(), gap);
        const path = `models/${m}:streamGenerateContent?alt=sse`, heard = () => { talking = true; };
        once(path, body, all.signal, 58000, heard)
          .catch(e => { if (e.code !== "failed" || !body.generationConfig.thinkingConfig) throw e; return once(path, { ...body, generationConfig: { ...body.generationConfig, thinkingConfig: undefined } }, all.signal, 58000, heard); })
          .then(o => ok({ ...o, model: m }), e => { open--; talking = false; if (signal?.aborted) return no(new AIError("cancelled")); if (!["busy", "silent", "model", "failed"].includes(e.code)) return no(e); if (!worst || worst.code === "model") worst = e; go(); });
      };
      go();
    });
  } finally { clearTimeout(timer); signal?.removeEventListener("abort", stop); all.abort(); }
}
export async function connect(key) {
  const was = cfg.key; cfg.key = key.trim();
  try { const names = []; let t = ""; do { const j = await once("models?pageSize=200" + (t && "&pageToken=" + t), null, null, 25000); names.push(...(j.models || []).map(m => m.name.replace("models/", ""))); t = j.nextPageToken; } while (t);
    const text = SMART.find(m => names.includes(m)), image = IMAGE.filter(m => names.includes(m));
    if (!text || !image.length) throw new AIError("model"); return cfg.models = { text, image: image[0], best: BEST.find(m => names.includes(m)) };
  } catch (e) { cfg.key = was; throw e; }
}
const b64 = b => new Promise((ok, no) => { const f = new FileReader; f.onload = () => ok(f.result.split(",")[1]); f.onerror = no; f.readAsDataURL(b); });
const parts = async list => Promise.all(list.map(async p => typeof p === "string" ? { text: p } : { inlineData: { mimeType: p.type || "image/jpeg", data: await b64(p) } }));
const HARD = /SAFETY|PROHIBITED|BLOCK|SPII/; // a real refusal: never asked twice
const read = t => { t = t.replace(/^\s*```\w*|```\s*$/g, "").trim(); try { return JSON.parse(t); } catch { const a = t.search(/[[{]/), z = Math.max(t.lastIndexOf("}"), t.lastIndexOf("]")); try { return JSON.parse(t.slice(a, z + 1)); } catch { return null; } } };
export async function json(list, signal, think = "low") {
  const M = think === "low" ? FAST : SMART, body = { contents: [{ role: "user", parts: await parts(list) }], generationConfig: { responseMimeType: "application/json", thinkingConfig: { thinkingLevel: think, includeThoughts: true } } }; let why;
  for (const models of [[...M, ...M], [...M.slice(1), M[0]]]) { // an unreadable answer: ask once more, another model first
    const j = await call(models, body, signal, think === "low" ? 6000 : 14000), u = j.usage; cfg.spend(((u.promptTokenCount || 0) * 1.5 + ((u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0)) * 9) / 1e6);
    const v = read(j.parts.filter(p => !p.thought).map(p => p.text || "").join("")); if (v && typeof v === "object") return v;
    why = j.why; console.warn("no answer", j.model, why); if (HARD.test(why)) throw new AIError("refused", why);
  }
  throw new AIError("empty", why);
}
export async function picture(list, ratio, signal) {
  const M = cfg.best ? BEST : IMAGE, body = { contents: [{ role: "user", parts: await parts(list) }], generationConfig: { responseModalities: ["IMAGE"], thinkingConfig: { thinkingLevel: "minimal" }, imageConfig: { aspectRatio: ratio, imageSize: "1K" } } }; let d, why;
  for (const models of [M, [...M.slice(1), M[0]]]) { // Google now and then sends an empty answer for no reason: ask once more, another model first
    const j = await call(models, body, signal, cfg.best ? 45000 : 20000); d = j.parts.filter(p => p.inlineData && !p.thought).pop()?.inlineData;
    if (d) { cfg.spend(j.model.includes("pro") ? .14 : j.model === "gemini-3.1-flash-image" ? .07 : .042); break; }
    why = j.why; console.warn("no picture", j.model, why); if (HARD.test(j.why)) throw new AIError("refused", j.why);
  }
  if (!d) throw new AIError("empty", why);
  const bin = atob(d.data), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
  return new Blob([a], { type: d.mimeType || "image/png" });
}
export const say = e => ({ nokey: "Add your Google key in Settings.", badkey: "Google doesn’t accept this key.", billing: "Turn on billing for this key at Google.", busy: "Google is busy. Try again in a minute.", offline: "No internet connection.", silent: "Google didn’t answer. Try again.", model: "This key has no image model.", refused: `Google declined ${e?.piece || "this photo"}.`, empty: `${e?.piece || "This"} didn’t work. Try again.` + (e?.message && e.message !== "empty" ? ` (${e.message})` : ""), lost: `The photo of ${e?.piece || "this piece"} got lost. Please add it again.`, photo: "Couldn’t open this photo." }[e?.code] || (e?.code === "failed" && e.message.length > 9 ? "Google: " + e.message.slice(0, 120) : `That didn’t work. Try again. (${String(e?.name || "")} ${String(e?.message || "").slice(0, 80)})`));
