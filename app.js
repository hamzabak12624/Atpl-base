/* ATPL Base — bibliothèque de référence hors ligne (PWA) */
import * as pdfjsLib from './vendor/pdf.min.mjs';
pdfjsLib.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';

const $ = (s) => document.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const CATC = { oaci: 'var(--c-oaci)', jepp: 'var(--c-jepp)', reg: 'var(--c-reg)', cie: 'var(--c-cie)', cons: 'var(--c-cons)', cours: 'var(--c-cours)', doss: 'var(--c-doss)' };
const THEMES = [
  ['Carburant minimum / Mayday fuel', '"minimum fuel" mayday'], ['Réserve finale', '"final reserve"'], ['Politique carburant', '"fuel policy"'],
  ['Attente (holding)', 'holding'], ['SID', 'SID'], ['STAR', 'STAR'], ['Approche interrompue', '"missed approach"'],
  ['Minima opérationnels', 'minima'], ['RVR', 'RVR'], ['Basse visibilité (LVP)', '"low visibility"'], ['CAT II / III', '"CAT III"'],
  ['Givrage / dégivrage', 'de-icing holdover'], ['Cisaillement de vent', 'windshear'], ['Turbulence de sillage', '"wake turbulence"'],
  ['Orages', 'thunderstorm'], ['Cendres volcaniques', '"volcanic ash"'], ['Panne radio', '"communication failure"'],
  ['Transpondeur 7700', 'transponder 7700'], ['TCAS / ACAS', 'TCAS'], ['GPWS / TAWS', 'GPWS'], ['RVSM', 'RVSM'],
  ['PBN / RNP', 'RNP'], ['ETOPS / EDTO', 'ETOPS'], ['Dépressurisation', 'depressurization'], ['Descente d\'urgence', '"emergency descent"'],
  ['Panne moteur au décollage', '"engine failure" takeoff'], ['Décollage interrompu', '"rejected takeoff"'], ['V1 / VR / V2', 'V1'],
  ['Piste contaminée', 'contaminated runway'], ['Vent de travers', 'crosswind'], ['Masse et centrage', 'centrage'],
  ['Temps de vol / repos', '"flight time" rest'], ['Pouvoirs du CDB', '"commandant de bord"'], ['Marchandises dangereuses', '"dangerous goods"'],
  ['Intervention illicite', '"unlawful interference"'], ['Interception', 'interception'], ['Altimétrie QNH / QFE', 'QNH'],
  ['Espaces aériens', 'airspace class'], ['Plan de vol', '"flight plan"'], ['MEL / DDM', 'MEL'], ['Évacuation', 'evacuation'], ['Amerrissage', 'ditching'],
];

const S = { catalog: null, docs: {}, last: null, sel: new Map(), q: '', scope: 'all', lang: localStorage.getItem('lang') || 'all', pick: new Set(), key: null, view: 'home', prevView: 'home',
  v: { doc: null, page: 1, zoom: 0, mode: 'pdf', q: '' } };
let worker, reqId = 0; const pending = new Map();

// ---------------- stockage local ----------------
function idb() { return new Promise((res, rej) => { const r = indexedDB.open('atpl-base', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function kvGet(k) { const db = await idb(); return new Promise((res) => { const t = db.transaction('kv').objectStore('kv').get(k); t.onsuccess = () => res(t.result); t.onerror = () => res(undefined); }); }
async function kvSet(k, v) { const db = await idb(); return new Promise((res) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => res(); t.onerror = () => res(); }); }
async function kvDel(k) { const db = await idb(); return new Promise((res) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').delete(k); t.oncomplete = () => res(); }); }

// ---------------- déverrouillage ----------------
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function checkKey(key, info) { try { const c = b64(info.check); const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: c.slice(0, 12) }, key, c.slice(12)); return new TextDecoder().decode(pt) === 'ATPL-OK'; } catch (e) { return false; } }
async function deriveKey(pwd, info) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pwd), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b64(info.salt), iterations: info.iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
}
async function decryptBuf(buf) { return crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, S.key, buf.slice(12)); }

async function boot() {
  const th = localStorage.getItem('theme'); if (th) document.documentElement.dataset.theme = th;
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  let info;
  try { info = await (await fetch('data/keyinfo.json', { cache: 'no-cache' })).json(); }
  catch (e) { $('#lockerr').textContent = 'Base introuvable. Ouvrez l\'application une première fois avec Internet.'; return; }
  const saved = await kvGet('key');
  if (saved && await checkKey(saved, info)) return start(saved);
  if (saved) await kvDel('key');
  $('#lockform').onsubmit = async (e) => {
    e.preventDefault(); $('#lockerr').textContent = 'Vérification…';
    const key = await deriveKey($('#pwd').value.trim(), info);
    if (!(await checkKey(key, info))) { $('#lockerr').textContent = 'Mot de passe incorrect.'; return; }
    if ($('#remember').checked) await kvSet('key', key);
    start(key);
  };
}
function start(key) {
  S.key = key;
  $('#lock').classList.add('hidden'); $('#loading').classList.remove('hidden');
  worker = new Worker('worker.js');
  worker.onmessage = onWorker;
  worker.postMessage({ type: 'init', key, glossary: GLOSSARY });
}
function call(msg) { return new Promise((res, rej) => { const id = ++reqId; pending.set(id, { res, rej }); worker.postMessage({ ...msg, id }); }); }
function onWorker(e) {
  const m = e.data;
  if (m.type === 'catalog') { S.catalog = m.catalog; m.catalog.docs.forEach((d) => (S.docs[d.id] = d)); }
  else if (m.type === 'progress') { $('#barfill').style.width = (100 * m.done / m.of) + '%'; $('#loadtxt').textContent = `${m.done} / ${m.of} · ${m.title}`; }
  else if (m.type === 'ready') { $('#loading').classList.add('hidden'); $('#app').classList.remove('hidden'); initUI(); }
  else if (m.type === 'error' && !m.id) { $('#loadtxt').textContent = 'Erreur : ' + m.message; }
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.type === 'error' ? p.rej(new Error(m.message)) : p.res(m.res); }
}

