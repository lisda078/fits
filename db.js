// Everything lives in a database on this phone. Pictures are stored as blobs.
let p;
const open = () => p ??= new Promise((ok, no) => {
  const r = indexedDB.open("fits", 1);
  r.onupgradeneeded = () => { for (const s of ["items", "looks", "renders"]) r.result.createObjectStore(s, { keyPath: "id" }); r.result.createObjectStore("kv"); };
  r.onsuccess = () => { r.result.onclose = () => p = null; ok(r.result); }; r.onerror = () => { p = null; no(r.error); };
});
const run = async (store, mode, fn) => { const d = await open(); return new Promise((ok, no) => { let r; const t = d.transaction(store, mode); r = fn(t.objectStore(store)); t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(t.error || Error("storage")); }); };
export const all = s => run(s, "readonly", o => o.getAll());
export const get = (s, id) => run(s, "readonly", o => o.get(id));
export const put = (s, v, k) => run(s, "readwrite", o => k === undefined ? o.put(v) : o.put(v, k));
export const del = (s, id) => run(s, "readwrite", o => o.delete(id));
export const wipe = s => run(s, "readwrite", o => o.clear());
navigator.storage?.persist?.().catch(() => {});
