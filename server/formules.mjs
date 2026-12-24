// FORMULES (PC), grands matchs : ce qui se passe juste AVANT un but, un corner, un carton, une faute ou un tir cadré, et combien il en reste à venir.
// Toutes les actions du match (origine des tirs, corners, fautes, hors-jeu, cartons...) sur 5, 10, 15 minutes et depuis le début, plus toutes les habitudes
// des deux équipes et de leurs joueurs, sont pesées ENSEMBLE, marché par marché. Les paris de buts ont chacun leur formule (QUESTIONS) : encore un but
// avant la pause, encore 1 ou 2 buts dans le match, égalisation, prochain but, cette équipe marque encore, victoire.
// Appris sur les anciens matchs, réglé sur les suivants, jugé sur les plus récents, jamais regardés. Une formule qui ne fait pas mieux n'est pas utilisée.
//   node formules.mjs            une recherche (écrit <adlane-server>/joueurs/formules.json)
//   node formules.mjs --essai    même chose, sans rien écrire
//   node formules.mjs --test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FIL, lireFils } from './fil.mjs';

export const FICHIER = path.join(path.dirname(FIL), 'formules.json');
const BUT = /^(goal|penalty---scored)/, CADRE = /^(shot-on|goal|penalty---(scored|saved))/;
/** Ce qu'on compte, pour chaque équipe. */
export const CIBLES = { buts: BUT, corners: /^corner/, cartons: /^(yellow|red)-card/, fautes: /^foul/, cadres: CADRE };
const NOMS = { buts: 'buts', corners: 'corners', cartons: 'cartons', fautes: 'fautes', cadres: 'tirs cadrés' };
const tir = (a) => /^(shot|goal|penalty)/.test(a[2]), venu = (c) => (a) => tir(a) && (a[6] ?? '').includes(c);
/** Marqueurs suivis avant chaque événement. */
const MARQUEURS = {
  tirs: tir, 'tirs cadrés': (a) => CADRE.test(a[2]), 'tirs bloqués': (a) => a[2] === 'shot-blocked', 'tirs de près': (a) => tir(a) && a[4] != null && a[4] <= 0.12, 'tirs de loin': (a) => tir(a) && a[4] > 0.17,
  'tirs sur centre': venu('c'), 'tirs après corner': venu('k'), 'tirs sur coup de pied arrêté': venu('s'), 'tirs en contre-attaque': venu('b'), 'tirs sur passe en profondeur': venu('p'), 'têtes': venu('h'),
  corners: (a) => /^corner/.test(a[2]), fautes: (a) => a[2] === 'foul', 'fautes près de son but': (a) => a[2] === 'foul' && a[6] === 'a', 'hors-jeu': (a) => /^offside/.test(a[2]), jaunes: (a) => a[2] === 'yellow-card', rouges: (a) => a[2] === 'red-card', changements: (a) => /^subst/.test(a[2]), mains: (a) => a[2] === 'handball', buts: (a) => BUT.test(a[2]),
};
const FENETRES = [5, 10, 15];
/** Petit groupe pour les buts, trop rares pour peser 350 signaux à la fois : la pression du moment, rien d'autre. */
const PRESSION = /^(nous|eux)\|(qualité des occasions\|(5|15)|meilleure occasion\|15|tirs cadrés\|10|tirs de près\|10|corners\|10|buts\|10|changements\|10|minutes sans attaque\|depuis|accélération\|5|domination\|10|buts en retard sur les occasions\|match|jaunes\|match)$/;
const passe = (fil, t) => fil.filter((a) => a[3] != null && a[0] <= (t > 45 ? 2 : 1) && a[1] <= t);
/** Signaux de séquence à la minute t, vus par l'équipe e : `nous` et `eux`. `tirs` : chaque tir avec son xG (qualité de l'occasion). */
export function sequences(fil, t, e, tirs = []) {
  const S = {}, l = passe(fil, t), z = 90 / (t + 30), actif = l.filter((a) => tir(a) || /^corner/.test(a[2]));
  for (const [c, q] of [[e, 'nous'], [1 - e, 'eux']]) {
    const d = l.filter((a) => a[3] === c);
    for (const [k, f] of Object.entries(MARQUEURS)) { const h = d.filter(f); S[`${q}|${k}|match`] = h.length * z; for (const W of FENETRES) S[`${q}|${k}|${W}`] = h.filter((a) => a[1] > t - W).length; }
    if (tirs.length) { const x = tirs.filter((v) => v.e === c && v.t <= t), xg = (l) => l.reduce((a, v) => a + (v.xg || 0), 0); S[`${q}|qualité des occasions|match`] = xg(x) * z; for (const W of FENETRES) S[`${q}|qualité des occasions|${W}`] = xg(x.filter((v) => v.t > t - W)); S[`${q}|meilleure occasion|15`] = Math.max(0, ...x.filter((v) => v.t > t - 15).map((v) => v.xg || 0)); S[`${q}|grosses occasions|match`] = x.filter((v) => v.xg >= 0.25).length * z; S[`${q}|buts en retard sur les occasions|match`] = xg(x) - l.filter((a) => a[3] === c && BUT.test(a[2])).length; }
    const der = actif.findLast((a) => a[3] === c); S[`${q}|minutes sans attaque|depuis`] = Math.min(20, der ? t - der[1] : 20);
    S[`${q}|accélération|5`] = actif.filter((a) => a[3] === c && a[1] > t - 5).length - actif.filter((a) => a[3] === c && a[1] > t - 15 && a[1] <= t - 5).length / 2;
  }
  let suite = 0; for (let i = actif.length - 1; i >= 0 && actif[i][3] === actif.at(-1)[3]; i--) suite++; S['nous|attaques de suite sans réponse|suite'] = Math.min(8, suite) * (actif.at(-1)?.[3] === e ? 1 : -1);
  const n = actif.filter((a) => a[1] > t - 10), k = n.filter((a) => a[3] === e).length; S['nous|domination|10'] = (k + 1) / (n.length + 2) - 0.5;
  return S;
}
const compte = (fil, re, e, a, b) => fil.filter((x) => x[3] === e && x[0] <= 2 && x[1] > a && x[1] <= b && re.test(x[2])).length;
/** Ce que le calcul simple sait déjà : minute, score, terrain, habitudes de l'équipe et de l'adversaire pour ce marché, total du match. */
export function base(fil, t, e, c, H, tirs = []) {
  const l = passe(fil, t), n = (x, re) => l.filter((a) => a[3] === x && re.test(a[2])).length, s = n(e, BUT) - n(1 - e, BUT), r = (x) => n(x, CIBLES[c]) / (t + 30), g = (x) => l.filter((a) => a[3] === x && tir(a)).length / (t + 30), xg = (x) => (45 * tirs.filter((v) => v.e === x && v.t <= t).reduce((a, v) => a + (v.xg || 0), 0)) / (t + 30); // buts : la qualité des occasions et les rouges font déjà partie du calcul simple
  return [1, t / 90, (t / 90) ** 2, 1 - e, Math.max(-2, Math.min(2, s)), Math.abs(s) > 1 ? 1 : 0, s === 0 ? 1 : 0, Math.log(H[0]), Math.log(H[1]), r(e) * 45, r(1 - e) * 45, g(e) * 10, g(1 - e) * 10, ...(c === 'buts' ? [xg(e), xg(1 - e), n(e, /^red-card/), n(1 - e, /^red-card/)] : [])];
}

