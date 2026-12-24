// SITUATIONS QUI SE RÉPÈTENT (PC) : « tant de tirs / corners / attaques dangereuses en 3, 5 ou 10 minutes » → but, corners, cartons ou fautes ensuite.
// Deux bases : les relevés toutes les 10 à 30 s de tous les championnats (archives et suivi en direct du PC) et le fil des grands matchs (fil.mjs).
// Une situation est gardée si elle se confirme sur les 40 % de matchs les plus récents, jamais regardés pendant la recherche.
//   node situations.mjs            une recherche (écrit <adlane-server>/joueurs/situations.json)
//   node situations.mjs --essai    même chose, sans rien écrire
//   node situations.mjs --test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { FIL, lireFils } from './fil.mjs';
import { lireMatchs } from './joueurs.mjs';
import { ajuster } from './pronos.mjs';

const RACINE = path.dirname(path.dirname(FIL));
export const FICHIER = path.join(path.dirname(FIL), 'situations.json');
const NUM = { 26: 'cartons jaunes', 45: 'attaques', 58: 'attaques dangereuses', 59: 'tirs cadrés', 60: 'tirs non cadrés', 70: 'corners' };
export const FENETRES = [3, 5, 10];
/** Ce qu'on veut annoncer. `eq` : pour l'équipe étudiée ; sinon pour le match. `d` : dans les d minutes. */
export const RESULTATS = {
  but: { eq: 1, k: 'buts', n: 1, d: 10, t: 'cette équipe marque dans les 10 min' }, but2: { k: 'buts', n: 1, d: 10, t: 'un but dans les 10 min' },
  corner: { eq: 1, k: 'corners', n: 1, d: 5, t: 'cette équipe obtient un corner dans les 5 min' }, corners2: { eq: 1, k: 'corners', n: 2, d: 10, t: 'cette équipe obtient au moins 2 corners dans les 10 min' }, corners3: { k: 'corners', n: 3, d: 10, t: 'au moins 3 corners dans les 10 min' },
  carton: { eq: 1, k: 'cartons jaunes', n: 1, d: 10, t: 'cette équipe prend un jaune dans les 10 min' }, fautes: { k: 'fautes', n: 4, d: 10, t: 'au moins 4 fautes dans les 10 min' },
  cadre: { eq: 1, k: 'tirs cadrés', n: 1, d: 10, t: 'cette équipe cadre au moins un tir dans les 10 min' }, cadres2: { eq: 1, k: 'tirs cadrés', n: 2, d: 10, t: 'cette équipe cadre au moins 2 tirs dans les 10 min' }, carton2: { k: 'cartons jaunes', n: 1, d: 10, t: 'un carton jaune dans les 10 min' }, fautes3: { eq: 1, k: 'fautes', n: 3, d: 10, t: 'cette équipe commet au moins 3 fautes dans les 10 min' },
};
/** Photo d'un relevé : { m: minute de jeu, mt: mi-temps, s: { stat: [dom, ext] } }, toujours en cumul depuis le début du match. */
const total = (s) => { if (s['tirs cadrés'] && s['tirs non cadrés']) s.tirs = [0, 1].map((e) => s['tirs cadrés'][e] + s['tirs non cadrés'][e]); return s; };
/** Relevé d'archive (cotes.mjs) → photo. */
export function photoArchive(sec, per, score, st) { const s = { buts: score.split('-').map(Number) }; for (const [i, nom] of Object.entries(NUM)) if (st[i]) s[nom] = st[i]; return { m: sec / 60, mt: per, s: total(s) }; }
/** Relevé du suivi en direct (30 s) → photo ; `t` en vraies minutes pour ne pas dépendre de l'arrondi. */
export function photoDirect(x) { const p = [x.side.h, x.side.a], g = (i) => [p[0][i], p[1][i]], s = { buts: [x.home, x.away], tirs: g(0), 'tirs cadrés': g(1), corners: g(2), 'cartons jaunes': g(3) }; if (p[0][4] + p[1][4] > 0) s.fautes = g(4); Object.assign(s, x.att); return { m: x.minute, mt: x.status === '2H' ? 2 : 1, s }; }
/** Photos minute par minute d'un grand match, tirées de toutes ses actions ; en direct, s'arrêter à la minute en cours. */
export function photosFil(f) {
  const venu = (c) => (a) => /^(shot|goal)/.test(a[2]) && (a[6] ?? '').includes(c), sup = [['tirs de près', (a) => /^(shot|goal)/.test(a[2]) && a[4] != null && a[4] <= 0.12], ['tirs bloqués', (a) => a[2] === 'shot-blocked'], ['tirs sur centre', venu('c')], ['tirs après corner ou coup de pied arrêté', (a) => venu('k')(a) || venu('s')(a)], ['tirs en contre-attaque', venu('b')], ['têtes', venu('h')], ['fautes près de son but', (a) => a[2] === 'foul' && a[6] === 'a'], ['changements', (a) => /^subst/.test(a[2])]];
  const q = [['tirs', /^(shot|goal|penalty)/], ['tirs cadrés', /^(shot-on|goal|penalty---(scored|saved))/], ['corners', /^corner/], ['fautes', /^foul/], ['hors-jeu', /^offside/], ['cartons jaunes', /^yellow/], ['buts', /^(goal|penalty---scored)/]].map(([k, re]) => [k, (a) => re.test(a[2])]).concat(sup), r = [], l = f.fil.filter((a) => a[3] != null && a[0] <= 2);
  for (const mt of [1, 2]) for (let m = mt === 1 ? 0 : 45; m <= (mt === 1 ? 45 : 90); m++) { const s = {}; for (const [k, re] of q) { s[k] = [0, 0]; for (const a of l) if ((a[0] < mt || (a[0] === mt && a[1] <= m)) && re(a)) s[k][a[3]]++; } r.push({ m, mt, s }); }
  return r;
}
/** Photo la plus proche de la minute m (à 1 minute près), même mi-temps. */
const vers = (ph, m, mt) => { let b = null, e = 1.01; for (const p of ph) if (p.mt === mt && Math.abs(p.m - m) < e) { b = p; e = Math.abs(p.m - m); } return b; };
/** Ce qui s'est passé récemment : `nous` / `eux` / `match`, sur chaque fenêtre. */
export function recents(ph, x, e) {
  const S = {}; for (const W of FENETRES) { const r = vers(ph, x.m - W, x.mt); if (!r) continue; for (const k in x.s) { if (!r.s[k]) continue; const a = x.s[k][e] - r.s[k][e], b = x.s[k][1 - e] - r.s[k][1 - e]; if (a < 0 || b < 0) continue; S[`nous|${k}|${W}`] = a; S[`eux|${k}|${W}`] = b; S[`match|${k}|${W}`] = a + b; } } return S;
}
const vrai = (c, S) => S[c.s] != null && (c.op === '>=' ? S[c.s] >= c.v : S[c.s] <= c.v);
export const nommer = (si) => si.map((c) => { const [q, k, W] = c.s.split('|'); return `${c.op === '>=' ? 'au moins' : c.v ? 'au plus' : 'aucun(e)'} ${c.op === '<=' && !c.v ? '' : `${c.v} `}${k}${q === 'eux' ? " de l'adversaire" : q === 'match' ? ' (deux équipes)' : ''} en ${W} min`; }).join(' et ');
export const lireSituations = () => { try { return JSON.parse(fs.readFileSync(FICHIER, 'utf8')).gardees; } catch { return []; } };
/** Les seuls moments où les pourcentages ont été mesurés : assez loin de la pause pour que les 10 minutes suivantes soient jouées dans la même mi-temps. */
const mesurable = (x) => x.m >= 12 && x.m <= 85 && !(x.mt === 1 && x.m > 40) && !(x.mt === 2 && x.m < 50);
/** Situations confirmées présentes maintenant : la plus solide par résultat et par équipe. */
export function detecterSituations(ph, x, L) {
  if (!L.length || !mesurable(x)) return []; const S = [recents(ph, x, 0), recents(ph, x, 1)], r = new Map();
  for (const g of L) for (const e of [0, 1]) if (g.si.every((c) => vrai(c, S[e]))) { const eq = RESULTATS[g.r].eq ? e : null, k = `${g.r}|${eq}`; if (!r.has(k) || r.get(k).g.obtenu - r.get(k).g.habituel < g.obtenu - g.habituel) r.set(k, { g, eq }); }
  return [...r.values()];
}
export const direSituation = ({ g, eq }, noms) => `Situation déjà vue ${g.n} fois : ${nommer(g.si)}${eq == null ? '' : ` (${noms[eq]})`} → ${RESULTATS[g.r].t} : ${Math.round(100 * g.obtenu)} % des cas, ${Math.round(100 * g.habituel)} % d'habitude au même moment${Math.abs(g.au_dela) >= 2 ? '' : ' (déjà compris dans les totaux du match)'}.`;

