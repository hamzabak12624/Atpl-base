/* Moteur de recherche hors ligne : déchiffre, décompresse et indexe les documents. */
'use strict';
let KEY = null;
let CATALOG = null;
const DOCS = [];          // {meta, pages:[orig], norm:[normalized], lens}
let AVGLEN = 1000;
let GLOSSARY = [];

// ---------- normalisation (même longueur que l'original pour aligner les positions) ----------
const NCACHE = new Map();
function normChar(c) {
  let r = NCACHE.get(c);
  if (r !== undefined) return r;
  const d = c.normalize('NFD');
  r = d[0].toLowerCase();
  if (r.length !== 1) r = ' ';
  if (c === 'œ' || c === 'Œ') r = 'o';
  if (c === 'æ' || c === 'Æ') r = 'a';
  if (c === '’' || c === '‘') r = "'";
  if (c === ' ') r = ' ';
  NCACHE.set(c, r);
  return r;
}
function norm(s) {
  let l = s.toLowerCase();
  if (l.length !== s.length) {
    let o = '';
    for (const ch of s) { const x = ch.toLowerCase(); o += x.length === 1 ? x : ch; }
    l = o.length === s.length ? o : s;
  }
  return l.replace(/[^\x00-\x7f]/g, normChar);
}

// ---------- chargement ----------
async function decrypt(buf) {
  const iv = buf.slice(0, 12), ct = buf.slice(12);
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv }, KEY, ct);
}
async function gunzip(ab) {
  const ds = new DecompressionStream('gzip');
  const stream = new Blob([ab]).stream().pipeThrough(ds);
  return new Response(stream).text();
}
async function loadSealed(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url);
  const buf = await r.arrayBuffer();
  return JSON.parse(await gunzip(await decrypt(buf)));
}

async function loadAll() {
  CATALOG = await loadSealed('data/catalog.bin?t=' + Date.now());
  postMessage({ type: 'catalog', catalog: CATALOG });
  let done = 0, total = 0;
  for (const d of CATALOG.docs) {
    const pages = await loadSealed(d.src + '?v=' + d.h);
    const normed = pages.map(norm);
    DOCS.push({ meta: d, pages, norm: normed });
    for (const p of pages) total += p.length;
    done++;
    postMessage({ type: 'progress', done, of: CATALOG.docs.length, title: d.title });
  }
  AVGLEN = total / Math.max(1, CATALOG.totalPages);
  postMessage({ type: 'ready' });
}

// ---------- requête ----------
const STOP = new Set(('le la les l de des du d un une et ou en au aux a à the of and to in for on is are with by an as at be or that this from par pour sur dans est sont avec qui que quoi ce cet cette ces se son sa ses leur leurs il elle ils elles on ne pas plus quel quelle quels quelles comment pourquoi faire info infos information informations concernant sujet theme').split(' ').map(norm));

function parseQuery(q, useGloss) {
  const groups = [];
  const re = /"([^"]+)"|(\S+)/g;
  let m;
  const raw = [];
  while ((m = re.exec(q))) {
    if (m[1]) raw.push({ t: norm(m[1].trim()), phrase: true });
    else {
      let t = norm(m[2]).replace(/^[^a-z0-9]+|[^a-z0-9%]+$/g, '');
      if (!t || STOP.has(t)) continue;
      raw.push({ t, phrase: false });
    }
  }
  const used = new Set();
  // expressions multi-mots du glossaire (ex. "minimum fuel")
  for (const g of raw) {
    if (used.has(g.t)) continue;
    used.add(g.t);
    let variants = [g.t];
    if (useGloss) {
      for (const entry of GLOSSARY) {
        if (entry.some(v => v === g.t || (g.t.length >= 5 && v.length >= 5 && !v.includes(' ') && (v.startsWith(g.t) || g.t.startsWith(v))))) {
          for (const v of entry) if (!variants.includes(v)) variants.push(v);
        }
      }
    }
    groups.push({ label: g.t, variants: variants.map(v => ({ v, exact: v.length <= 3 || /^[0-9]/.test(v) })) });
  }
  return groups;
}

function isAlnum(c) { return (c >= 97 && c <= 122) || (c >= 48 && c <= 57); }

function findAll(text, v, exact, limit) {
  const out = [];
  let i = text.indexOf(v);
  while (i !== -1 && out.length < limit) {
    let ok = true;
    if (exact) {
      const b = i > 0 ? text.charCodeAt(i - 1) : 32;
      const a = i + v.length < text.length ? text.charCodeAt(i + v.length) : 32;
      ok = !isAlnum(b) && !isAlnum(a);
    } else {
      const b = i > 0 ? text.charCodeAt(i - 1) : 32;
      ok = !isAlnum(b); // début de mot
    }
    if (ok) out.push(i);
    i = text.indexOf(v, i + 1);
  }
  return out;
}