function resoudre(H, g, l2) {
  const d = g.length, L = H.map((r, i) => { const x = Float64Array.from(r); x[i] += l2; return x; });
  for (let i = 0; i < d; i++) for (let j = 0; j <= i; j++) { let s = L[i][j]; for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k]; L[i][j] = i === j ? Math.sqrt(s) : s / L[j][j]; }
  const y = new Float64Array(d); for (let i = 0; i < d; i++) { let s = g[i]; for (let k = 0; k < i; k++) s -= L[i][k] * y[k]; y[i] = s / L[i][i]; }
  for (let i = d - 1; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < d; k++) s -= L[k][i] * y[k]; y[i] = s / L[i][i]; } return y;
}
const produit = (x, w) => { let s = 0; for (let i = 0; i < w.length; i++) s += x[i] * w[i]; return s; };
/** Un pas de Newton : `X` lignes, `lam` attendu actuel, `y` observé, `P` poids (Poisson : l'attendu ; question oui/non : p(1 - p)). */
function normal(X, lam, y, brut = false, P = lam) {
  const d = X[0].length, H = Array.from({ length: d }, () => new Float64Array(d)), g = new Float64Array(d);
  for (let n = 0; n < X.length; n++) { const z = X[n], a = P[n], r = y[n] - lam[n]; for (let i = 0; i < d; i++) { const v = z[i]; if (!v) continue; g[i] += v * r; const h = H[i], q = a * v; for (let j = 0; j <= i; j++) h[j] += q * z[j]; } }
  for (let i = 0; i < d; i++) for (let j = 0; j < i; j++) H[j][i] = H[i][j]; return brut ? { H, g } : (l2) => resoudre(H, g, l2);
}
export function poisson(X, dur, y, tours = 8) { let w = new Float64Array(X[0].length); w[0] = Math.log(y.reduce((a, v) => a + v, 0) / dur.reduce((a, v) => a + v, 0)); for (let k = 0; k < tours; k++) { const p = normal(X, X.map((x, i) => dur[i] * Math.exp(produit(x, w))), y)(1); w = w.map((v, i) => v + p[i]); } return [...w]; }
const BORNE = 0.6;
const bornee = (c) => Math.max(-BORNE, Math.min(BORNE, c));
const somme = (S, T) => { let c = 0; for (const k in T.w) { const v = S[k]; if (Number.isFinite(v)) c += T.w[k][2] * Math.max(-4, Math.min(4, (v - T.w[k][0]) / T.w[k][1])); } return c; };
/** Correction d'une formule (log). Un signal absent compte comme habituel. */
export const corriger = (S, T) => bornee(T.w0 + somme(S, T));
const lgt = (p) => Math.log(p / (1 - p)), sig = (v) => 1 / (1 + Math.exp(-v)), net = (p) => Math.max(0.002, Math.min(0.998, p));
const pois = (l) => { const r = [Math.exp(-l)]; for (let k = 1; k < 12; k++) r.push((r[k - 1] * l) / k); return r; };
/** Écart de buts à venir entre deux équipes : P(écart = d). */
const ecarts = (a, b) => { const A = pois(a), B = pois(b), D = new Map(); A.forEach((x, i) => B.forEach((y, j) => D.set(i - j, (D.get(i - j) ?? 0) + x * y))); return D; };
/** L'équipe menée d'un but revient-elle au score avant la fin, même un instant ? (marche au hasard, principe de réflexion) */
export const revenir = (a, b) => { let p = 0; for (const [d, x] of ecarts(a, b)) p += d >= 1 ? x : 0; for (const [d, x] of ecarts(a, b)) if (d >= 2) p += x * (b / a) ** (d - 1); return p; };
/** Les paris de buts. `match` : une question par match (sinon une par équipe) ; `si` : quand elle se pose ; `p` : calcul simple d'après les buts attendus
 *  de l'équipe et de l'adversaire (fin du match r, 1re mi-temps m) ; `vrai` : la réponse, d'après les buts d'après [période, équipe]. s = écart au score. */
