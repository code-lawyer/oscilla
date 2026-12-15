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
      const request = operation(tx.objectStore("keys"));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = tx.onerror = () => reject(new Error("STORAGE"));
    });
  } finally { db.close(); }
}

export const identities = async () => (await store("readonly", keys => keys.getAll()))
  .map(({ name, space, created }) => ({ name, space, created })).sort((a,b) => b.created - a.created);

export const forget = space => store("readwrite", keys => keys.delete(space));

function encode(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export async function enter(request, space, name, minutes) {
  const pair = space ? await store("readonly", keys => keys.get(space)) :
    await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  if (!pair || pair.privateKey.extractable) throw new Error("STORAGE");
  const key = encode(await crypto.subtle.exportKey("spki", pair.publicKey));
  const choice = space ? { space } : { create: name };
  const { nonce } = await request("challenge", { key, minutes, ...choice });
  const proof = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(nonce));
  const visit = await request("enter", { nonce, signature: encode(proof) });
  if (!space) {
    try {
      await store("readwrite", keys => keys.put({
        name, created: Date.now(), space: visit.space, privateKey: pair.privateKey, publicKey: pair.publicKey,
      }));
    } catch {
      // This fresh space was never shown or used. Do not leave it orphaned.
      await request("retire", { space: visit.space }, visit.token).catch(() => {});
      throw new Error("STORAGE");
    }
  }
  return visit;
}