function search(q, opts) {
  const t0 = performance.now();
  const groups = parseQuery(q, opts.gloss);
  if (!groups.length) return { groups: [], hits: [], ms: 0 };
  const docFilter = opts.docs && opts.docs.length ? new Set(opts.docs) : null;
  const cand = [];
  const df = new Array(groups.length).fill(0);
  let N = 0;
  for (let di = 0; di < DOCS.length; di++) {
    const D = DOCS[di];
    if (docFilter && !docFilter.has(D.meta.id)) continue;
    for (let pi = 0; pi < D.norm.length; pi++) {
      N++;
      const text = D.norm[pi];
      let matched = 0;
      const tfs = new Array(groups.length);
      const pos = new Array(groups.length);
      for (let gi = 0; gi < groups.length; gi++) {
        let tf = 0, ps = [];
        for (const { v, exact } of groups[gi].variants) {
          const f = findAll(text, v, exact, 60);
          if (f.length) { tf += f.length; ps = ps.concat(f); }
        }
        tfs[gi] = tf; pos[gi] = ps;
        if (tf) { matched++; df[gi]++; }
      }
      if (matched) cand.push({ di, pi, matched, tfs, pos });
    }
  }
  const need = groups.length;
  let pool = cand.filter(c => c.matched === need);
  let partial = false;
  if (!pool.length) { pool = cand; partial = true; }
  const k1 = 1.2, b = 0.6;
  for (const c of pool) {
    const len = DOCS[c.di].norm[c.pi].length || 1;
    let s = 0;
    for (let gi = 0; gi < need; gi++) {
      const tf = c.tfs[gi];
      if (!tf) continue;
      const idf = Math.log(1 + (N - df[gi] + 0.5) / (df[gi] + 0.5));
      s += idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * len / AVGLEN));
    }
    // proximité : fenêtre minimale contenant tous les groupes
    const best = bestWindow(c.pos);
    c.center = best.center;
    if (need > 1 && best.span < 400) s *= 1 + (400 - best.span) / 400;
    // bonus si le terme apparaît dans les premières lignes (titre de page)
    const head = DOCS[c.di].norm[c.pi].slice(0, 200);
    for (const g of groups) if (g.variants.some(x => head.includes(x.v))) s *= 1.15;
    if (partial) s *= c.matched / need;
    c.score = s;
  }
  pool.sort((a, b) => b.score - a.score);
  const hits = pool.slice(0, opts.limit || 600).map(c => ({
    doc: DOCS[c.di].meta.id, page: c.pi + 1, score: +c.score.toFixed(3), matched: c.matched,
    snippet: snippet(c.di, c.pi, c.center, groups, opts.snip || 650),
  }));
  return { groups: groups.map(g => ({ label: g.label, variants: g.variants.map(x => x.v) })), hits, partial, total: pool.length, ms: Math.round(performance.now() - t0) };
}

function bestWindow(posArr) {
  const lists = posArr.filter(p => p && p.length);
  if (!lists.length) return { center: 0, span: 1e9 };
  if (lists.length === 1) return { center: lists[0][0], span: 0 };
  const ev = [];
  lists.forEach((l, gi) => l.forEach(p => ev.push([p, gi])));
  ev.sort((a, b) => a[0] - b[0]);
  const cnt = new Array(lists.length).fill(0);
  let have = 0, lo = 0, best = { span: 1e9, center: ev[0][0] };
  for (let hi = 0; hi < ev.length; hi++) {
    if (cnt[ev[hi][1]]++ === 0) have++;
    while (have === lists.length) {
      const span = ev[hi][0] - ev[lo][0];
      if (span < best.span) best = { span, center: (ev[hi][0] + ev[lo][0]) >> 1 };
      if (--cnt[ev[lo][1]] === 0) have--;
      lo++;
    }
  }
  return best;
}

function marks(normText, from, to, groups) {
  const seg = normText.slice(from, to);
  const ranges = [];
  for (const g of groups) for (const { v, exact } of g.variants) {
    for (const p of findAll(seg, v, exact, 200)) {
      // étendre jusqu'à la fin du mot
      let e = p + v.length;
      while (e < seg.length && isAlnum(seg.charCodeAt(e))) e++;
      ranges.push([p, exact ? p + v.length : e]);
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of ranges) {
    const l = merged[merged.length - 1];
    if (l && r[0] <= l[1]) l[1] = Math.max(l[1], r[1]); else merged.push(r.slice());
  }
  return merged;
}

function snippet(di, pi, center, groups, size) {
  const orig = DOCS[di].pages[pi], n = DOCS[di].norm[pi];
  let from = Math.max(0, center - (size >> 1)), to = Math.min(orig.length, from + size);
  from = Math.max(0, to - size);
  // caler sur des débuts / fins de ligne
  if (from > 0) { const nl = orig.lastIndexOf('\n', from); if (nl !== -1 && from - nl < 160) from = nl + 1; }
  if (to < orig.length) { const nl = orig.indexOf('\n', to); if (nl !== -1 && nl - to < 160) to = nl; }
  return { text: orig.slice(from, to), from, to, cutStart: from > 0, cutEnd: to < orig.length, marks: marks(n, from, to, groups) };
}

function getPage(docId, page, q, gloss) {
  const di = DOCS.findIndex(d => d.meta.id === docId);
  if (di < 0) return null;
  const D = DOCS[di];
  const p = Math.min(Math.max(1, page), D.pages.length);
  const groups = q ? parseQuery(q, gloss) : [];
  const text = D.pages[p - 1];
  return { doc: docId, page: p, pages: D.pages.length, text, marks: groups.length ? marks(D.norm[p - 1], 0, text.length, groups) : [] };
}

onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'init') {
      KEY = m.key; GLOSSARY = (m.glossary || []).map(row => row.map(norm));
      await loadAll();
    } else if (m.type === 'search') {
      postMessage({ type: 'results', id: m.id, res: search(m.q, m.opts || {}) });
    } else if (m.type === 'terms') {
      const g = parseQuery(m.q, m.gloss);
      postMessage({ type: 'terms', id: m.id, res: [...new Set(g.flatMap((x) => x.variants.map((v) => v.v)))].filter((v) => v.length >= 2) });
    } else if (m.type === 'page') {
      postMessage({ type: 'page', id: m.id, res: getPage(m.doc, m.page, m.q, m.gloss) });
    }
  } catch (err) {
    postMessage({ type: 'error', id: m.id, message: String(err && err.message || err) });
  }
};