export const QUESTIONS = {
  mt1: { nom: 'encore au moins 1 but avant la pause', match: true, si: (t) => t <= 40, p: (r, m) => 1 - Math.exp(-m[0] - m[1]), vrai: (B) => B.some((b) => b[0] === 1) },
  mt2: { nom: 'encore au moins 2 buts avant la pause', match: true, si: (t) => t <= 40, p: (r, m) => { const l = m[0] + m[1]; return 1 - Math.exp(-l) * (1 + l); }, vrai: (B) => B.filter((b) => b[0] === 1).length >= 2 },
  plus1: { nom: 'encore au moins 1 but dans le match', match: true, si: () => true, p: (r) => 1 - Math.exp(-r[0] - r[1]), vrai: (B) => B.length >= 1 },
  plus2: { nom: 'encore au moins 2 buts dans le match', match: true, si: () => true, p: (r) => { const l = r[0] + r[1]; return 1 - Math.exp(-l) * (1 + l); }, vrai: (B) => B.length >= 2 },
  egal: { nom: 'revient au score', si: (t, s) => s === -1, p: (r) => revenir(r[0], r[1]), vrai: (B, e) => { let s = -1; return B.some((b) => (s += b[1] === e ? 1 : -1) === 0); } },
  prochain: { nom: 'marque le prochain but', si: () => true, p: (r) => (r[0] / (r[0] + r[1])) * (1 - Math.exp(-r[0] - r[1])), vrai: (B, e) => B[0]?.[1] === e },
  marque: { nom: 'marque encore', si: () => true, p: (r) => 1 - Math.exp(-r[0]), vrai: (B, e) => B.some((b) => b[1] === e) },
  gagne: { nom: 'gagne le match', si: (t, s) => Math.abs(s) <= 2, p: (r, m, s) => [...ecarts(r[0], r[1])].reduce((a, [d, x]) => a + (d + s > 0 ? x : 0), 0), vrai: (B, e, s) => s + B.reduce((a, b) => a + (b[1] === e ? 1 : -1), 0) > 0 },
};
const ecartA = (fil, t, e) => passe(fil, t).reduce((a, v) => a + (BUT.test(v[2]) ? (v[3] === e ? 1 : -1) : 0), 0);
export const HORIZONS = { reste: 'd’ici la fin du match', dix: 'dans les 10 minutes' };
const duree = (h, t) => (h === 'dix' ? 10 : h === 'mi' ? 47 - t : 95 - t);
const MOMENTS = [15, 22, 29, 36, 50, 57, 64, 71, 78];
/** Taux habituels par match d'une équipe (pour, contre), ramenés vers la moyenne ; ce que concède l'adversaire. */
export class Taux {
  constructor() { this.E = new Map(); this.m = Object.fromEntries(Object.keys(CIBLES).map((c) => [c, [0, 0]])); }
  de(ids, e, c) { const moy = (this.m[c][0] + 1) / (this.m[c][1] + 1), f = (id, i) => { const v = this.E.get(id)?.[c]; return ((v?.[i] ?? 0) + 6 * moy) / ((v?.[2] ?? 0) + 6); }; return [f(ids[e], 0), f(ids[1 - e], 1)].map((x) => Math.max(0.05, x)); }
  apprendre(ids, fil) { for (const c in CIBLES) { const n = [0, 1].map((e) => compte(fil, CIBLES[c], e, -1, 200)); this.m[c][0] += n[0] + n[1]; this.m[c][1] += 2; ids.forEach((id, e) => { const E = this.E.get(id) ?? {}; this.E.set(id, E); const v = (E[c] ??= [0, 0, 0]); for (let i = 0; i < 3; i++) v[i] *= 0.95; v[0] += n[e]; v[1] += n[1 - e]; v[2] += 1; }); } }
}