// ---------------- interface générale ----------------
const catName = (c) => (S.catalog.cats.find((k) => k[0] === c) || [c, c])[1];
function initUI() {
  $('#homebtn').onclick = () => nav('home');
  $('#sidebtn').onclick = () => $('#side').classList.toggle('closed');
  $('#searchform').onsubmit = (e) => { e.preventDefault(); $('#q').blur(); doSearch($('#q').value); };
  $('#gloss').onchange = () => S.q && doSearch(S.q, true);
  $('#themebtn').onclick = () => { const t = document.documentElement.dataset.theme === 'night' ? 'day' : 'night'; document.documentElement.dataset.theme = t; localStorage.setItem('theme', t); };
  $$('#scope button').forEach((b) => (b.onclick = () => setScope(b.dataset.scope, true)));
  const setLang = (l) => { S.lang = l; localStorage.setItem('lang', l); $$('#lang button').forEach((x) => x.classList.toggle('on', x.dataset.lang === l)); };
  setLang(S.lang);
  $$('#lang button').forEach((b) => (b.onclick = () => { setLang(b.dataset.lang); if (S.q) doSearch(S.q, true); }));
  $$('.tabs button').forEach((b) => (b.onclick = () => { $$('.tabs button').forEach((x) => x.classList.toggle('on', x === b)); renderSide(b.dataset.tab); }));
  $('#offbtn').onclick = openOffline; $('#oclose').onclick = () => $('#odlg').classList.add('hidden'); $('#ogo').onclick = applyOffline;
  $('#dossierfab').onclick = openDossierDialog;
  $('#dcancel').onclick = () => $('#dlg').classList.add('hidden');
  $('#dclear').onclick = () => { S.sel.clear(); updateFab(); $('#dlg').classList.add('hidden'); if (S.view === 'results') renderResults(S.last); };
  $('#dgo').onclick = buildDossier;
  $('#dback').onclick = () => $('#dossier').classList.add('hidden');
  $('#dprint').onclick = () => window.print();
  initViewer();
  buildFilters();
  renderSide('lib');
  if (innerWidth < 900) $('#side').classList.add('closed');
  updateNet(); addEventListener('online', updateNet); addEventListener('offline', updateNet);
  checkOffline().then(async () => { if (!(await kvGet('keepDocs'))) openOffline(); });
  renderHome();
  window.onpopstate = (e) => { const st = e.state || {}; if (st.v === 'viewer' && st.doc) openDoc(st.doc, st.page, st.q, true); else if (st.v === 'results' && st.q) { $('#q').value = st.q; doSearch(st.q, true); } else show('home'); };
}
function show(v) {
  S.view = v;
  for (const x of ['home', 'results', 'viewer']) $('#view-' + x).classList.toggle('hidden', x !== v);
  updateFab();
}
function nav(v) { if (v === 'home') { history.pushState({ v: 'home' }, ''); renderHome(); show('home'); } }
function updateNet() { const on = navigator.onLine; $('#netdot').className = 'dot' + (on ? '' : ' off'); }

function renderSide(tab) {
  const c = S.catalog; let h = '';
  if (tab === 'lib') {
    for (const [cid, cname] of c.cats) {
      const ds = c.docs.filter((d) => d.cat === cid); if (!ds.length) continue;
      h += `<div class="sgroup"><div class="shead"><i style="background:${CATC[cid]}"></i>${esc(cname)}</div>`;
      for (const d of ds) h += `<div class="sitem${S.v.doc === d.id && S.view === 'viewer' ? ' on' : ''}" data-doc="${d.id}"><span class="t">${esc(d.title)}</span><span class="n">${d.pages}</span></div>`;
      h += '</div>';
    }
  } else if (tab === 'themes') {
    h += '<div class="sgroup">' + THEMES.map(([l, q]) => `<div class="sitem" data-q="${esc(q)}"><span class="t">${esc(l)}</span></div>`).join('') + '</div>';
  } else {
    kvGet('history').then((hist) => {
      const rec = (hist || []).map((q) => `<div class="sitem" data-q="${esc(q)}"><span class="t">⌕ ${esc(q)}</span></div>`).join('');
      kvGet('recentDocs').then((rd) => {
        const docs = (rd || []).filter((x) => S.docs[x.doc]).map((x) => `<div class="sitem" data-doc="${x.doc}" data-page="${x.page}"><span class="t">${esc(S.docs[x.doc].title)}</span><span class="n">p.${x.page}</span></div>`).join('');
        $('#sidelist').innerHTML = `<div class="shead">Recherches</div>${rec || '<p class="muted small" style="padding:0 14px">Aucune</p>'}<div class="shead" style="margin-top:10px">Pages consultées</div>${docs || '<p class="muted small" style="padding:0 14px">Aucune</p>'}`;
        bindSide();
      });
    });
    return;
  }
  $('#sidelist').innerHTML = h; bindSide();
}
function bindSide() {
  $$('#sidelist [data-doc]').forEach((el) => (el.onclick = () => { openDoc(el.dataset.doc, +(el.dataset.page || 0) || null); if (innerWidth < 900) $('#side').classList.add('closed'); }));
  $$('#sidelist [data-q]').forEach((el) => (el.onclick = () => { $('#q').value = el.dataset.q; doSearch(el.dataset.q); if (innerWidth < 900) $('#side').classList.add('closed'); }));
}

// ---------------- étendue de la recherche ----------------
function buildFilters() {
  const c = S.catalog;
  let h = `<div class="fbar"><b>Rechercher seulement dans :</b><input type="search" id="ffind" placeholder="Filtrer la liste…"><button class="btn" id="fall">Tout</button><button class="btn" id="fnone">Aucun</button><button class="btn primary" id="fok">Valider</button></div>`;
  for (const [cid, cname] of c.cats) {
    const ds = c.docs.filter((d) => d.cat === cid); if (!ds.length) continue;
    h += `<h4 style="color:${CATC[cid]}"><label><input type="checkbox" data-cat="${cid}"> ${esc(cname)}</label></h4>`;
    for (const d of ds) h += `<label data-t="${esc(d.title.toLowerCase())}"><input type="checkbox" data-doc="${d.id}" data-c="${cid}"> ${esc(d.title)}</label>`;
  }
  $('#filters').innerHTML = h;
  const sync = () => { S.pick = new Set($$('#filters input[data-doc]').filter((x) => x.checked).map((x) => x.dataset.doc)); $('#scope [data-scope=pick]').textContent = S.pick.size ? `Documents choisis (${S.pick.size})` : 'Documents choisis'; };
  $('#filters').onchange = (e) => { if (e.target.dataset.cat) $$(`#filters input[data-c=${e.target.dataset.cat}]`).forEach((x) => (x.checked = e.target.checked)); sync(); };
  $('#fall').onclick = () => { $$('#filters input').forEach((x) => (x.checked = true)); sync(); };
  $('#fnone').onclick = () => { $$('#filters input').forEach((x) => (x.checked = false)); sync(); };
  $('#ffind').oninput = (e) => { const t = e.target.value.toLowerCase(); $$('#filters label[data-t]').forEach((l) => l.classList.toggle('hidden', t && !l.dataset.t.includes(t))); };
  $('#fok').onclick = () => { sync(); $('#filters').classList.add('hidden'); if (!S.pick.size) setScope('all'); else if (S.q) doSearch(S.q, true); };
}
function setScope(sc, fromUser) {
  S.scope = sc;
  $$('#scope button').forEach((b) => b.classList.toggle('on', b.dataset.scope === sc));
  if (sc === 'pick' && fromUser) { $('#filters').classList.toggle('hidden'); if (!$('#filters').classList.contains('hidden')) return; }
  else $('#filters').classList.add('hidden');
  if (S.q) doSearch(S.q, true);
}
function searchOnly(docId) {
  $$('#filters input').forEach((x) => (x.checked = x.dataset.doc === docId));
  S.pick = new Set([docId]); $('#scope [data-scope=pick]').textContent = 'Documents choisis (1)';
  S.scope = 'pick'; $$('#scope button').forEach((b) => b.classList.toggle('on', b.dataset.scope === 'pick'));
  $('#q').focus();
}

