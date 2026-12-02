// WebAuthn (passkeys) verification with WebCrypto only: attestation "none", ES256 (-7) and RS256 (-257).
// Pure functions, no I/O. Inputs are the browser / iOS shapes with base64url strings.
const enc = new TextEncoder();
export const b64uEncode = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export function b64uDecode(s) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('bad base64url');
  const t = s.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(t + '='.repeat((4 - (t.length % 4)) % 4)), (c) => c.charCodeAt(0));
}
const sha256 = async (u8) => new Uint8Array(await crypto.subtle.digest('SHA-256', u8));
const eq = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; };
const FLAG = { UP: 0x01, UV: 0x04, AT: 0x40, ED: 0x80 };

// ── minimal CBOR (ints, bytes, text, arrays, maps, true/false/null) ──
export function cborDecode(u8, start = 0, depth = 0) {
  if (depth > 8) throw new Error('cbor too deep');
  let o = start;
  const need = (n) => { if (o + n > u8.length) throw new Error('cbor truncated'); };
  need(1);
  const ib = u8[o++], major = ib >> 5, ai = ib & 31;
  let len;
  if (ai < 24) len = ai;
  else if (ai === 24) { need(1); len = u8[o++]; }
  else if (ai === 25) { need(2); len = (u8[o] << 8) | u8[o + 1]; o += 2; }
  else if (ai === 26) { need(4); len = ((u8[o] << 24) >>> 0) + (u8[o + 1] << 16) + (u8[o + 2] << 8) + u8[o + 3]; o += 4; }
  else if (major === 7 && ai >= 20 && ai <= 22) len = ai;
  else throw new Error('cbor unsupported');
  switch (major) {
    case 0: return [len, o];
    case 1: return [-1 - len, o];
    case 2: need(len); return [u8.slice(o, o + len), o + len];
    case 3: need(len); return [new TextDecoder('utf-8', { fatal: true }).decode(u8.subarray(o, o + len)), o + len];
    case 4: { if (len > 64) throw new Error('cbor array'); const a = []; for (let i = 0; i < len; i++) { const [v, n] = cborDecode(u8, o, depth + 1); a.push(v); o = n; } return [a, o]; }
    case 5: { if (len > 64) throw new Error('cbor map'); const m = new Map(); for (let i = 0; i < len; i++) { const [k, n1] = cborDecode(u8, o, depth + 1); const [v, n2] = cborDecode(u8, n1, depth + 1); m.set(k, v); o = n2; } return [m, o]; }
    case 7: return [len === 20 ? false : len === 21 ? true : null, o];
    default: throw new Error('cbor unsupported');
  }
}

/** authenticatorData: rpIdHash(32) flags(1) counter(4) [attestedCredentialData] [extensions] */
export function parseAuthData(ad) {
  if (ad.length < 37) throw new Error('authData short');
  const flags = ad[32];
  const out = { rpIdHash: ad.slice(0, 32), flags, up: !!(flags & FLAG.UP), uv: !!(flags & FLAG.UV), signCount: new DataView(ad.buffer, ad.byteOffset + 33, 4).getUint32(0) };
  if (flags & FLAG.AT) {
    if (ad.length < 55) throw new Error('authData short');
    const idLen = (ad[53] << 8) | ad[54];
    if (idLen < 1 || idLen > 1023 || ad.length < 55 + idLen) throw new Error('credential id length');
    out.credentialId = ad.slice(55, 55 + idLen);
    const [, end] = cborDecode(ad, 55 + idLen);
    out.cose = ad.slice(55 + idLen, end);
  }
  return out;
}

/** COSE_Key bytes → { alg, key: CryptoKey } (EC2/P-256/ES256 or RSA/RS256). */
export async function importCose(coseBytes) {
  const [m] = cborDecode(coseBytes);
  if (!(m instanceof Map)) throw new Error('cose');
  const kty = m.get(1), alg = m.get(3);
  if (kty === 2 && alg === -7 && m.get(-1) === 1) {
    const x = m.get(-2), y = m.get(-3);
    if (!(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) throw new Error('cose ec');
    const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: b64uEncode(x), y: b64uEncode(y) }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return { alg: -7, key };
  }
  if (kty === 3 && alg === -257) {
    const n = m.get(-1), e = m.get(-2);
    if (!(n instanceof Uint8Array) || !(e instanceof Uint8Array) || n.length < 256 || n.length > 512 || e.length > 8) throw new Error('cose rsa');
    const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: b64uEncode(n), e: b64uEncode(e), alg: 'RS256' }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    return { alg: -257, key };
  }
  throw new Error('unsupported key type');
}

