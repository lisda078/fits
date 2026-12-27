// Everything lives in a database on this phone. Pictures are stored as plain bytes, not as blobs:
// on iPhones a blob that is read from the database and saved again often becomes unreadable (WebKit bug 235687).
const isPic = v => v && typeof v === "object" && v.pic instanceof ArrayBuffer;
const packed = async v => v instanceof Blob ? { pic: await v.arrayBuffer(), type: v.type } : v;
const opened = async v => { if (isPic(v)) return new Blob([v.pic], { type: v.type }); if (!(v instanceof Blob)) return v; try { return new Blob([await v.arrayBuffer()], { type: v.type }); } catch (e) { console.warn("lost picture", e); return null; } };
const each = async (v, fn) => v && typeof v === "object" && !(v instanceof Blob) && !isPic(v) && !Array.isArray(v) ? Object.fromEntries(await Promise.all(Object.entries(v).map(async ([k, x]) => [k, await fn(x)]))) : fn(v);
let p;
const open = () => p ??= new Promise((ok, no) => {
  const r = indexedDB.open("fits", 1);
  r.onupgradeneeded = () => { for (const s of ["items", "looks", "renders"]) r.result.createObjectStore(s, { keyPath: "id" }); r.result.createObjectStore("kv"); };
  r.onsuccess = () => { r.result.onclose = () => p = null; ok(r.result); }; r.onerror = () => { p = null; no(r.error); };
});
const run = async (store, mode, fn) => { const d = await open(); return new Promise((ok, no) => { let r; const t = d.transaction(store, mode); r = fn(t.objectStore(store)); t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(t.error || Error("storage")); }); };
/* old records that still hold blobs are read and rewritten as bytes */
export const all = async s => { const L = await run(s, "readonly", o => o.getAll()); return Promise.all(L.map(async o => { const v = await each(o, opened); if (Object.values(o).some(x => x instanceof Blob)) await put(s, v).catch(e => console.warn(e)); return v; })); };
export const get = async (s, id) => { const o = await run(s, "readonly", t => t.get(id)), v = await each(o, opened); if (o instanceof Blob && v) await put(s, v, id).catch(e => console.warn(e)); return v; };
export const put = async (s, v, k) => { const w = await each(v, packed); return run(s, "readwrite", o => k === undefined ? o.put(w) : o.put(w, k)); };
export const del = (s, id) => run(s, "readwrite", o => o.delete(id));
export const wipe = s => run(s, "readwrite", o => o.clear());
navigator.storage?.persist?.().catch(() => {});