// ---------------- accueil ----------------
async function renderHome() {
  const c = S.catalog;
  const pdfMB = c.docs.reduce((s, d) => s + docBytes(d), 0) / 1e6;
  let h = `<div class="hero"><h2>Bibliothèque de référence</h2><p>Recherche plein texte hors ligne dans toute votre documentation ATPL et B787, avec références et pages d'origine.</p>
    <div class="stats"><div><b>${c.docs.length}</b><span>documents</span></div><div><b>${c.totalPages.toLocaleString('fr-FR')}</b><span>pages</span></div><div><b>${Math.round(pdfMB).toLocaleString('fr-FR')} Mo</b><span>PDF d'origine</span></div></div></div>`;
  h += `<div class="card"><h3>Thèmes fréquents</h3><div class="chips">${THEMES.map(([l, q]) => `<button class="chip" data-q="${esc(q)}">${esc(l)}</button>`).join('')}</div>
    <p class="muted small" style="margin:10px 0 0">Astuce : mettez une expression entre guillemets pour la chercher telle quelle, ex. "minimum fuel". Choisissez « Documents choisis » en haut pour limiter la recherche à certains documents.</p></div>`;
  for (const [cid, cname] of c.cats) {
    const ds = c.docs.filter((d) => d.cat === cid); if (!ds.length) continue;
    h += `<h2 class="cat"><i style="background:${CATC[cid]}"></i>${esc(cname)}</h2><div class="grid">${ds.map((d) => `<div class="tile" data-doc="${d.id}"><span class="bar2" style="background:${CATC[cid]}"></span><div><b>${esc(d.title)}</b><span>${d.pages} pages${d.ocr > d.pages * 0.3 ? ' · texte OCR' : ''}</span></div></div>`).join('')}</div>`;
  }
  $('#view-home').innerHTML = h;
  $$('#view-home [data-q]').forEach((b) => (b.onclick = () => { $('#q').value = b.dataset.q; doSearch(b.dataset.q); }));
  $$('#view-home [data-doc]').forEach((b) => (b.onclick = () => openDoc(b.dataset.doc, 1)));
}

