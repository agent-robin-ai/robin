import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { signRs256Jwt } from "./pem.ts";

for (const type of ["pkcs1", "pkcs8"] as const) {
  test(`signs a verifiable RS256 JWT from a ${type} PEM`, async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type, format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    const jwt = await signRs256Jwt(privateKey, { iss: "123", iat: 1, exp: 2 });
    const [h, p, s] = jwt.split(".");
    const ok = createVerify("RSA-SHA256").update(`${h}.${p}`).verify(publicKey, Buffer.from(s, "base64url"));
    assert.equal(ok, true);
    assert.deepEqual(JSON.parse(Buffer.from(p, "base64url").toString()), { iss: "123", iat: 1, exp: 2 });
  });
}
