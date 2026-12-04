// Access gate: verifies the Cloudflare Access token on every photo-picker request.

let certs = { keys: null, fetched: 0 };

function b64urlToBytes(s) {
  return Uint8Array.from(Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64"));
}

async function getKeys(team) {
  if (certs.keys && Date.now() - certs.fetched < 3600_000) return certs.keys;
  const res = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access certs HTTP ${res.status}`);
  certs = { keys: (await res.json()).keys, fetched: Date.now() };
  return certs.keys;
}

// Returns the verified token payload for the Access application `aud`, or null.
export async function verifyAccess(request, env, aud) {
  const team = env.ACCESS_TEAM_DOMAIN;
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!team || !aud || !token) return null;

  try {
    const [h, p, s] = token.split(".");
    const header = JSON.parse(Buffer.from(b64urlToBytes(h)).toString());
    const payload = JSON.parse(Buffer.from(b64urlToBytes(p)).toString());
    const jwk = (await getKeys(team)).find((k) => k.kid === header.kid);
    if (!jwk || header.alg !== "RS256") return null;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlToBytes(s), new TextEncoder().encode(`${h}.${p}`));
    if (!valid) return null;
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    const now = Date.now() / 1000;
    return auds.includes(aud) && payload.exp > now && payload.iss === `https://${team}` ? payload : null;
  } catch {
    return null;
  }
}
