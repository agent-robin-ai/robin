// GitHub App keys are PKCS#1 ("BEGIN RSA PRIVATE KEY"); WebCrypto imports only PKCS#8. Wrap without a dependency.

const der = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s.replace(/-----[^-]+-----|\s/g, "")), (c) => c.charCodeAt(0));

function len(n: number): number[] {
  if (n < 0x80) return [n];
  const bytes: number[] = [];
  for (; n > 0; n >>= 8) bytes.unshift(n & 0xff);
  return [0x80 | bytes.length, ...bytes];
}

const tlv = (tag: number, body: Uint8Array | number[]): Uint8Array<ArrayBuffer> => Uint8Array.from([tag, ...len(body.length), ...body]);

// AlgorithmIdentifier { rsaEncryption, NULL }
const RSA_ALG = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];

export function pemToPkcs8(pem: string): Uint8Array<ArrayBuffer> {
  const key = der(pem);
  if (!pem.includes("BEGIN RSA PRIVATE KEY")) return key; // already PKCS#8
  return tlv(0x30, [0x02, 0x01, 0x00, ...RSA_ALG, ...tlv(0x04, key)]);
}

export async function signRs256Jwt(pem: string, claims: Record<string, unknown>): Promise<string> {
  const b64url = (b: Uint8Array | string) =>
    btoa(typeof b === "string" ? b : String.fromCharCode(...b)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64url(JSON.stringify(claims));
  const key = await crypto.subtle.importKey("pkcs8", pemToPkcs8(pem), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${body}`)));
  return `${head}.${body}.${b64url(sig)}`;
}
