// Minimal streaming (SAX-style) XML tokenizer for GPX / TCX (backlog B44). No DOM, no dependencies, no entity
// definitions (so no entity-expansion attacks): bytes are decoded in 1 MB slices and tags are emitted as soon as
// they are complete, so a file of any size costs memory only for the points the handlers keep.
//
//   saxParse(bytes, { open(name, attrs, path), close(name, text, path) })
//
// Names are local names (the namespace prefix is dropped: gpxtpx:hr -> hr, ns3:Watts -> Watts). `path` is the stack of
// open element names *including* the element being opened / closed. `text` is the trimmed character data that sat
// directly inside the element (what a leaf element needs). Mismatched or missing end tags are tolerated.
// Returns {complete}: false when the document ended with elements still open (a truncated file).

const SLICE = 1 << 20;            // bytes decoded per step
const MAX_TOKEN = 4 << 20;        // one tag / comment / CDATA longer than this is not a track file

const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
export function unescapeXml(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    }
    return ENT[e] ?? m;
  });
}

const local = (n) => { const i = n.indexOf(':'); return i < 0 ? n : n.slice(i + 1); };
const ATTR = /([^\s=\/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function decoderFor(u8) {
  if (u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder('utf-16le');
  if (u8[0] === 0xfe && u8[1] === 0xff) return new TextDecoder('utf-16be');
  return new TextDecoder('utf-8');                   // strips a UTF-8 BOM
}

export function saxParse(u8, h) {
  const dec = decoderFor(u8);
  const path = [];
  let buf = '', text = '', sawRoot = false;

  // index of the '>' that ends the tag starting at i (quote-aware), or -1 if the buffer ends first
  const tagEnd = (s, i) => {
    let q = '';
    for (let k = i + 1; k < s.length; k++) {
      const c = s[k];
      if (q) { if (c === q) q = ''; }
      else if (c === '"' || c === "'") q = c;
      else if (c === '>') return k;
    }
    return -1;
  };

  const closeTo = (name) => {
    const at = path.lastIndexOf(name);
    if (at < 0) return;                              // stray end tag
    while (path.length > at) {
      const n = path[path.length - 1];
      h.close?.(n, unescapeXml(text).trim(), path);
      text = '';
      path.pop();
    }
  };

  const scan = (final) => {
    let i = 0;
    for (;;) {
      const lt = buf.indexOf('<', i);
      if (lt < 0) { text += buf.slice(i); buf = ''; return; }
      if (lt > i) text += buf.slice(i, lt);
      i = lt;
      let end, kind;
      if (buf.startsWith('<!--', i)) { const e = buf.indexOf('-->', i + 4); end = e < 0 ? -1 : e + 3; kind = 'skip'; }
      else if (buf.startsWith('<![CDATA[', i)) {
        const e = buf.indexOf(']]>', i + 9);
        if (e >= 0) text += buf.slice(i + 9, e).replaceAll('&', '&amp;');   // literal text: escape so the later unescape returns it unchanged
        end = e < 0 ? -1 : e + 3; kind = 'cdata';
      }
      else if (buf.startsWith('<?', i)) { const e = buf.indexOf('?>', i + 2); end = e < 0 ? -1 : e + 2; kind = 'skip'; }
      else if (buf.startsWith('<!', i)) {               // DOCTYPE (possibly with an internal subset in [...])
        const b = buf.indexOf('[', i), g = buf.indexOf('>', i);
        if (b >= 0 && (g < 0 || b < g)) { const e = buf.indexOf(']>', b); end = e < 0 ? -1 : e + 2; }
        else end = g < 0 ? -1 : g + 1;
        kind = 'skip';
      } else {
        const e = tagEnd(buf, i);
        end = e < 0 ? -1 : e + 1; kind = 'tag';
      }
      if (end < 0) {                                  // incomplete token: keep it for the next slice
        if (buf.length - i > MAX_TOKEN) throw new Error('XML token too large');
        buf = buf.slice(i);
        if (final) buf = '';
        return;
      }
      if (kind === 'tag') {
        const raw = buf.slice(i + 1, end - 1);
        if (raw[0] === '/') closeTo(local(raw.slice(1).trim()));
        else {
          const selfClose = raw.endsWith('/');
          const body = selfClose ? raw.slice(0, -1) : raw;
          const sp = body.search(/\s/);
          const name = local(sp < 0 ? body : body.slice(0, sp));
          const attrs = {};
          if (sp >= 0) { ATTR.lastIndex = 0; let m; while ((m = ATTR.exec(body.slice(sp)))) attrs[local(m[1])] = unescapeXml(m[2] ?? m[3]); }
          text = '';
          path.push(name); sawRoot = true;
          h.open?.(name, attrs, path);
          if (selfClose) closeTo(name);
        }
      }
      i = end;
    }
  };

  for (let off = 0; off < u8.length; off += SLICE) {
    const final = off + SLICE >= u8.length;
    buf += dec.decode(u8.subarray(off, Math.min(off + SLICE, u8.length)), { stream: !final });
    scan(final);
  }
  if (!u8.length) dec.decode();
  if (!sawRoot) throw new Error('not an XML document');
  const complete = path.length === 0;
  while (path.length) closeTo(path[path.length - 1]);   // flush open elements (truncated file)
  return { complete };
}