/** ASN.1 DER ECDSA signature → raw r||s (64 bytes) as WebCrypto expects. */
export function derToRaw(der) {
  let o = 0;
  if (der[o++] !== 0x30) throw new Error('der');
  let l = der[o++]; if (l & 0x80) { if ((l & 0x7f) !== 1) throw new Error('der'); l = der[o++]; }
  if (o + l !== der.length) throw new Error('der');
  const out = new Uint8Array(64);
  for (let part = 0; part < 2; part++) {
    if (der[o++] !== 0x02) throw new Error('der');
    let n = der[o++]; let bytes = der.subarray(o, o + n); o += n;
    while (bytes.length > 32 && bytes[0] === 0) bytes = bytes.subarray(1);
    if (bytes.length > 32) throw new Error('der');
    out.set(bytes, part * 32 + 32 - bytes.length);
  }
  return out;
}

function checkClientData(clientDataJSON, type, expectedChallenge, origins) {
  let cd;
  try { cd = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(clientDataJSON)); } catch { throw new Error('clientData'); }
  if (cd.type !== type) throw new Error('wrong type');
  if (typeof cd.challenge !== 'string' || cd.challenge !== expectedChallenge) throw new Error('challenge mismatch');
  if (!origins.includes(cd.origin)) throw new Error('origin not allowed');
  if (cd.crossOrigin === true) throw new Error('cross origin');
}
const checkAuthData = async (ad, rpId, requireUV) => {
  if (!eq(ad.rpIdHash, await sha256(enc.encode(rpId)))) throw new Error('rpId mismatch');
  if (!ad.up) throw new Error('user presence missing');
  if (requireUV && !ad.uv) throw new Error('user verification missing');
};

/** Pull the challenge out of a clientDataJSON (b64url) so the caller can look the challenge up. */
export function challengeOf(clientDataB64u) {
  try { return JSON.parse(new TextDecoder().decode(b64uDecode(clientDataB64u))).challenge || null; } catch { return null; }
}

/** Registration ceremony. cred = PublicKeyCredential JSON. Throws on any failure. */
export async function verifyRegistration(cred, { challenge, origins, rpId, requireUV = true }) {
  const r = cred?.response;
  if (!r || cred.type !== 'public-key') throw new Error('shape');
  const clientDataJSON = b64uDecode(r.clientDataJSON);
  checkClientData(clientDataJSON, 'webauthn.create', challenge, origins);
  const [att] = cborDecode(b64uDecode(r.attestationObject));
  if (!(att instanceof Map) || att.get('fmt') !== 'none') throw new Error('attestation must be none');
  const st = att.get('attStmt');
  if (!(st instanceof Map) || st.size !== 0) throw new Error('attStmt must be empty');
  const authData = att.get('authData');
  if (!(authData instanceof Uint8Array)) throw new Error('authData');
  const ad = parseAuthData(authData);
  await checkAuthData(ad, rpId, requireUV);
  if (!ad.credentialId || !ad.cose) throw new Error('no credential data');
  const id = b64uEncode(ad.credentialId);
  if (cred.id !== id) throw new Error('credential id mismatch');
  const { alg } = await importCose(ad.cose);                   // validates the key
  const transports = Array.isArray(r.transports) ? r.transports.filter((t) => typeof t === 'string' && t.length < 20).slice(0, 6) : [];
  return { credentialId: id, publicKey: b64uEncode(ad.cose), alg, signCount: ad.signCount, transports };
}

/** Authentication ceremony against a stored credential { publicKey (b64u COSE), signCount }. Returns the new sign count. */
export async function verifyAssertion(cred, stored, { challenge, origins, rpId, requireUV = true }) {
  const r = cred?.response;
  if (!r || cred.type !== 'public-key') throw new Error('shape');
  const clientDataJSON = b64uDecode(r.clientDataJSON);
  checkClientData(clientDataJSON, 'webauthn.get', challenge, origins);
  const authData = b64uDecode(r.authenticatorData);
  const ad = parseAuthData(authData);
  await checkAuthData(ad, rpId, requireUV);
  const { alg, key } = await importCose(b64uDecode(stored.publicKey));
  const signed = new Uint8Array([...authData, ...(await sha256(clientDataJSON))]);
  let sig = b64uDecode(r.signature);
  const ok = alg === -7
    ? await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, derToRaw(sig), signed)
    : await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, signed);
  if (!ok) throw new Error('bad signature');
  // clone detection: a counter that does not increase is rejected, unless the authenticator never counts (0 and 0)
  if ((ad.signCount !== 0 || stored.signCount !== 0) && ad.signCount <= stored.signCount) throw new Error('sign count regression');
  return ad.signCount;
}