// ---------------- recherche ----------------
async function doSearch(q, noPush) {
  q = q.trim(); if (!q) return;
  S.q = q;
  if (!noPush) history.pushState({ v: 'results', q }, '');
  show('results');
  $('#view-results').innerHTML = '<p class="muted">Recherche…</p>';
  let docs = S.scope === 'pick' && S.pick.size ? [...S.pick] : null;
  if (S.lang !== 'all') docs = (docs || S.catalog.docs.map((d) => d.id)).filter((id) => S.docs[id].lang === S.lang);
  const res = await call({ type: 'search', q, opts: { gloss: $('#gloss').checked, docs, limit: 1500 } });
  res.scoped = docs;
  S.last = res;
  renderResults(res);
  const hist = ((await kvGet('history')) || []).filter((x) => x !== q); hist.unshift(q); kvSet('history', hist.slice(0, 20));
}
function hl(text, marks) { let out = '', last = 0; for (const [a, b] of marks) { out += esc(text.slice(last, a)) + '<mark>' + esc(text.slice(a, b)) + '</mark>'; last = b; } return out + esc(text.slice(last)); }
const selKey = (doc, page) => doc + ':' + page;
function groupHits(hits) {
  const byDoc = new Map();
  for (const h of hits) { if (!byDoc.has(h.doc)) byDoc.set(h.doc, []); byDoc.get(h.doc).push(h); }
  const cats = S.catalog.cats.map(([cid, cname]) => ({ cid, cname, docs: [] }));
  for (const [doc, hs] of byDoc) { const d = S.docs[doc]; cats.find((x) => x.cid === d.cat).docs.push({ d, hits: hs, best: hs[0].score }); }
  for (const c of cats) c.docs.sort((a, b) => b.best - a.best);
  return cats;
}
function renderResults(res) {
  const langTxt = S.lang === 'fr' ? ' · sources en français' : S.lang === 'en' ? ' · sources en anglais' : '';
  const scopeTxt = (S.scope === 'pick' && S.pick.size ? `dans ${S.pick.size} document${S.pick.size > 1 ? 's' : ''} choisi${S.pick.size > 1 ? 's' : ''}` : 'dans toute la base') + langTxt;
  if (!res.hits.length) { $('#view-results').innerHTML = `<div class="card"><b>Aucun résultat pour « ${esc(S.q)} » ${scopeTxt}.</b><p class="muted">Essayez un autre mot, l'équivalent anglais, ou élargissez à toute la base.</p></div>`; return; }
  const cats = groupHits(res.hits);
  const terms = res.groups.map((g) => g.variants.length > 1 ? `<b>${esc(g.label)}</b> <span class="muted">(+ ${esc(g.variants.slice(1, 6).join(', '))}${g.variants.length > 6 ? '…' : ''})</span>` : `<b>${esc(g.label)}</b>`).join(' · ');
  const scopedCats = new Set(res.scoped ? res.scoped.map((id) => S.docs[id].cat) : S.catalog.cats.map((c) => c[0]));
  let h = `<div class="card"><div class="rhead"><span class="count">${res.total.toLocaleString('fr-FR')} pages</span><span class="muted">${scopeTxt} · ${res.ms} ms</span></div><div>${terms}</div>
    ${res.partial ? '<p class="muted small">Aucune page ne contient tous les mots : résultats partiels.</p>' : ''}
    <div class="jump">${cats.filter((c) => scopedCats.has(c.cid)).map((c) => `<a href="#" data-jump="${c.cid}" class="${c.docs.length ? '' : 'none'}"><i style="background:${CATC[c.cid]}"></i>${esc(c.cname)} · ${c.docs.reduce((s, d) => s + d.hits.length, 0)}</a>`).join('')}</div>
    <p class="muted small" style="margin:6px 0 0">Touchez une référence pour ouvrir la page d'origine. ＋ ajoute l'extrait au dossier PDF (sinon les meilleurs extraits sont pris automatiquement).</p></div>`;
  for (const c of cats) {
    if (!scopedCats.has(c.cid)) continue;
    h += `<h2 class="cat" id="cat-${c.cid}"><i style="background:${CATC[c.cid]}"></i>${esc(c.cname)}</h2>`;
    if (!c.docs.length) { h += `<p class="none-note">Aucune mention de ce thème dans les documents « ${esc(c.cname)} »${res.scoped ? ' choisis' : ''}.</p>`; continue; }
    for (const { d, hits } of c.docs) {
      h += `<div class="card doccard"><div class="dh"><b>${esc(d.title)}</b><span class="muted small">${hits.length} page${hits.length > 1 ? 's' : ''}</span></div>`;
      hits.forEach((x, i) => { h += hitHtml(d, x, i >= 3); });
      if (hits.length > 3) h += `<button class="btn more">Afficher les ${hits.length - 3} autres pages</button>`;
      h += '</div>';
    }
  }
  const el = $('#view-results'); el.innerHTML = h; el.scrollTop = 0;
  $$('[data-jump]', el).forEach((a) => (a.onclick = (e) => { e.preventDefault(); const t = $('#cat-' + a.dataset.jump); if (t) t.scrollIntoView({ behavior: 'smooth' }); }));
  $$('.more', el).forEach((b) => (b.onclick = () => { $$('.hit.hidden', b.parentElement).forEach((x) => x.classList.remove('hidden')); b.remove(); }));
  $$('[data-open]', el).forEach((b) => (b.onclick = (e) => { e.preventDefault(); const [doc, p] = b.dataset.open.split(':'); openDoc(doc, +p, S.q); }));
  $$('[data-add]', el).forEach((b) => (b.onclick = () => { const [doc, p] = b.dataset.add.split(':'); toggleSel(doc, +p, findHit(doc, +p)); const on = S.sel.has(selKey(doc, +p)); b.classList.toggle('sel', on); b.textContent = on ? '✓ Dossier' : '＋ Dossier'; }));
  updateFab();
}
const findHit = (doc, page) => S.last && S.last.hits.find((h) => h.doc === doc && h.page === page);
function hitHtml(d, x, hidden) {
  const k = selKey(d.id, x.page), on = S.sel.has(k);
  return `<div class="hit${hidden ? ' hidden' : ''}"><div class="ref"><a data-open="${k}">${esc(d.title)} · page ${x.page} ›</a>
    <span class="acts"><button class="btn${on ? ' sel' : ''}" data-add="${k}">${on ? '✓ Dossier' : '＋ Dossier'}</button></span></div>
    <div class="snip" data-open="${k}">${x.snippet.cutStart ? '… ' : ''}${hl(x.snippet.text, x.snippet.marks)}${x.snippet.cutEnd ? ' …' : ''}</div></div>`;
}
function toggleSel(doc, page, hit) {
  const k = selKey(doc, page);
  if (S.sel.has(k)) S.sel.delete(k); else S.sel.set(k, { doc, page, q: S.q, snippet: hit ? hit.snippet : null, score: hit ? hit.score : 0 });
  updateFab();
}
function updateFab() { $('#dossierfab').classList.toggle('hidden', !(S.view === 'results' || S.sel.size)); $('#selcount').textContent = S.sel.size ? `(${S.sel.size})` : ''; }