async function rechercher() {
  const { lireMatchs } = await import('./joueurs.mjs'), { Habitudes } = await import('./tout.mjs'), F = lireFils(), t0 = Date.now();
  const ms = lireMatchs().filter((m) => F.get(m.id)?.fil.length > 60).sort((a, b) => a.date.localeCompare(b.date)), H = new Habitudes(), Tx = new Taux(), L = []; let i = 0;
  for (const m of ms) {
    while (ms[i].date.slice(0, 10) < m.date.slice(0, 10)) { H.apprendre(ms[i]); Tx.apprendre([ms[i].idDom, ms[i].idExt], F.get(ms[i].id).fil); i++; }
    if (i < 250) continue; const fil = F.get(m.id).fil, ids = [m.idDom, m.idExt], la = [0, 1].map((e) => new Set(m.joueurs.filter((j) => j.e === e && j.tit).map((j) => j.id)));
    const hab = [0, 1].map((e) => H.signaux(m, la, e)), tx = Object.fromEntries(Object.keys(CIBLES).map((c) => [c, [0, 1].map((e) => Tx.de(ids, e, c))])), buts = fil.filter((a) => a[3] != null && a[0] <= 2 && BUT.test(a[2]));
    for (const t of MOMENTS) for (const e of [0, 1]) { const y = {}, B = {}; for (const c in CIBLES) { B[c] = base(fil, t, e, c, tx[c][e], m.tirs); y[c] = { reste: compte(fil, CIBLES[c], e, t, 200), dix: compte(fil, CIBLES[c], e, t + 1, t + 11) }; } y.buts.mi = buts.filter((a) => a[3] === e && a[0] === 1 && a[1] > t).length; L.push({ id: m.id, date: m.date, t, e, y, B, s: ecartA(fil, t, e), apres: buts.filter((a) => a[1] > t || a[0] > (t > 45 ? 2 : 1)).map((a) => [a[0], a[3]]), S: { ...sequences(fil, t, e, m.tirs), ...hab[e] } }); }
  }
  // Contrôle en avançant dans le temps : appris sur le passé, réglé sur la fin de ce passé, jugé sur la période suivante ; 4 périodes, mises bout à bout.
  const jours = L.map((x) => x.date), q = (f) => jours[Math.floor(L.length * f)], seules = process.argv.find((a) => a.startsWith('--cible='))?.slice(8).split(','), PLIS = [0.4, 0.55, 0.7, 0.85].map((f, k, l) => ({ reg: q(f * 0.8), de: q(f), a: k < 3 ? q(l[k + 1]) : '9' }));
  const noms = [...new Set(L.flatMap((x) => Object.keys(x.S)))].sort((a, b) => b.includes('|') - a.includes('|')), an0 = L.filter((x) => x.date < PLIS[0].reg);
  const stat = noms.map((k) => { let n = 0, s = 0, c = 0; for (const x of an0) { const v = x.S[k]; if (Number.isFinite(v)) { n++; s += v; c += v * v; } } const mo = s / n; return [k, mo, Math.sqrt(Math.max(0, c / n - mo * mo)), n]; }).filter((v) => v[3] > an0.length * 0.2 && v[2] > 1e-6), ns = stat.filter(([k]) => k.includes('|')).length, d = stat.length + 1;
  for (const x of L) { const z = new Float32Array(d); z[0] = 1; stat.forEach(([k, m, s], j) => { const v = x.S[k]; z[j + 1] = Number.isFinite(v) ? Math.max(-4, Math.min(4, (v - m) / s)) : 0; }); x.V = z; x.S = null; }
  const suite = (a, b) => Array.from({ length: b - a }, (_, k) => a + k), G = { séquences: [0, ...suite(1, ns + 1)], habitudes: [0, ...suite(ns + 1, d)], tout: suite(0, d), pression: [0, ...stat.flatMap(([k], j) => (PRESSION.test(k) ? [j + 1] : []))] }, L2 = [300, 1000, 3000, 10000, 30000, 100000, 1000000], R = {};
  console.log(`${ms.length} matchs, ${L.length} moments, ${ns} signaux de séquence, ${d - 1 - ns} d'habitude ; contrôle sur ${new Set(L.filter((x) => x.date >= PLIS[0].de).map((x) => x.id)).size} matchs`);
  /** Étudie une formule. `l` : { x (id, date, V), a : attendu ou probabilité du calcul simple, y }. `oui` : question oui/non (logistique), sinon quantité (Poisson). */
  const etudier = (nom, l, oui) => {
    // Le calcul simple est appris une fois, sur la partie la plus ancienne ; les sommes par tranche de temps évitent de tout refaire à chaque période.
    const applique = oui ? (a, k) => sig(lgt(a) + k) : (a, k) => a * Math.exp(k), note1 = oui ? (y, p) => (y ? Math.log(p) : Math.log(1 - p)) : (y, p) => y * Math.log(p) - p, poids = (a) => (oui ? a * (1 - a) : a);
    const bornes = [...new Set(PLIS.flatMap((p) => [p.reg, p.de])), '9'].sort(), cumul = new Map(); let H = null, gr, sy = 0, sl = 0, sp = 0, av = '';
    for (const f of bornes) { const k = l.filter((v) => v.x.date >= av && v.x.date < f); av = f; if (k.length) { const n = normal(k.map((v) => v.x.V), k.map((v) => v.a), k.map((v) => v.y), true, k.map((v) => poids(v.a))); H = n.H.map((r, a) => (H ? r.map((v, b) => v + H[a][b]) : r)); gr = n.g.map((v, b) => v + (gr?.[b] ?? 0)); for (const v of k) { sy += v.y; sl += v.a; sp += poids(v.a); } } cumul.set(f, { H, g: gr, niveau: oui ? (sy - sl) / sp : Math.log(sy / sl) }); }
    const formule = (f, g, l2) => { const n = cumul.get(f), I = G[g], r = resoudre(I.map((a) => Float64Array.from(I, (b) => n.H[a][b])), Float64Array.from(I, (a) => n.g[a]), l2), W = new Float64Array(d); I.forEach((a, k) => { W[a] = r[k]; }); return W; };
    // Comparé au calcul simple remis au bon niveau sur le même passé : seule la formule elle-même peut gagner.
    const gains = (k, f, W, M = new Map()) => { const s = cumul.get(f).niveau; for (const { x, a, y } of k) M.set(x.id, (M.get(x.id) ?? 0) + note1(y, applique(a, bornee(produit(x.V, W)))) - note1(y, applique(a, s))); return M; }, note = (M) => { const v = [...M.values()], mo = v.reduce((a, b) => a + b, 0) / v.length; return { gain: mo, z: mo / (Math.sqrt(v.reduce((a, b) => a + (b - mo) ** 2, 0)) / v.length || 1) }; };
    const regler = (f, k) => { let r = null; for (const g in G) for (const q of L2) { const n = note(gains(k, f, formule(f, g, q))).gain; if (!r || n > r.n) r = { g, k: q, n }; } return r; };
    const M = new Map(), cas = []; for (const p of PLIS) { const r = regler(p.reg, l.filter((v) => v.x.date >= p.reg && v.x.date < p.de)), W = formule(p.de, r.g, r.k), n = l.filter((v) => v.x.date >= p.de && v.x.date < p.a), s = cumul.get(p.de).niveau; gains(n, p.de, W, M); for (const v of n) cas.push([produit(v.x.V, W) - s, applique(v.a, s), v.y]); }
    const v = note(M), ok = v.z >= 2.5; // 17 formules essayées : on exige plus que d'habitude
    const der = regler(q(0.85), l.filter((v) => v.x.date >= q(0.85))), W = formule('9', der.g, der.k), T = { w0: W[0], w: Object.fromEntries(stat.map(([k, mo, s], j) => [k, [+mo.toFixed(4), +s.toFixed(4), +W[j + 1].toFixed(5)]]).filter(([, x]) => x[2])) };
    cas.sort((a, b) => b[0] - a[0]); const n = Math.floor(cas.length * 0.03), dit = (k) => { const s = (i) => k.reduce((a, x) => a + x[i], 0) / k.length; return [+s(2).toFixed(2), +s(1).toFixed(2)]; }, haut = dit(cas.slice(0, n)), bas = dit(cas.slice(-n)), seuil = +cas[n][0].toFixed(3), seuilBas = +cas.at(-n)[0].toFixed(3);
    console.log(`${ok ? 'ADOPTÉE' : 'écartée'} ${nom} : ${der.g} (${der.k}) | ${l.length} cas, jamais vus z ${v.z.toFixed(1)}, gain ${(1000 * v.gain).toFixed(1)} | 3 % des cas les plus forts : ${haut.join(' au lieu de ')} ; les plus faibles : ${bas.join(' au lieu de ')}`);
    const top = Object.entries(T.w).sort((a, b) => Math.abs(b[1][2]) - Math.abs(a[1][2])); console.log('   ' + top.slice(0, 8).map(([k, x]) => `${k} ${x[2] > 0 ? '+' : ''}${(100 * x[2]).toFixed(1)} %`).join(', '));
    return { ok, groupe: der.g, z: +v.z.toFixed(1), haut, bas, seuil, seuilBas, niveau: +cumul.get('9').niveau.toFixed(4), T };
  };
  const an = L.filter((x) => x.date < PLIS[0].reg), simple = (c, h) => { const w = poisson(an.filter((x) => h !== 'mi' || x.t <= 40).map((x) => x.B[c]), an.filter((x) => h !== 'mi' || x.t <= 40).map((x) => duree(h, x.t)), an.filter((x) => h !== 'mi' || x.t <= 40).map((x) => x.y[c][h])); return { w, a: (x) => duree(h, x.t) * Math.exp(produit(x.B[c], w)) }; };
  for (const c in CIBLES) for (const h of Object.keys(HORIZONS)) {
    if ((seules && !seules.includes(c)) || (c === 'buts' && h === 'dix')) continue;
    const { w, a } = simple(c, h); (R[c] ??= {})[h] = { ...etudier(`${NOMS[c]} ${HORIZONS[h]}`, L.map((x) => ({ x, a: a(x), y: x.y[c][h] })), false), base: w };
  }
  const br = simple('buts', 'reste'), bm = simple('buts', 'mi'), Q = {}; // L est rangé par paires : domicile puis extérieur
  for (const x of L) { x.r = br.a(x); x.m = x.t <= 40 ? bm.a(x) : 0; }
  for (const k in QUESTIONS) {
    if (seules && !seules.includes(k)) continue; const u = QUESTIONS[k], l = [];
    for (let i = 0; i < L.length; i += 2) for (const e of u.match ? [0] : [0, 1]) { const x = L[i + e], o = L[i + 1 - e]; if (!u.si(x.t, x.s)) continue; l.push({ x: u.match ? { id: x.id, date: x.date, V: x.V.map((v, j) => (j ? (v + o.V[j]) / Math.SQRT2 : 1)) } : x, a: net(u.p([x.r, o.r], [x.m, o.m], x.s)), y: u.vrai(x.apres, e, x.s) ? 1 : 0 }); }
    Q[k] = etudier(u.nom, l, true);
  }
  console.log(`${Math.round((Date.now() - t0) / 1000)} s`);
  if (!process.argv.includes('--essai') && !seules) { fs.writeFileSync(FICHIER + '.tmp', JSON.stringify({ le: new Date().toISOString(), matchs: ms.length, R, Q, buts: { reste: br.w, mi: bm.w } })); fs.renameSync(FICHIER + '.tmp', FICHIER); }
}
/** Formules confirmées, avec les habitudes à jour de chaque équipe et de chaque joueur. `Habitudes` vient de tout.mjs (il dépend indirectement de ce fichier). */
export function lireFormules(ms, Habitudes) {
  let x; try { x = JSON.parse(fs.readFileSync(FICHIER, 'utf8')); } catch { return null; }
  if (![...Object.values(x.R).flatMap((v) => Object.values(v)), ...Object.values(x.Q ?? {})].some((f) => f.ok)) return null;
  const F = lireFils(), H = new Habitudes(), Tx = new Taux(); for (const m of ms.filter((k) => F.get(k.id)?.fil.length > 60).sort((a, b) => a.date.localeCompare(b.date))) { H.apprendre(m); Tx.apprendre([m.idDom, m.idExt], F.get(m.id).fil); } return { R: x.R, Q: x.Q ?? {}, buts: x.buts, H, Tx };
}
/** Ce que les formules annoncent en ce moment. `m` : fiche complète d'un grand match en cours. */
export function calculer(M, m) {
  const fil = m?.espn?.fil, t = m?.minute; if (!M || !fil?.length || !(t >= 12 && t <= 85) || (t > 43 && t < 50)) return []; const ids = [m.idDom, m.idExt], la = [0, 1].map((e) => new Set(m.joueurs.filter((j) => j.e === e && j.tit).map((j) => j.id))), r = [];
  const Ss = [0, 1].map((e) => ({ ...sequences(fil, t, e, m.tirs), ...M.H.signaux(m, la, e) })), attendu = (e, c, h, w) => duree(h, t) * Math.exp(produit(base(fil, t, e, c, M.Tx.de(ids, e, c), m.tirs), w));
  /** Les séquences récentes qui poussent le plus dans ce sens. */
  const pourquoi = (S, T, k) => Object.keys(T.w).filter((q) => q.includes('|') && Number.isFinite(S[q])).map((q) => [q, T.w[q][2] * Math.max(-4, Math.min(4, (S[q] - T.w[q][0]) / T.w[q][1]))]).filter((v) => v[1] * k > 0 && !/\|match$/.test(v[0])).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 3).map(([q]) => { const [qui, nom, w] = q.split('|'), chiffre = /^\d+$/.test(w) && !/domination|accélération/.test(nom); return `${chiffre ? `${+S[q].toFixed(2)} ` : ''}${nom}${/^\d+$/.test(w) ? ` en ${w} min` : ''}${qui === 'eux' ? " pour l'adversaire" : ''}`; });
  for (const e of [0, 1]) for (const c in M.R) for (const [h, f] of Object.entries(M.R[c])) if (f.ok) { const habituel = attendu(e, c, h, f.base) * Math.exp(f.niveau), k = corriger(Ss[e], f.T) - f.niveau; r.push({ c, h, e, habituel, attendu: habituel * Math.exp(k), signal: k >= f.seuil, z: f.z, haut: f.haut, effet: pourquoi(Ss[e], f.T, k) }); }
  if (M.buts) { const R = [0, 1].map((e) => attendu(e, 'buts', 'reste', M.buts.reste)), Mi = [0, 1].map((e) => (t <= 40 ? attendu(e, 'buts', 'mi', M.buts.mi) : 0));
    for (const [q, f] of Object.entries(M.Q)) { const u = QUESTIONS[q]; if (!f.ok || !u) continue;
      for (const e of u.match ? [0] : [0, 1]) { const s = ecartA(fil, t, e); if (!u.si(t, s)) continue; const a = net(u.p([R[e], R[1 - e]], [Mi[e], Mi[1 - e]], s)), k = u.match ? bornee(f.T.w0 + (somme(Ss[0], f.T) + somme(Ss[1], f.T)) / Math.SQRT2) : corriger(Ss[e], f.T), d = k - f.niveau, bas = d <= f.seuilBas; r.push({ c: q, h: 'question', e: u.match ? null : e, habituel: sig(lgt(a) + f.niveau), attendu: sig(lgt(a) + k), signal: d >= f.seuil || bas, z: f.z, haut: bas ? f.bas : f.haut, effet: pourquoi(Ss[e], f.T, d) }); } } }
  return r;
}
export function direFormules(l, noms) {
  if (!l.length) return ''; const n = (v) => v.toFixed(2).replace('.', ','), pc = (v) => `${Math.round(100 * v)} %`;
  return `FORMULES (toutes les séquences et habitudes pesées ensemble, confirmées sur des matchs jamais vus) :\n${l.map((x) => x.h === 'question' ? `${x.e == null ? 'Match' : noms[x.e]} : ${QUESTIONS[x.c].nom} ${pc(x.attendu)} (calcul simple ${pc(x.habituel)})${x.signal ? ` — SIGNAL FORT${x.effet.length ? ` : ${x.effet.join(', ')}` : ''} ; ces cas-là sont arrivés ${pc(x.haut[0])} du temps au lieu de ${pc(x.haut[1])}` : ''}` : `${noms[x.e]} : ${n(x.attendu)} ${NOMS[x.c]} attendus ${HORIZONS[x.h]} (calcul simple ${n(x.habituel)}${x.h === 'dix' ? ` ; au moins un : ${Math.round(100 * (1 - Math.exp(-x.attendu)))} %` : ''})${x.signal ? ` — SIGNAL FORT${x.effet.length ? ` : ${x.effet.join(', ')}` : ''} ; ces cas-là ont donné ${n(x.haut[0])} en moyenne au lieu de ${n(x.haut[1])}` : ''}`).join('\n')}`;
}
function test() {
  const fil = [[1, 5, 'corner-awarded', 0, 0, 0], [1, 5.2, 'goal---header', 0, 0.08, 0.5, 'ckh'], [1, 18, 'foul', 1, 0.8, 0.2, 'a'], [1, 19, 'shot-blocked', 0, 0.2, 0.5, 'b'], [2, 60, 'goal', 1, 0.1, 0.5, '']], S = sequences(fil, 20, 0);
  assert.deepEqual(['nous|tirs|5', 'nous|tirs|15', 'nous|tirs|match', 'nous|tirs en contre-attaque|5', 'nous|têtes|15', 'eux|fautes près de son but|5', 'eux|buts|match', 'nous|minutes sans attaque|depuis', 'nous|attaques de suite sans réponse|suite'].map((k) => +S[k].toFixed(2)), [1, 2, 3.6, 1, 1, 1, 0, 1, 3]); // rien de ce qui arrive après la 20e
  assert.equal(sequences(fil, 20, 1)['eux|tirs|5'], 1);
  // Un vrai signal est retrouvé, le bruit reste près de zéro.
  let g = 7; const al = () => (g = (g * 16807) % 2147483647) / 2147483647, X = [], y = []; for (let i = 0; i < 9000; i++) { const a = al() * 2 - 1, b = al() * 2 - 1, mu = Math.exp(0.4 * a); let k = 0, p = Math.exp(-mu), s = p; const u = al(); while (u > s && k < 9) { k++; p *= mu / k; s += p; } X.push([1, a, b]); y.push(k); }
  const w = poisson(X, X.map(() => 1), y); assert(Math.abs(w[1] - 0.4) < 0.06 && Math.abs(w[2]) < 0.06, w.join());
  const f = { ok: true, z: 3, haut: [1.2, 0.9], seuil: 0.05, niveau: 0, base: [Math.log(0.1), ...new Array(12).fill(0)], T: { w0: 0, w: { 'nous|tirs|5': [0, 1, 0.2] } } }, M = { R: { buts: { dix: f, reste: { ok: false } } }, H: { signaux: () => ({}) }, Tx: { de: () => [1, 1] } }, l = calculer(M, { minute: 20, espn: { fil }, joueurs: [], idDom: 1, idExt: 2 });
  assert.deepEqual(l.map((x) => [x.e, +x.habituel.toFixed(2), +x.attendu.toFixed(2), x.signal]), [[0, 1, 1.22, true], [1, 1, 1, false]]); assert.match(direFormules(l, ['A', 'B']), /A : 1,22 buts attendus dans les 10 minutes \(calcul simple 1,00 ; au moins un : 71 %\) — SIGNAL FORT : 1 tirs en 5 min/); assert.deepEqual(calculer(M, { minute: 45, espn: { fil } }), []);
  // Égalisation : la formule exacte retrouve une simulation ; chaque question lit bien la suite du match.
  let ok = 0; for (let i = 0; i < 40000; i++) { let s = 0, t = 0, vu = false; for (;;) { t -= Math.log(al()) / 1.8; if (t > 1) break; s += al() < 0.8 / 1.8 ? 1 : -1; if (s === 1) { vu = true; break; } } ok += vu; } assert(Math.abs(revenir(0.8, 1) - ok / 40000) < 0.01);
  const suite = [[1, 1], [2, 0], [2, 0]]; assert.deepEqual(Object.entries(QUESTIONS).map(([, u]) => u.vrai(suite, 0, -1)), [true, false, true, true, true, false, true, false]); assert.equal(QUESTIONS.egal.vrai([[2, 1], [2, 0]], 0, -1), false);
  assert(Math.abs(QUESTIONS.gagne.p([1, 1], 0, 0) - 0.3457) < 0.001);
  const g2 = calculer({ R: {}, Q: { mt1: { ...f, seuilBas: -1, bas: [0.2, 0.4], T: { w0: 0, w: { 'nous|qualité des occasions|5': [0, 1, 0.2] } } } }, buts: { reste: f.base, mi: f.base }, H: M.H, Tx: M.Tx }, { minute: 20, espn: { fil }, tirs: [{ t: 18, e: 0, xg: 0.5 }], joueurs: [], idDom: 1, idExt: 2 });
  assert.deepEqual(g2.map((x) => [x.c, x.e, +x.habituel.toFixed(3), x.attendu > x.habituel, x.signal]), [['mt1', null, 0.995, true, true]]); assert.match(direFormules(g2, ['A', 'B']), /Match : encore au moins 1 but avant la pause .* SIGNAL FORT : 0.5 qualité des occasions en 5 min/);
  console.log('formules : tests bons');
}
if (path.basename(process.argv[1] ?? '') === 'formules.mjs') { if (process.argv[2] === '--test') test(); else rechercher(); }