/** Matchs relevés toutes les 30 s environ : archives, puis suivi en direct de ce PC (qui grandit chaque jour). */
function lireArchives() {
  const r = [], d = path.join(RACINE, 'cotes'), direct = path.join(RACINE, 'direct');
  if (fs.existsSync(d)) for (const f of fs.readdirSync(d).filter((x) => /^\d{4}-\d\d-\d\d\.jsonl(\.gz)?$/.test(x)).sort()) {
    const M = new Map(), b = fs.readFileSync(path.join(d, f));
    for (const L of (f.endsWith('.gz') ? zlib.gunzipSync(b) : b).toString().split('\n')) {
      if (!L) continue; let x; try { x = JSON.parse(L); } catch { continue; }
      const g = M.get(x.g) ?? { ph: [], st: null, last: 0 }; M.set(x.g, g); if (x.st) { const a = x.st.split(','), o = {}; for (let i = 0; i + 2 < a.length; i += 3) o[a[i]] = [+a[i + 1], +a[i + 2]]; g.st = o; }
      if (g.st && x.t - g.last >= 28_000 && (x.p === 1 || x.p === 2) && x.sc) { g.last = x.t; g.ph.push(photoArchive(x.s, x.p, x.sc, g.st)); }
    }
    for (const g of M.values()) if (g.ph.length >= 20) r.push({ ph: g.ph });
  }
  if (fs.existsSync(direct)) for (const f of fs.readdirSync(direct).filter((x) => x.endsWith('.jsonl')).sort()) {
    const M = new Map(); for (const L of fs.readFileSync(path.join(direct, f), 'utf8').split('\n')) { let x; try { x = JSON.parse(L); } catch { continue; } if (x.s?.side && (x.s.status === '1H' || x.s.status === '2H')) M.set(x.k, [...(M.get(x.k) ?? []), photoDirect(x.s)]); }
    for (const ph of M.values()) if (ph.length >= 20 && ph.at(-1).s.tirs[0] + ph.at(-1).s.tirs[1] > 0) r.push({ ph });
  }
  return r;
}
/** Tous les moments d'une base, toutes les 2 minutes, avec ce qui a suivi. */
function moments(ms) {
  const L = []; ms.forEach(({ ph }, mi) => { let der = -9; for (const x of ph) {
    if (!mesurable(x) || (x.m - der < 2 && x.m > der)) continue; der = x.m; const T = x.m;
    const fut = {}; for (const d of [5, 10]) fut[d] = vers(ph, T + d, x.mt); const deux = vers(ph, T + 1, x.mt); if (!fut[5]) continue;
    for (const e of [0, 1]) {
      const S = recents(ph, x, e); if (!Object.keys(S).length) continue; const y = {};
      // Le but de la première minute ne compte pas : trop tard pour en faire un prono.
      for (const [k, R] of Object.entries(RESULTATS)) { const f = fut[R.d], a = (R.k === 'buts' ? deux : x)?.s[R.k], b = f?.s[R.k]; if (!a || !b || (!R.eq && e)) continue; const n = R.eq ? b[e] - a[e] : b[0] + b[1] - a[0] - a[1]; if (n >= 0) y[k] = +(n >= R.n); }
      const z = T / 90, u = (k) => (x.s[k] ? [x.s[k][e], x.s[k][1 - e]].map((v) => (v * 45) / (T + 20)) : [0, 0]), g = x.s.buts[e] - x.s.buts[1 - e];
      L.push({ mi, S, y, B: [1, z, z * z, x.mt - 1, Math.max(-2, Math.min(2, g)), Math.abs(g)], T: ['tirs', 'corners', 'attaques dangereuses', 'cartons jaunes', 'fautes'].flatMap((k) => u(k)) });
    }
  } }); return L;
}
function chercher(nom, ms) {
  const L = moments(ms), COUPE = Math.floor(ms.length * 0.6), noms = [...new Set(L.flatMap((l) => Object.keys(l.S)))], gardees = []; let essais = 0;
  console.log(`\n== ${nom} : ${ms.length} matchs, ${L.length} moments`);
  for (const [r, R] of Object.entries(RESULTATS)) {
    const l = L.filter((x) => x.y[r] != null), A = l.filter((x) => x.mi < COUPE), N = l.filter((x) => x.mi >= COUPE); if (A.length < 5000) continue;
    for (const [c, f] of [['p', (x) => x.B], ['p2', (x) => [...x.B, ...x.T]]]) { const E = A.filter((_, i) => i % 4 === 0), w = ajuster(E.map(f), E.map((x) => x.y[r]), { logistique: true, prior: new Array(f(A[0]).length).fill(0) }); for (const x of l) x[c] = 1 / (1 + Math.exp(-f(x).reduce((a, v, i) => a + v * w[i], 0))); }
    // Une condition = un masque calculé une fois ; l'habituel est recalé sur le témoin de la même période.
    const prep = (D) => { const t = { D, masques: new Map(), y: Uint8Array.from(D, (x) => x.y[r]) }; for (const c of ['p', 'p2']) { const p = Float64Array.from(D, (x) => x[c]), k = t.y.reduce((a, v) => a + v, 0) / p.reduce((a, v) => a + v, 0); t[c] = p.map((v) => v * k); } return t; }, dA = prep(A), dN = prep(N);
    const masque = (t, c) => { const k = JSON.stringify(c); let m = t.masques.get(k); if (!m) { m = Uint8Array.from(t.D, (x) => +vrai(c, x.S)); t.masques.set(k, m); } return m; };
    const mes = (si, t, c = 'p') => { const [m1, m2] = si.map((q) => masque(t, q)), P = t[c], M = new Float64Array(ms.length); let n = 0, o = 0, p = 0; for (let i = 0; i < P.length; i++) if (m1[i] && (!m2 || m2[i])) { n++; o += t.y[i]; p += P[i]; M[t.D[i].mi] += t.y[i] - P[i]; } let v = 0; for (const e of M) v += e * e; return { n, obtenu: o / n, habituel: p / n, z: (o - p) / Math.sqrt(v || 1) }; };
    const simples = []; for (const s of noms) { if (!R.eq && !s.startsWith('match')) continue; const v = A.map((x) => x.S[s]).filter((x) => x != null).sort((a, b) => a - b); if (v.length < 4000) continue; const q = (f) => v[Math.floor(f * (v.length - 1))]; for (const [op, k] of new Set([['>=', q(0.8)], ['>=', q(0.92)], ['>=', q(0.98)], ['<=', q(0.1)]].filter(([o, k]) => (o === '>=' ? k > 0 : k < q(0.6))).map(JSON.stringify)).values().map(JSON.parse)) simples.push({ si: [{ s, op, v: k }], ...mes([{ s, op, v: k }], dA) }); }
    const st = (c) => c.s.split('|').slice(0, 2).join(), tri = simples.filter((k) => k.n >= 300).sort((a, b) => Math.abs(b.z) - Math.abs(a.z)).slice(0, 14), paires = []; for (let i = 0; i < tri.length; i++) for (let j = i + 1; j < tri.length; j++) if (st(tri[i].si[0]) !== st(tri[j].si[0])) { const si = [...tri[i].si, ...tri[j].si]; paires.push({ si, ...mes(si, dA) }); }
    essais += simples.length + paires.length; const pris = new Set(), fin = [];
    for (const k of [...simples, ...paires].filter((k) => k.n >= 300 && k.z >= 3.5 && k.obtenu - k.habituel >= 0.03).sort((a, b) => b.obtenu - b.habituel - (a.obtenu - a.habituel))) { const id = k.si.map(st).sort().join(); if (pris.has(id) || fin.length >= 6) continue; pris.add(id); fin.push(k); }
    console.log(`${R.t} (en temps normal ${((100 * dN.y.reduce((a, v) => a + v, 0)) / N.length).toFixed(1)} %)`);
    for (const k of fin) { const c = mes(k.si, dN), d = mes(k.si, dN, 'p2'), ok = c.n >= 100 && c.z >= 2.5; console.log(`  ${ok ? 'CONFIRMÉ' : 'écarté  '} ${nommer(k.si)} : ${(100 * c.obtenu).toFixed(0)} % contre ${(100 * c.habituel).toFixed(0)} (z ${c.z.toFixed(1)}, ${c.n} cas jamais vus) | au-delà des totaux : ${(100 * d.habituel).toFixed(0)} prévu, z ${d.z.toFixed(1)}`); if (ok) gardees.push({ base: nom, r, si: k.si, obtenu: +c.obtenu.toFixed(3), habituel: +c.habituel.toFixed(3), n: c.n, z: +c.z.toFixed(1), au_dela: +d.z.toFixed(1) }); }
  }
  console.log(`${essais} situations essayées, ${gardees.length} confirmées`); return { gardees, essais };
}
function rechercher() {
  const D = new Map(lireMatchs().map((m) => [m.id, m.date])), seul = process.argv.find((a) => a.startsWith('--base='))?.slice(7);
  const grands = () => [...lireFils().values()].filter((f) => f.fil.length > 40 && D.has(f.id)).sort((a, b) => D.get(a.id).localeCompare(D.get(b.id))).map((f) => ({ ph: photosFil(f) }));
  const r = [['tous championnats', lireArchives], ['grands matchs', grands]].filter(([n]) => !seul || n.startsWith(seul)).map(([n, f]) => [n, f()]).filter(([, m]) => m.length >= 500).map(([n, m]) => chercher(n, m));
  if (!process.argv.includes('--essai')) { fs.writeFileSync(FICHIER + '.tmp', JSON.stringify({ le: new Date().toISOString(), essais: r.reduce((a, x) => a + x.essais, 0), gardees: r.flatMap((x) => x.gardees) }, null, 1)); fs.renameSync(FICHIER + '.tmp', FICHIER); }
}
function test() {
  const p = (m, t, c = 0) => ({ m, mt: 1, s: { tirs: [t, 1], corners: [c, 0], buts: [0, 0] } }), ph = [p(20, 1), p(25, 2), p(27, 4), p(30, 6, 2)], S = recents(ph, ph[3], 0);
  assert.deepEqual([S['nous|tirs|3'], S['nous|tirs|5'], S['nous|tirs|10'], S['eux|tirs|10'], S['nous|corners|10']], [2, 4, 5, 0, 2]);
  assert.deepEqual(recents([p(10, 1)], p(30, 5), 0), {}); // pas de relevé au bon moment : on ne devine pas
  const g = { r: 'corner', si: [{ s: 'nous|tirs|5', op: '>=', v: 4 }], obtenu: 0.6, habituel: 0.4, n: 200, au_dela: 3 }, d = detecterSituations(ph, ph[3], [g]);
  { const a = (mt, d) => ph.map((x) => ({ ...x, mt, m: x.m + d - ph[3].m })), v = (l) => detecterSituations(l, l[3], [g]).length; assert.deepEqual([v(a(1, 38)), v(a(1, 43)), v(a(2, 48)), v(a(2, 60))], [1, 0, 0, 1]); } // près de la pause, « dans les 10 min » ne veut plus dire la même chose
  assert.deepEqual(d.map((x) => x.eq), [0]); assert.match(direSituation(d[0], ['A', 'B']), /au moins 4 tirs en 5 min \(A\).*corner.*60 %.*40 %/);
  { const ph = photosFil({ fil: [[1, 10, 'corner-awarded', 0, 0, 0], [1, 10.4, 'goal', 0, 0.08, 0.5, 'ckh'], [1, 12, 'foul', 1, 0.8, 0.1, 'a']] }), S = recents(ph, ph[12], 0); assert.deepEqual(['nous|tirs sur centre|3', 'nous|têtes|3', 'nous|tirs de près|3', 'nous|buts|3', 'eux|fautes près de son but|3', 'nous|tirs en contre-attaque|3'].map((k) => S[k]), [1, 1, 1, 1, 1, 0]); }
  assert.deepEqual(photoArchive(600, 1, '1-0', { 59: [2, 1], 60: [3, 1], 70: [4, 0] }).s.tirs, [5, 2]);
  console.log('situations : tests bons');
}
if (path.basename(process.argv[1] ?? '') === 'situations.mjs') { if (process.argv[2] === '--test') test(); else rechercher(); }
