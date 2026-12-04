// Port of export_static.generate_html: the dashboard page with the coach engine inlined and
// the static data injected. String replacements use functions so '$' in the data is literal.

const ORIGINAL_APIFETCH =
  'async function apiFetch(url, opts = {}) {\n' +
  '  try {\n' +
  '    const r = await fetch(url, {\n' +
  "      headers: { 'Content-Type': 'application/json' },\n" +
  '      ...opts,\n' +
  '    });\n' +
  '    if (!r.ok) {\n' +
  '      console.error(url, r.status, await r.text());\n' +
  '      return null;\n' +
  '    }\n' +
  '    return r.json();\n' +
  '  } catch (e) {\n' +
  '    console.error(url, e);\n' +
  '    return null;\n' +
  '  }\n' +
  '}';

const STATIC_MARKER = '<!-- STATIC_DATA -->';   // same marker as export_static.py
const once = (s, a, b) => s.replace(a, () => b);

export function generateHtml(staticData, { dashboard, engine, override }) {
  let html = dashboard;
  html = once(html, '<script>/*__COACH_ENGINE__*/</script>', '<script>\n' + engine + '\n</script>');
  // JSON in a <script>: escape '</' so a value can never close the tag
  const data = JSON.stringify(staticData).replace(/<\//g, '<\\/')
    .replace(new RegExp(String.fromCharCode(0x2028), 'g'), '\\u2028')
    .replace(new RegExp(String.fromCharCode(0x2029), 'g'), '\\u2029');
  const injection = override.replace('__STATIC_DATA__', () => data);
  if (!html.includes(STATIC_MARKER)) throw new Error(`${STATIC_MARKER} missing in dashboard.html`);
  html = once(html, STATIC_MARKER, injection);
  html = once(html, ORIGINAL_APIFETCH, 'async function apiFetch(url, opts = {}) { return window._apiFetch(url, opts); }');
  html = once(html, '<button class="btn btn-ghost btn-sm" id="btn-sync-inc"', '<button class="btn btn-ghost btn-sm" id="btn-sync-inc" style="display:none"');
  html = once(html, '<button class="btn btn-ghost btn-sm" id="btn-sync-full"', '<button class="btn btn-ghost btn-sm" id="btn-sync-full" style="display:none"');
  html = html.replaceAll('id="btn-recompute-power"', 'id="btn-recompute-power" style="display:none"');
  html = html.replaceAll('id="btn-fetch-power"', 'id="btn-fetch-power" style="display:none"');
  html = html.replaceAll('onclick="syncGear()"', 'onclick="syncGear()" style="display:none"');
  return html;
}
