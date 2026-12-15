// IndexedDB stores a structured clone of the non-extractable signing key.
// Neither the private key nor a long-lived control session crosses the bridge.
async function store(mode, operation) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("oscilla-local-identities", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("keys", { keyPath: "space" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error("STORAGE"));
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("keys", mode);
      let request;
      try { request = operation(tx.objectStore("keys")); }
      catch { tx.abort(); reject(new Error("STORAGE")); return; }
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = tx.onerror = () => reject(new Error("STORAGE"));
    });
  } finally { db.close(); }
}

export const identities = async () => (await store("readonly", keys => keys.getAll()))
  .map(({ name, space, created, pending }) => ({ name, space, created, pending })).sort((a,b) => b.created - a.created);

export const forget = space => store("readwrite", keys => keys.delete(space));

function encode(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

// A retry in this form may reuse its own unfinished request. Across reloads a
// pending identity must be selected explicitly, never recovered by name.
let unfinished;
export async function enter(request, space, name, minutes) {
  const selected = space || (unfinished?.name === name && unfinished.space);
  const pair = selected ? await store("readonly", keys => keys.get(selected)) : {
    ...await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]),
    name, created: Date.now(), space: "new_" + encode(crypto.getRandomValues(new Uint8Array(18))), pending: true,
  };
  if (!pair || pair.privateKey.extractable) throw new Error("STORAGE");
  const key = encode(await crypto.subtle.exportKey("spki", pair.publicKey));
  const choice = pair.pending ? { create: pair.name, create_id: pair.space } : { space: pair.space };
  const { nonce } = await request("challenge", { key, minutes, ...choice });
  const proof = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(nonce));
  if (!selected) {
    // A signed enter can commit even if its response is never delivered.
    await store("readwrite", keys => keys.add(pair));
    unfinished = { space: pair.space, name };
  }
  let visit;
  try { visit = await request("enter", { nonce, signature: encode(proof) }); }
  catch (error) {
    if (pair.pending && (error.message === "OFFLINE" || error instanceof SyntaxError)) throw new Error("PENDING");
    throw error;
  }
  if (pair.pending) {
    try {
      await store("readwrite", keys => {
        keys.put({ ...pair, space: visit.space, pending: false });
        return keys.delete(pair.space);
      });
    } catch {
      // Another tab might already be using this space. Keep the pending key.
      await request("leave", {}, visit.token).catch(() => {});
      throw new Error("PENDING");
    }
  }
  unfinished = undefined;
  return visit;
}