// ---------------- lecteur PDF ----------------
const chunkCache = new Map(); // clé doc:k -> Promise<PDFDocumentProxy>
let renderTask = null, renderSeq = 0;
function chunkUrl(d, k) { const c = d.pdf.chunks[k]; return `${d.pdf.base || ''}pdf/${d.pdf.slug}/c${k}.bin?v=${c.h}`; }
async function chunkBytes(d, k) {
  const url = new URL(chunkUrl(d, k), location.href).href;
  let r = 'caches' in window ? await caches.match(url) : null;
  if (!r) {
    r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    if ('caches' in window) { const c = await caches.open('atpl-data'); await c.put(url, r.clone()); }
  }
  return new Uint8Array(await decryptBuf(await r.arrayBuffer()));
}
function getChunk(d, k) {
  const key = d.id + ':' + k;
  if (!chunkCache.has(key)) {
    const p = chunkBytes(d, k).then((data) => pdfjsLib.getDocument({ data, cMapUrl: './vendor/cmaps/', cMapPacked: true, standardFontDataUrl: './vendor/standard_fonts/', isEvalSupported: false }).promise);
    p.catch(() => chunkCache.delete(key));
    chunkCache.set(key, p);
    if (chunkCache.size > 4) { const old = chunkCache.keys().next().value; chunkCache.get(old).then((x) => x.destroy()).catch(() => {}); chunkCache.delete(old); }
  }
  return chunkCache.get(key);
}
function initViewer() {
  $('#vback').onclick = () => history.back();
  $('#vprev').onclick = () => gotoPage(S.v.page - 1);
  $('#vnext').onclick = () => gotoPage(S.v.page + 1);
  $('#vpage').onchange = () => gotoPage(+$('#vpage').value);
  $('#vzin').onclick = () => setZoom((S.v.zoom || fitScale()) * 1.25);
  $('#vzout').onclick = () => setZoom((S.v.zoom || fitScale()) / 1.25);
  $('#vfit').onclick = () => setZoom(0);
  $('#vmode').onclick = () => { S.v.mode = S.v.mode === 'pdf' ? 'text' : 'pdf'; renderPage(); };
  $('#voutline').onclick = () => $('#vol').classList.toggle('hidden');
  $('#volclose').onclick = () => $('#vol').classList.add('hidden');
  $('#vadd').onclick = () => { toggleSel(S.v.doc, S.v.page, null); refreshAddBtn(); };
  $('#vshare').onclick = openExtract;
  $('#xcancel').onclick = () => $('#xdlg').classList.add('hidden');
  $('#xgo').onclick = doExtract;
  // gestes : balayage horizontal
  let sx = 0, sy = 0, st = 0;
  const sc = $('#vscroll');
  sc.addEventListener('touchstart', (e) => { if (e.touches.length === 1) { sx = e.touches[0].clientX; sy = e.touches[0].clientY; st = Date.now(); } }, { passive: true });
  sc.addEventListener('touchend', (e) => {
    const t = e.changedTouches[0]; const dx = t.clientX - sx, dy = t.clientY - sy;
    const noHScroll = sc.scrollWidth <= sc.clientWidth + 2;
    if (noHScroll && Date.now() - st < 600 && Math.abs(dx) > 70 && Math.abs(dy) < 50) gotoPage(S.v.page + (dx < 0 ? 1 : -1));
  }, { passive: true });
  let lastTap = 0;
  $('#vpagebox').addEventListener('touchend', () => { const n = Date.now(); if (n - lastTap < 300) setZoom(S.v.zoom ? 0 : fitScale() * 2); lastTap = n; });
  addEventListener('keydown', (e) => {
    if (S.view !== 'viewer' || /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') gotoPage(S.v.page + 1);
    if (e.key === 'ArrowLeft' || e.key === 'PageUp') gotoPage(S.v.page - 1);
  });
  addEventListener('resize', () => { if (S.view === 'viewer' && !S.v.zoom) renderPage(); });
}
async function openDoc(docId, page, q, noPush) {
  const d = S.docs[docId]; if (!d) return;
  if (S.view !== 'viewer') S.prevView = S.view;
  const sameDoc = S.v.doc === docId;
  S.v.doc = docId; S.v.q = q || ''; S.v.page = Math.min(Math.max(1, page || (sameDoc ? S.v.page : 1)), d.pages);
  if (!noPush) history.pushState({ v: 'viewer', doc: docId, page: S.v.page, q: S.v.q }, '');
  show('viewer');
  $('#vdoc').textContent = d.title;
  $('#vof').textContent = '/ ' + d.pages;
  $('#vpage').max = d.pages;
  // signets
  const ol = (d.pdf && d.pdf.outline) || [];
  $('#voutline').classList.toggle('hidden', !ol.length);
  $('#vollist').innerHTML = ol.map(([lvl, t, p]) => `<div data-p="${p}" style="padding-left:${12 + lvl * 14}px"><b style="font-weight:${lvl ? 400 : 600}">${esc(t)}</b><span>${p}</span></div>`).join('');
  $$('#vollist [data-p]').forEach((el) => (el.onclick = () => { gotoPage(+el.dataset.p); if (innerWidth < 900) $('#vol').classList.add('hidden'); }));
  if (!d.pdf) S.v.mode = 'text';
  $$('#sidelist .sitem[data-doc]').forEach((x) => x.classList.toggle('on', x.dataset.doc === docId));
  await renderPage();
  const rd = ((await kvGet('recentDocs')) || []).filter((x) => x.doc !== docId); rd.unshift({ doc: docId, page: S.v.page }); kvSet('recentDocs', rd.slice(0, 15));
}
function gotoPage(p) {
  const d = S.docs[S.v.doc]; p = Math.min(Math.max(1, p), d.pages);
  if (p === S.v.page) return;
  S.v.page = p; history.replaceState({ v: 'viewer', doc: S.v.doc, page: p, q: S.v.q }, '');
  renderPage(); $('#vscroll').scrollTop = 0;
}
function fitScale() { return S.v._fit || 1; }
function setZoom(z) { S.v.zoom = z ? Math.min(Math.max(z, 0.3), 6) : 0; renderPage(); }
function refreshAddBtn() { const on = S.sel.has(selKey(S.v.doc, S.v.page)); $('#vadd').textContent = on ? '✓ Dossier' : '＋ Dossier'; $('#vadd').classList.toggle('on', on); }

async function renderPage() {
  const seq = ++renderSeq;
  const d = S.docs[S.v.doc], p = S.v.page;
  $('#vpage').value = p;
  $('#vsub').textContent = `${catName(d.cat)} · page ${p} sur ${d.pages}${d.ocr > d.pages * 0.3 ? ' · texte OCR' : ''}`;
  $('#vmode').textContent = S.v.mode === 'pdf' ? 'Texte' : 'Page PDF';
  $('#vmode').classList.toggle('hidden', !d.pdf);
  refreshAddBtn();
  const showText = async (msg) => {
    const r = await call({ type: 'page', doc: d.id, page: p, q: S.v.q, gloss: $('#gloss').checked });
    if (seq !== renderSeq) return;
    $('#vpagebox').classList.add('hidden'); $('#vtext').classList.remove('hidden');
    $('#vtext').innerHTML = (msg ? `<div class="muted small" style="margin-bottom:10px">${msg}</div>` : '') + (hl(r.text, r.marks) || '<i>(page sans texte : schéma ou image)</i>');
    $('#vmsg').classList.add('hidden');
    const m = $('#vtext mark'); if (m) m.scrollIntoView({ block: 'center' });
  };
  if (S.v.mode === 'text' || !d.pdf) return showText();
  const k = Math.floor((p - 1) / d.pdf.ch);
  let pdf;
  try { pdf = await getChunk(d, k); }
  catch (e) { return showText(navigator.onLine ? 'Page d\'origine indisponible (' + esc(e.message) + '). Texte de la page :' : 'Page d\'origine non téléchargée sur cet iPad (hors ligne). Voici le texte de la page. Pour garder ce PDF, touchez « iPad … Mo » en haut puis cochez ce document.'); }
  if (seq !== renderSeq) return;
  const page = await pdf.getPage(p - d.pdf.chunks[k].a + 1);
  const sc = $('#vscroll');
  const base = page.getViewport({ scale: 1 });
  const avail = sc.clientWidth - 28;
  S.v._fit = Math.max(0.3, avail / base.width);
  const scale = S.v.zoom || S.v._fit;
  const vp = page.getViewport({ scale });
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  let out = dpr; const maxPix = 16e6; if (vp.width * vp.height * out * out > maxPix) out = Math.sqrt(maxPix / (vp.width * vp.height));
  const cv = $('#vcanvas');
  if (renderTask) { try { renderTask.cancel(); } catch (e) {} }
  const tmp = document.createElement('canvas');
  tmp.width = Math.floor(vp.width * out); tmp.height = Math.floor(vp.height * out);
  renderTask = page.render({ canvasContext: tmp.getContext('2d'), viewport: vp, transform: out !== 1 ? [out, 0, 0, out, 0, 0] : null });
  try { await renderTask.promise; } catch (e) { return; }
  if (seq !== renderSeq) return;
  cv.width = tmp.width; cv.height = tmp.height; cv.getContext('2d').drawImage(tmp, 0, 0);
  cv.style.width = Math.floor(vp.width) + 'px'; cv.style.height = Math.floor(vp.height) + 'px';
  cv.classList.add('inv');
  $('#vtext').classList.add('hidden'); $('#vmsg').classList.add('hidden'); $('#vpagebox').classList.remove('hidden');
  // surlignage des termes recherchés sur la page d'origine
  const hlBox = $('#vhl'); hlBox.innerHTML = '';
  if (S.v.q) {
    const r = await call({ type: 'terms', q: S.v.q, gloss: $('#gloss').checked });
    const tc = await page.getTextContent();
    let first = null;
    for (const it of tc.items) {
      if (!it.str) continue;
      const n = normStr(it.str);
      for (const v of r) {
        let i = n.indexOf(v);
        while (i !== -1) {
          const tr = pdfjsLib.Util.transform(vp.transform, it.transform);
          const fh = Math.hypot(tr[2], tr[3]);
          const w = it.width * scale;
          const x0 = tr[4] + w * (i / n.length), x1 = tr[4] + w * ((i + v.length) / n.length);
          const div = document.createElement('div');
          div.style.cssText = `left:${x0}px;top:${tr[5] - fh}px;width:${Math.max(4, x1 - x0)}px;height:${fh * 1.15}px`;
          hlBox.appendChild(div); if (!first) first = div;
          i = n.indexOf(v, i + v.length);
        }
      }
    }
    if (first && !S.v.zoom) { /* page entière visible en largeur : on fait défiler jusqu'au premier terme */ const top = first.offsetTop - sc.clientHeight / 3; if (top > 0) sc.scrollTop = top; }
  }
  // précharger la tranche suivante
  const nk = Math.floor(p / d.pdf.ch); if (nk !== k && nk < d.pdf.chunks.length) getChunk(d, nk).catch(() => {});
}
function normStr(s) { return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); }

