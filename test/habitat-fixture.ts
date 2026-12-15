import { generateKeyPairSync, sign } from "node:crypto";
import type { Habitat } from "../src/habitat/service.js";

export function identity() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const spki = publicKey.export({ type: "spki", format: "der" }).toString("base64url");
  function proof(nonce: string) {
    return sign("sha256", Buffer.from(nonce), {
      key: privateKey, dsaEncoding: "ieee-p1363",
    }).toString("base64url");
  }
  return { spki, proof };
}

export function visit(service: Habitat, user: ReturnType<typeof identity>, space?: string) {
  const request = space ? { space } : { create: "潮汐" };
  const nonce = service.challenge({ key: user.spki, ...request, minutes: 10 });
  return service.enter(nonce, user.proof(nonce));
}
