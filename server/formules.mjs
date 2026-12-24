// FORMULES (PC), grands matchs : ce qui se passe juste AVANT un but, un corner, un carton, une faute ou un tir cadré, et combien il en reste à venir.
// Toutes les actions du match (origine des tirs, corners, fautes, hors-jeu, cartons...) sur 5, 10, 15 minutes et depuis le début, plus toutes les habitudes
// des deux équipes et de leurs joueurs, sont pesées ENSEMBLE, marché par marché. Total, 1X2, les deux marquent et mi-temps découlent des buts de chaque équipe.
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
const passe = (fil, t) => fil.filter((a) => a[3] != null && a[0] <= (t > 45 ? 2 : 1) && a[1] <= t);
/** Signaux de séquence à la minute t, vus par l'équipe e : `nous` et `eux`. */
export function sequences(fil, t, e) {
  const S = {}, l = passe(fil, t), z = 90 / (t + 30), actif = l.filter((a) => tir(a) || /^corner/.test(a[2]));
  for (const [c, q] of [[e, 'nous'], [1 - e, 'eux']]) {
    const d = l.filter((a) => a[3] === c);
    for (const [k, f] of Object.entries(MARQUEURS)) { const h = d.filter(f); S[`${q}|${k}|match`] = h.length * z; for (const W of FENETRES) S[`${q}|${k}|${W}`] = h.filter((a) => a[1] > t - W).length; }
    const der = actif.findLast((a) => a[3] === c); S[`${q}|minutes sans attaque|depuis`] = Math.min(20, der ? t - der[1] : 20);
    S[`${q}|accélération|5`] = actif.filter((a) => a[3] === c && a[1] > t - 5).length - actif.filter((a) => a[3] === c && a[1] > t - 15 && a[1] <= t - 5).length / 2;
  }
  let suite = 0; for (let i = actif.length - 1; i >= 0 && actif[i][3] === actif.at(-1)[3]; i--) suite++; S['nous|attaques de suite sans réponse|suite'] = Math.min(8, suite) * (actif.at(-1)?.[3] === e ? 1 : -1);
  const n = actif.filter((a) => a[1] > t - 10), k = n.filter((a) => a[3] === e).length; S['nous|domination|10'] = (k + 1) / (n.length + 2) - 0.5;
  return S;
}
const compte = (fil, re, e, a, b) => fil.filter((x) => x[3] === e && x[0] <= 2 && x[1] > a && x[1] <= b && re.test(x[2])).length;
/** Ce que le calcul simple sait déjà : minute, score, terrain, habitudes de l'équipe et de l'adversaire pour ce marché, total du match. */
export function base(fil, t, e, c, H) {
  const l = passe(fil, t), n = (x, re) => l.filter((a) => a[3] === x && re.test(a[2])).length, s = n(e, BUT) - n(1 - e, BUT), r = (x) => n(x, CIBLES[c]) / (t + 30), g = (x) => l.filter((a) => a[3] === x && tir(a)).length / (t + 30);
  return [1, t / 90, (t / 90) ** 2, 1 - e, Math.max(-2, Math.min(2, s)), Math.abs(s) > 1 ? 1 : 0, s === 0 ? 1 : 0, Math.log(H[0]), Math.log(H[1]), r(e) * 45, r(1 - e) * 45, g(e) * 10, g(1 - e) * 10];
}

