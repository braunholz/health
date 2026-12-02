// AES-GCM encryption for per-athlete secrets stored in the athlete's SQLite (Strava app
// credentials and OAuth tokens). Key: Worker secret TOKEN_ENC_KEY (base64, 32 bytes).
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function key(env) {
  if (!env.TOKEN_ENC_KEY) throw new Error('TOKEN_ENC_KEY secret missing');
  return crypto.subtle.importKey('raw', unb64(env.TOKEN_ENC_KEY), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function seal(env, obj, aad) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(aad) },
    await key(env), new TextEncoder().encode(JSON.stringify(obj)));
  return { v: 1, iv: b64(iv), ct: b64(new Uint8Array(ct)) };
}
export async function open(env, box, aad) {
  if (!box || box.v !== 1) return box ?? null;          // plain value (never written by this code)
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv), additionalData: new TextEncoder().encode(aad) },
    await key(env), unb64(box.ct));
  return JSON.parse(new TextDecoder().decode(pt));
}
/** constant-time string compare */
export function safeEqual(a, b) {
  a = String(a ?? ''); b = String(b ?? '');
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}
export async function sha256hex(s) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
}