// ---------------- extraction de pages ----------------
function openExtract() {
  const d = S.docs[S.v.doc];
  if (!d.pdf) return;
  $('#xdoc').textContent = d.title + ` (${d.pages} pages)`;
  $('#xfrom').value = S.v.page; $('#xto').value = S.v.page; $('#xfrom').max = $('#xto').max = d.pages;
  $('#xmsg').textContent = '';
  $('#xdlg').classList.remove('hidden');
}
async function doExtract() {
  const d = S.docs[S.v.doc];
  let a = +$('#xfrom').value, b = +$('#xto').value;
  if (!(a >= 1 && b >= a && b <= d.pages)) { $('#xmsg').textContent = 'Pages invalides.'; return; }
  if (b - a + 1 > 200) { $('#xmsg').textContent = '200 pages au plus par extraction.'; return; }
  if (!window.PDFLib) { $('#xmsg').textContent = 'Module PDF non chargé.'; return; }
  $('#xmsg').textContent = 'Création du PDF…';
  try {
    const out = await PDFLib.PDFDocument.create();
    for (let k = Math.floor((a - 1) / d.pdf.ch); k <= Math.floor((b - 1) / d.pdf.ch); k++) {
      const src = await PDFLib.PDFDocument.load(await chunkBytes(d, k), { ignoreEncryption: true });
      const c = d.pdf.chunks[k];
      const idx = []; for (let p = Math.max(a, c.a); p <= Math.min(b, c.b); p++) idx.push(p - c.a);
      (await out.copyPages(src, idx)).forEach((pg) => out.addPage(pg));
    }
    out.setTitle(`${d.title} — p. ${a}${b > a ? '-' + b : ''}`);
    const bytes = await out.save();
    const name = `${d.title.replace(/[\\/:*?"<>|]/g, ' ')} p${a}${b > a ? '-' + b : ''}.pdf`;
    const file = new File([bytes], name, { type: 'application/pdf' });
    $('#xmsg').textContent = '';
    $('#xdlg').classList.add('hidden');
    if (navigator.canShare && navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    const url = URL.createObjectURL(file); const el = document.createElement('a'); el.href = url; el.download = name; el.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) { $('#xmsg').textContent = 'Échec : ' + e.message + (navigator.onLine ? '' : ' (pages non téléchargées ?)'); }
}

// ---------------- hors ligne (par document) ----------------
const docBytes = (d) => (d.pdf ? d.pdf.chunks.reduce((s, c) => s + c.size, 0) : 0);
const absUrl = (u) => new URL(u, location.href).href;
async function cachedSet() {
  if (!('caches' in window)) return new Set();
  const c = await caches.open('atpl-data');
  return new Set((await c.keys()).map((r) => r.url));
}
async function docStatus() {
  const have = await cachedSet(); const st = {};
  for (const d of S.catalog.docs) {
    if (!d.pdf) continue;
    let n = 0, b = 0; d.pdf.chunks.forEach((c, k) => { if (have.has(absUrl(chunkUrl(d, k)))) { n++; b += c.size; } });
    st[d.id] = { n, b, total: d.pdf.chunks.length, full: n === d.pdf.chunks.length };
  }
  return st;
}
async function checkOffline() {
  const st = await docStatus(); S.offst = st;
  const keep = new Set((await kvGet('keepDocs')) || []);
  const missing = [...keep].filter((id) => st[id] && !st[id].full).length;
  const onDev = Object.values(st).reduce((s, x) => s + x.b, 0);
  $('#offtxt').textContent = `iPad ${(onDev / 1e6).toFixed(0)} Mo`;
  $('#netdot').classList.toggle('warn', missing > 0);
  return st;
}
async function openOffline() {
  $('#odlg').classList.remove('hidden'); $('#omsg').textContent = '';
  const st = await checkOffline();
  const saved = await kvGet('keepDocs');
  const keep = new Set(saved || Object.keys(st));
  $('#otext').textContent = (S.catalog.docs.reduce((s, d) => s + d.size, 0) / 1e6).toFixed(0) + ' Mo';
  let h = '';
  for (const [cid, cname] of S.catalog.cats) {
    const ds = S.catalog.docs.filter((d) => d.cat === cid && d.pdf); if (!ds.length) continue;
    h += `<div class="oh">${esc(cname)}</div>`;
    for (const d of ds) {
      const x = st[d.id];
      h += `<label><input type="checkbox" data-doc="${d.id}"${keep.has(d.id) ? ' checked' : ''}><span class="t">${esc(d.title)}</span><span class="st${x.full ? ' ok' : ''}">${x.full ? 'sur l\'iPad' : x.n ? `${Math.round(100 * x.n / x.total)} %` : 'en ligne'}</span><span class="s">${(docBytes(d) / 1e6).toFixed(0)} Mo</span></label>`;
    }
  }
  $('#olist').innerHTML = h;
  const upd = () => {
    const sel = $$('#olist input:checked').map((x) => S.docs[x.dataset.doc]);
    const tot = sel.reduce((s, d) => s + docBytes(d), 0);
    const on = Object.values(S.offst).reduce((s, x) => s + x.b, 0);
    $('#ostat').innerHTML = `Sélection : <b>${(tot / 1e6).toFixed(0)} Mo</b> · actuellement sur l'iPad : <b>${(on / 1e6).toFixed(0)} Mo</b>`;
    $('#obar').style.width = (100 * on / Math.max(1, tot, on)) + '%';
  };
  $('#olist').onchange = upd; upd();
  $('#oall').onclick = () => { const all = $$('#olist input'); const v = !all.every((x) => x.checked); all.forEach((x) => (x.checked = v)); upd(); };
}
let downloading = false;
async function applyOffline() {
  if (downloading) return; downloading = true; $('#ogo').disabled = true;
  const keep = $$('#olist input:checked').map((x) => x.dataset.doc);
  await kvSet('keepDocs', keep);
  const c = await caches.open('atpl-data');
  // retirer de l'iPad les documents décochés
  const keepSet = new Set(keep);
  for (const d of S.catalog.docs) if (d.pdf && !keepSet.has(d.id)) for (let k = 0; k < d.pdf.chunks.length; k++) await c.delete(absUrl(chunkUrl(d, k)), { ignoreSearch: true });
  // télécharger les documents cochés + modules du lecteur
  const list = [];
  for (const id of keep) { const d = S.docs[id]; d.pdf.chunks.forEach((ch, k) => list.push({ url: absUrl(chunkUrl(d, k)), size: ch.size })); }
  for (const u of S.catalog.vendor || []) list.push({ url: absUrl(u), size: 0 });
  const have = await cachedSet();
  const todo = list.filter((a) => !have.has(a.url));
  const tot = todo.reduce((s, a) => s + a.size, 0);
  let err = 0, bytes = 0;
  const run = async () => {
    while (todo.length) {
      const a = todo.shift();
      try { const r = await fetch(a.url, { cache: 'no-store' }); if (!r.ok) throw 0; await c.put(a.url, r); bytes += a.size; } catch (e) { err++; }
      $('#obar').style.width = (100 * bytes / Math.max(1, tot)) + '%';
      $('#omsg').textContent = `Téléchargement : ${(bytes / 1e6).toFixed(0)} / ${(tot / 1e6).toFixed(0)} Mo${err ? ` · ${err} erreurs` : ''}`;
    }
  };
  if (todo.length) await Promise.all([run(), run(), run(), run()]);
  downloading = false; $('#ogo').disabled = false;
  await openOffline();
  $('#omsg').textContent = err ? `${err} fichiers n'ont pas pu être téléchargés : vérifiez la connexion et relancez.` : 'C\'est à jour ✓';
}

// ---------------- dossier PDF ----------------
function openDossierDialog() {
  $('#dtitle').value = S.lang === 'en' ? (S.q ? 'Topic file: ' + S.q : 'Topic file') : (S.q ? 'Dossier : ' + S.q : 'Dossier thématique');
  $('#dclear').classList.toggle('hidden', !S.sel.size);
  $('#dlg').classList.remove('hidden');
}
const MODAL_RE = /\b(shall|must|should|not be|may not|doit|doivent|devra|devront|interdit|obligatoire|est tenu|sont tenus|minimum|maximum|at least|au moins|no less|not less|ne doit pas|not exceed|ne pas d[ée]passer)\b/i;
const NUM_RE = /\b\d+([.,]\d+)?\s?(ft|feet|pieds|kt|kts|nœuds|noeuds|nm|NM|min|minutes|%|m|km|sec|s|hpa|hPa|°|kg|t|lb|h|heures|fl|FL)\b|\bFL\s?\d{2,3}\b/;
function sentences(text) {
  const flat = text.replace(/-\n(?=[a-zà-ÿ])/g, '').replace(/\n(?![\n•\-–▪●○*]|\s*\(?[a-z0-9]{1,3}[).]\s)/g, ' ');
  return flat.split(/(?<=[.;:!?])\s+(?=[A-ZÀ-Ý(•\-–0-9"«])|\n+/).map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => s.length >= 40 && s.length <= 450);
}
const TR_EN = {"Résumé global et points à retenir": "Overall summary and key points", "Valeurs chiffrées à retenir": "Key figures", "Sommaire": "Contents", "ATPL Base · Dossier thématique": "ATPL Base · Topic file", "Résumé construit automatiquement, hors ligne, avec les phrases d'origine des extraits cités (sans reformulation). Chaque point renvoie à sa source.": "Summary built automatically, offline, from the original sentences of the quoted extracts (no rewording). Each point links to its source."};
const T = (x) => (S.lang === 'en' && TR_EN[x]) || x;
async function buildDossier() {
  $('#dlg').classList.add('hidden');
  const q = S.q, full = $('#dfull').checked, withSum = $('#dsum').checked;
  let items = [...S.sel.values()], auto = false;
  if (!items.length && $('#dauto').checked && S.last) {
    auto = true;
    for (const c of groupHits(S.last.hits)) for (const { hits } of c.docs.slice(0, 6)) for (const h of hits.slice(0, 3)) items.push({ doc: h.doc, page: h.page, q, snippet: h.snippet, score: h.score });
    items = items.slice(0, 80);
  }
  if (!items.length) { alert('Aucun extrait : faites une recherche ou sélectionnez des pages.'); return; }
  for (const it of items) {
    const r = await call({ type: 'page', doc: it.doc, page: it.page, q: it.q || q, gloss: $('#gloss').checked });
    it.full = r.text;
    if (full || !it.snippet) { it.text = r.text; it.tmarks = r.marks; }
    else {
      const c = (it.snippet.from + it.snippet.to) >> 1; let a = Math.max(0, c - 750), b = Math.min(r.text.length, a + 1500); a = Math.max(0, b - 1500);
      const nl = r.text.lastIndexOf('\n', a); if (a > 0 && nl !== -1 && a - nl < 200) a = nl + 1;
      const nl2 = r.text.indexOf('\n', b); if (b < r.text.length && nl2 !== -1 && nl2 - b < 200) b = nl2;
      it.text = (a > 0 ? '[…] ' : '') + r.text.slice(a, b) + (b < r.text.length ? ' […]' : '');
      const off = a > 0 ? 4 - a : -a; it.tmarks = r.marks.filter(([x, y]) => x >= a && y <= b).map(([x, y]) => [x + off, y + off]);
    }
  }
  const cats = S.catalog.cats.map(([cid, cname]) => ({ cid, cname, docs: new Map() }));
  for (const it of items) { const d = S.docs[it.doc]; const c = cats.find((x) => x.cid === d.cat); if (!c.docs.has(d.id)) c.docs.set(d.id, []); c.docs.get(d.id).push(it); }
  for (const c of cats) for (const arr of c.docs.values()) arr.sort((a, b) => a.page - b.page);
  const variants = (S.last ? S.last.groups : []).map((g) => g.variants.map(normStr));
  const date = new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
  const title = $('#dtitle').value || 'Dossier';
  const scoped = S.last && S.last.scoped;
  const scopeCats = new Set(scoped ? scoped.map((id) => S.docs[id].cat) : S.catalog.cats.map((c) => c[0]));
  let n = 0, toc = '<ol>', body = '';
  const present = cats.filter((c) => c.docs.size), absent = cats.filter((c) => !c.docs.size && c.cid !== 'doss' && scopeCats.has(c.cid));
  const ref = (it) => `<a class="cite" href="#" data-open="${it.doc}:${it.page}">[${esc(S.docs[it.doc].title)}, p. ${it.page}]</a>`;
  if (withSum) {
    n++; toc += `<li><a href="#s-sum">${T('Résumé global et points à retenir')}</a></li>`;
    body += `<h2 id="s-sum" class="first">${n}. ${T('Résumé global et points à retenir')}</h2>`;
    if (absent.length) body += `<p class="absent">Sources sans mention de ce thème${auto ? ' dans les meilleurs résultats' : ' dans la sélection'} : ${absent.map((c) => esc(c.cname)).join(', ')}.</p>`;
    body += `<p class="note">${T("Résumé construit automatiquement, hors ligne, avec les phrases d'origine des extraits cités (sans reformulation). Chaque point renvoie à sa source.")}</p>`;
    const keyPts = [];
    for (const c of present) {
      const cand = [];
      for (const arr of c.docs.values()) for (const it of arr) for (const s of sentences(it.full)) {
        const ns = normStr(s); let g = 0; variants.forEach((vs) => { if (vs.some((v) => ns.includes(v))) g++; });
        if (!g) continue;
        cand.push({ s, sc: g * 3 + (MODAL_RE.test(s) ? 2 : 0) + (NUM_RE.test(s) ? 2 : 0) + (it.score || 0) / 10, it, num: NUM_RE.test(s) });
      }
      cand.sort((a, b) => b.sc - a.sc);
      const seen = new Set(), pick = [];
      for (const x of cand) { const k = normStr(x.s).replace(/[^a-z0-9]/g, '').slice(0, 80); if (seen.has(k)) continue; seen.add(k); pick.push(x); if (pick.length >= 5) break; }
      if (!pick.length) continue;
      body += `<h3>${esc(c.cname)}</h3><ul class="sum">${pick.map((x) => `<li>${esc(x.s)} ${ref(x.it)}</li>`).join('')}</ul>`;
      cand.filter((x) => x.num).slice(0, 3).forEach((x) => { if (!keyPts.some((k) => k.s === x.s)) keyPts.push(x); });
    }
    if (keyPts.length) body += `<h3>${T('Valeurs chiffrées à retenir')}</h3><div class="key"><ul class="sum">${keyPts.slice(0, 14).map((x) => `<li>${esc(x.s)} ${ref(x.it)}</li>`).join('')}</ul></div>`;
  }
  for (const c of present) {
    n++; const sid = 's-' + c.cid;
    toc += `<li><a href="#${sid}">${esc(c.cname)}</a><ol>`;
    body += `<h2 id="${sid}"${!withSum && n === 1 ? ' class="first"' : ''}>${n}. ${esc(c.cname)}</h2>`;
    let m = 0;
    for (const [did, arr] of c.docs) {
      const d = S.docs[did]; m++;
      toc += `<li><a href="#${sid}-${m}">${esc(d.title)} (p. ${arr.map((x) => x.page).join(', ')})</a></li>`;
      body += `<h3 id="${sid}-${m}">${n}.${m} ${esc(d.title)}</h3>`;
      for (const it of arr) body += `<div class="cite"><a class="cite" href="#" data-open="${did}:${it.page}">Réf. : ${esc(d.title)} — « ${esc(d.file)} », page ${it.page}</a>${d.ocr > d.pages * 0.3 ? ' (texte OCR possible)' : ''}</div><blockquote>${hl(it.text, it.tmarks || [])}</blockquote>`;
    }
    toc += '</ol></li>';
  }
  if (absent.length && !withSum) body = `<p class="absent">Sources sans mention de ce thème : ${absent.map((c) => esc(c.cname)).join(', ')}.</p>` + body;
  toc += '</ol>';
  $('#doc').innerHTML = `<div class="cover"><div class="kicker">${T('ATPL Base · Dossier thématique')}</div><h1>${esc(title)}</h1><p>Recherche : « ${esc(q)} »${scoped ? ` · ${scoped.length} document(s) choisi(s)` : ' · toute la base'}</p><p>${items.length} extraits · ${present.length} catégories de sources</p><p class="note">Généré le ${date}${auto ? ' · extraits choisis automatiquement' : ''}</p></div>
    <div class="toc"><h2 class="first">${T('Sommaire')}</h2>${toc}</div>${body}`;
  $$('#doc [data-open]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); const [doc, p] = a.dataset.open.split(':'); $('#dossier').classList.add('hidden'); openDoc(doc, +p, q); }));
  $$('#doc .toc a').forEach((a) => (a.onclick = (e) => { e.preventDefault(); const t = $(a.getAttribute('href')); if (t) t.scrollIntoView(); }));
  $('#dossier').classList.remove('hidden'); $('#dossier').scrollTop = 0;
  document.title = title;
}

boot();