function resoudre(H, g, l2) {
  const d = g.length, L = H.map((r, i) => { const x = Float64Array.from(r); x[i] += l2; return x; });
  for (let i = 0; i < d; i++) for (let j = 0; j <= i; j++) { let s = L[i][j]; for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k]; L[i][j] = i === j ? Math.sqrt(s) : s / L[j][j]; }
  const y = new Float64Array(d); for (let i = 0; i < d; i++) { let s = g[i]; for (let k = 0; k < i; k++) s -= L[i][k] * y[k]; y[i] = s / L[i][i]; }
  for (let i = d - 1; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < d; k++) s -= L[k][i] * y[k]; y[i] = s / L[i][i]; } return y;
}
const produit = (x, w) => { let s = 0; for (let i = 0; i < w.length; i++) s += x[i] * w[i]; return s; };
/** Un pas de Newton (Poisson) : `X` lignes, `lam` attendu actuel, `y` observé. */
function normal(X, lam, y, brut = false) {
  const d = X[0].length, H = Array.from({ length: d }, () => new Float64Array(d)), g = new Float64Array(d);
  for (let n = 0; n < X.length; n++) { const z = X[n], a = lam[n], r = y[n] - a; for (let i = 0; i < d; i++) { const v = z[i]; if (!v) continue; g[i] += v * r; const h = H[i], q = a * v; for (let j = 0; j <= i; j++) h[j] += q * z[j]; } }
  for (let i = 0; i < d; i++) for (let j = 0; j < i; j++) H[j][i] = H[i][j]; return brut ? { H, g } : (l2) => resoudre(H, g, l2);
}
export function poisson(X, dur, y, tours = 8) { let w = new Float64Array(X[0].length); w[0] = Math.log(y.reduce((a, v) => a + v, 0) / dur.reduce((a, v) => a + v, 0)); for (let k = 0; k < tours; k++) { const p = normal(X, X.map((x, i) => dur[i] * Math.exp(produit(x, w))), y)(1); w = w.map((v, i) => v + p[i]); } return [...w]; }
const BORNE = 0.6;
/** Correction d'une formule (log). Un signal absent compte comme habituel. */
export const corriger = (S, T) => { let c = T.w0; for (const k in T.w) { const v = S[k]; if (Number.isFinite(v)) c += T.w[k][2] * Math.max(-4, Math.min(4, (v - T.w[k][0]) / T.w[k][1])); } return Math.max(-BORNE, Math.min(BORNE, c)); };
export const HORIZONS = { reste: 'd’ici la fin du match', dix: 'dans les 10 minutes' };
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
    const hab = [0, 1].map((e) => H.signaux(m, la, e)), tx = Object.fromEntries(Object.keys(CIBLES).map((c) => [c, [0, 1].map((e) => Tx.de(ids, e, c))]));
    for (const t of MOMENTS) for (const e of [0, 1]) { const y = {}, B = {}; for (const c in CIBLES) { B[c] = base(fil, t, e, c, tx[c][e]); y[c] = { reste: compte(fil, CIBLES[c], e, t, 200), dix: compte(fil, CIBLES[c], e, t + 1, t + 11) }; } L.push({ id: m.id, date: m.date, t, e, y, B, S: { ...sequences(fil, t, e), ...hab[e] } }); }
  }
  // Contrôle en avançant dans le temps : appris sur le passé, réglé sur la fin de ce passé, jugé sur la période suivante ; 4 périodes, mises bout à bout.
  const jours = L.map((x) => x.date), q = (f) => jours[Math.floor(L.length * f)], seules = process.argv.find((a) => a.startsWith('--cible='))?.slice(8).split(','), PLIS = [0.4, 0.55, 0.7, 0.85].map((f, k, l) => ({ reg: q(f * 0.8), de: q(f), a: k < 3 ? q(l[k + 1]) : '9' }));
  const noms = [...new Set(L.flatMap((x) => Object.keys(x.S)))].sort((a, b) => b.includes('|') - a.includes('|')), an0 = L.filter((x) => x.date < PLIS[0].reg);
  const stat = noms.map((k) => { let n = 0, s = 0, c = 0; for (const x of an0) { const v = x.S[k]; if (Number.isFinite(v)) { n++; s += v; c += v * v; } } const mo = s / n; return [k, mo, Math.sqrt(Math.max(0, c / n - mo * mo)), n]; }).filter((v) => v[3] > an0.length * 0.2 && v[2] > 1e-6), ns = stat.filter(([k]) => k.includes('|')).length, d = stat.length + 1;
  for (const x of L) { const z = new Float32Array(d); z[0] = 1; stat.forEach(([k, m, s], j) => { const v = x.S[k]; z[j + 1] = Number.isFinite(v) ? Math.max(-4, Math.min(4, (v - m) / s)) : 0; }); x.V = z; x.S = null; }
  const suite = (a, b) => Array.from({ length: b - a }, (_, k) => a + k), G = { séquences: [0, ...suite(1, ns + 1)], habitudes: [0, ...suite(ns + 1, d)], tout: suite(0, d) }, L2 = [300, 1000, 3000, 10000, 30000, 100000], R = {};
  console.log(`${ms.length} matchs, ${L.length} moments, ${ns} signaux de séquence, ${d - 1 - ns} d'habitude ; contrôle sur ${new Set(L.filter((x) => x.date >= PLIS[0].de).map((x) => x.id)).size} matchs`);
  for (const c in CIBLES) for (const h of Object.keys(HORIZONS)) {
    if (seules && !seules.includes(c)) continue;
    // Le calcul simple est appris une fois, sur la partie la plus ancienne ; les sommes par tranche de temps évitent de tout refaire à chaque période.
    const duree = (x) => (h === 'dix' ? 10 : 95 - x.t), bornee = (v) => Math.max(-BORNE, Math.min(BORNE, v)), an = L.filter((x) => x.date < PLIS[0].reg), w = poisson(an.map((x) => x.B[c]), an.map(duree), an.map((x) => x.y[c][h])), lam = new Map(L.map((x) => [x, duree(x) * Math.exp(produit(x.B[c], w))]));
    const bornes = [...new Set(PLIS.flatMap((p) => [p.reg, p.de])), '9'].sort(), cumul = new Map(); let H = null, gr, sy = 0, sl = 0, av = '';
    for (const f of bornes) { const l = L.filter((x) => x.date >= av && x.date < f); av = f; if (l.length) { const n = normal(l.map((x) => x.V), l.map((x) => lam.get(x)), l.map((x) => x.y[c][h]), true); H = n.H.map((r, a) => (H ? r.map((v, k) => v + H[a][k]) : r)); gr = n.g.map((v, k) => v + (gr?.[k] ?? 0)); for (const x of l) { sy += x.y[c][h]; sl += lam.get(x); } } cumul.set(f, { H, g: gr, niveau: Math.log(sy / sl) }); }
    const formule = (f, g, l2) => { const n = cumul.get(f), I = G[g], r = resoudre(I.map((a) => Float64Array.from(I, (b) => n.H[a][b])), Float64Array.from(I, (a) => n.g[a]), l2), W = new Float64Array(d); I.forEach((a, k) => { W[a] = r[k]; }); return W; };
    // Comparé au calcul simple remis au bon niveau sur le même passé : seule la formule elle-même peut gagner.
    const gains = (l, f, W, M = new Map()) => { const s = cumul.get(f).niveau; for (const x of l) { const k = bornee(produit(x.V, W)), a = lam.get(x); M.set(x.id, (M.get(x.id) ?? 0) + x.y[c][h] * (k - s) - a * (Math.exp(k) - Math.exp(s))); } return M; }, note = (M) => { const v = [...M.values()], mo = v.reduce((a, b) => a + b, 0) / v.length; return { gain: mo, z: mo / (Math.sqrt(v.reduce((a, b) => a + (b - mo) ** 2, 0)) / v.length || 1) }; };
    const regler = (f, l) => { let r = null; for (const g in G) for (const k of L2) { const n = note(gains(l, f, formule(f, g, k))).gain; if (!r || n > r.n) r = { g, k, n }; } return r; };
    const M = new Map(), cas = []; for (const p of PLIS) { const r = regler(p.reg, L.filter((x) => x.date >= p.reg && x.date < p.de)), W = formule(p.de, r.g, r.k), n = L.filter((x) => x.date >= p.de && x.date < p.a), s = cumul.get(p.de).niveau; gains(n, p.de, W, M); for (const x of n) cas.push([produit(x.V, W) - s, lam.get(x) * Math.exp(s), x.y[c][h]]); }
    const v = note(M), ok = v.z >= 2.5; // 10 formules essayées : on exige plus que d'habitude
    const der = regler(q(0.85), L.filter((x) => x.date >= q(0.85))), W = formule('9', der.g, der.k), T = { w0: W[0], w: Object.fromEntries(stat.map(([k, mo, s], j) => [k, [+mo.toFixed(4), +s.toFixed(4), +W[j + 1].toFixed(5)]]).filter(([, x]) => x[2])) };
    cas.sort((a, b) => b[0] - a[0]); const n = Math.floor(cas.length * 0.03), dit = (l) => { const s = (i) => l.reduce((a, x) => a + x[i], 0) / l.length; return [+s(2).toFixed(2), +s(1).toFixed(2)]; }, haut = dit(cas.slice(0, n)), bas = dit(cas.slice(-n)), seuil = +cas[n][0].toFixed(3);
    console.log(`${ok ? 'ADOPTÉE' : 'écartée'} ${NOMS[c]} ${HORIZONS[h]} : ${der.g} (${der.k}) | jamais vus z ${v.z.toFixed(1)}, gain ${(1000 * v.gain).toFixed(1)} | 3 % des cas les plus forts : ${haut.join(' au lieu de ')} ; les plus faibles : ${bas.join(' au lieu de ')}`);
    const top = Object.entries(T.w).sort((a, b) => Math.abs(b[1][2]) - Math.abs(a[1][2])); console.log('   ' + top.slice(0, 8).map(([k, x]) => `${k} ${x[2] > 0 ? '+' : ''}${(100 * x[2]).toFixed(1)} %`).join(', '));
    (R[c] ??= {})[h] = { ok, groupe: der.g, z: +v.z.toFixed(1), haut, bas, seuil, niveau: +cumul.get('9').niveau.toFixed(4), base: w, T };
  }
  console.log(`${Math.round((Date.now() - t0) / 1000)} s`);
  if (!process.argv.includes('--essai') && !seules) { fs.writeFileSync(FICHIER + '.tmp', JSON.stringify({ le: new Date().toISOString(), matchs: ms.length, R })); fs.renameSync(FICHIER + '.tmp', FICHIER); }
}
/** Formules confirmées, avec les habitudes à jour de chaque équipe et de chaque joueur. `Habitudes` vient de tout.mjs (il dépend indirectement de ce fichier). */
export function lireFormules(ms, Habitudes) {
  let x; try { x = JSON.parse(fs.readFileSync(FICHIER, 'utf8')); } catch { return null; }
  if (!Object.values(x.R).some((v) => Object.values(v).some((f) => f.ok))) return null;
  const F = lireFils(), H = new Habitudes(), Tx = new Taux(); for (const m of ms.filter((k) => F.get(k.id)?.fil.length > 60).sort((a, b) => a.date.localeCompare(b.date))) { H.apprendre(m); Tx.apprendre([m.idDom, m.idExt], F.get(m.id).fil); } return { R: x.R, H, Tx };
}
/** Ce que les formules annoncent en ce moment. `m` : fiche complète d'un grand match en cours. */
export function calculer(M, m) {
  const fil = m?.espn?.fil, t = m?.minute; if (!M || !fil?.length || !(t >= 12 && t <= 85) || (t > 43 && t < 50)) return []; const ids = [m.idDom, m.idExt], la = [0, 1].map((e) => new Set(m.joueurs.filter((j) => j.e === e && j.tit).map((j) => j.id))), r = [];
  for (const e of [0, 1]) { const S = { ...sequences(fil, t, e), ...M.H.signaux(m, la, e) };
    for (const c in M.R) for (const [h, f] of Object.entries(M.R[c])) if (f.ok) {
      const habituel = (h === 'dix' ? 10 : 95 - t) * Math.exp(produit(base(fil, t, e, c, M.Tx.de(ids, e, c)), f.base) + f.niveau), k = corriger(S, f.T) - f.niveau;
      const effet = Object.keys(f.T.w).filter((q) => q.includes('|') && Number.isFinite(S[q])).map((q) => [q, f.T.w[q][2] * Math.max(-4, Math.min(4, (S[q] - f.T.w[q][0]) / f.T.w[q][1]))]).filter((v) => v[1] * k > 0 && !/\|match$/.test(v[0])).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 3).map(([q]) => { const [qui, nom, w] = q.split('|'); return `${/^\d+$/.test(w) && nom !== 'domination' && nom !== 'accélération' ? `${S[q]} ` : ''}${nom}${/^\d+$/.test(w) ? ` en ${w} min` : ''}${qui === 'eux' ? " pour l'adversaire" : ''}`; });
      r.push({ c, h, e, habituel, attendu: habituel * Math.exp(k), signal: k >= f.seuil, z: f.z, haut: f.haut, effet });
    } }
  return r;
}
export function direFormules(l, noms) {
  if (!l.length) return ''; const n = (v) => v.toFixed(2).replace('.', ',');
  return `FORMULES (toutes les séquences et habitudes pesées ensemble, confirmées sur des matchs jamais vus) :\n${l.map((x) => `${noms[x.e]} : ${n(x.attendu)} ${NOMS[x.c]} attendus ${HORIZONS[x.h]} (calcul simple ${n(x.habituel)}${x.h === 'dix' ? ` ; au moins un : ${Math.round(100 * (1 - Math.exp(-x.attendu)))} %` : ''})${x.signal ? ` — SIGNAL FORT${x.effet.length ? ` : ${x.effet.join(', ')}` : ''} ; ces cas-là ont donné ${n(x.haut[0])} en moyenne au lieu de ${n(x.haut[1])}` : ''}`).join('\n')}`;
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
  console.log('formules : tests bons');
}
if (path.basename(process.argv[1] ?? '') === 'formules.mjs') { if (process.argv[2] === '--test') test(); else rechercher(); }
