// TOUTES LES STATS DANS LE CALCUL (PC), grands matchs : chaque statistique relevée devient un signal pour les buts qu'une équipe marquera encore.
//   - le match en cours : tirs et actions (total et 10 dernières minutes), statistiques d'équipe relevées toutes les 30 s
//   - les habitudes : toutes les statistiques d'équipe (pour et contre) et celles des joueurs présents sur le terrain, matchs précédents seulement
// Appris sur 60 % des matchs, réglé sur 20 %, jugé sur les 20 % suivants. Ne corrige les pronos que si c'est plus juste sur ces matchs jamais vus.
//   node tout.mjs            une recherche (écrit <adlane-server>/joueurs/tout.json)
//   node tout.mjs --essai    même chose, sans rien écrire
//   node tout.mjs --test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FIL, lireFils } from './fil.mjs';
import { butsAttendus, etat, exemples, lireMatchs, apprendre } from './joueurs.mjs';

const DIR = path.dirname(FIL);
export const FICHIER = path.join(DIR, 'tout.json');
const cumul = (o, k, v) => { if (Number.isFinite(v)) o[k] = (o[k] ?? 0) + v; };
const IGNORER = new Set(['id', 'nom', 'e', 'tit', 'poste']), jouees = (j) => Object.keys(j).filter((k) => !IGNORER.has(k) && k !== 'min' && Number.isFinite(j[k]));

/** Habitudes de chaque équipe et de chaque joueur, apprises match après match. */
export class Habitudes {
  constructor() { this.E = new Map(); this.J = new Map(); }
  apprendre(m) {
    if (m.equipe) [m.idDom, m.idExt].forEach((id, e) => { const v = this.E.get(id) ?? { n: 0, p: {}, c: {} }; for (const g of ['p', 'c']) for (const k in v[g]) v[g][k] *= 0.95; v.n = v.n * 0.95 + 1; for (const [k, x] of Object.entries(m.equipe)) { cumul(v.p, k, x[e]); cumul(v.c, k, x[1 - e]); } this.E.set(id, v); });
    for (const j of m.joueurs) if (j.min > 0) { const v = this.J.get(j.id) ?? { min: 0, s: {} }; v.min = v.min * 0.97 + j.min; for (const k in v.s) v.s[k] *= 0.97; for (const k of jouees(j)) cumul(v.s, k, k === 'note' ? (j[k] * j.min) / 90 : j[k]); this.J.set(j.id, v); }
  }
  /** Signaux d'avant-match : ce que fait l'attaquant, ce que concède le défenseur, et les joueurs présents des deux côtés. */
  signaux(m, la, e) {
    const S = {}, a = this.E.get([m.idDom, m.idExt][e]), d = this.E.get([m.idDom, m.idExt][1 - e]);
    if (a?.n >= 3) for (const k in a.p) S[`fait:${k}`] = a.p[k] / a.n; if (d?.n >= 3) for (const k in d.c) S[`concède:${k}`] = d.c[k] / d.n;
    for (const [c, nom] of [[e, 'joueurs'], [1 - e, 'joueurs adverses']]) { let n = 0; const s = {}; for (const j of m.joueurs) if (j.e === c && la[c].has(j.id)) { const v = this.J.get(j.id); if (!v || v.min < 270) continue; n++; for (const k in v.s) cumul(s, k, (v.s[k] / v.min) * 90); } if (n >= 6) for (const k in s) S[`${nom}:${k}`] = s[k] / n; }
    return S;
  }
}
const ACTION = [['tir', /^(shot|goal)/], ['tir cadré', /^(shot-on|goal)/], ['tir bloqué', /blocked/], ['poteau', /woodwork/], ['corner', /^corner/], ['faute', /^foul/], ['hors-jeu', /^offside/], ['changement', /^subst/], ['jaune', /^yellow/], ['arrêt de jeu', /^start-delay/], ['VAR', /^var/i]];
/** Signaux du match en cours à la minute t. `st` : statistiques d'équipe relevées { ici, avant } (10 minutes plus tôt). */
export function signauxDirect(m, fil, st, t, e) {
  const S = {}, z = 90 / (t + 45);
  for (const [c, nom] of [[e, 'équipe'], [1 - e, 'adverse']]) {
    const tirs = m.tirs.filter((x) => x.e === c && x.t <= t);
    for (const [d, q] of [[200, 'total'], [20, '20 min'], [10, '10 min']]) { const l = tirs.filter((x) => x.t > t - d), p = d === 200 ? z : 1; S[`${nom}:xG ${q}`] = p * l.reduce((a, x) => a + x.xg, 0); S[`${nom}:xG cadrés ${q}`] = p * l.reduce((a, x) => a + (x.xgc || 0), 0); S[`${nom}:tirs ${q}`] = p * l.length; S[`${nom}:tirs surface ${q}`] = p * l.filter((x) => x.s).length; }
    if (fil?.length) for (const [d, q] of [[200, 'total'], [10, '10 min']]) { const l = fil.filter((a) => a[3] === c && a[1] <= t && a[1] > t - d), p = d === 200 ? z : 1; for (const [k, r] of ACTION) S[`${nom}:${k} ${q} (fil)`] = p * l.filter((a) => r.test(a[2])).length; S[`${nom}:fautes subies près du but ${q}`] = p * fil.filter((a) => a[3] === 1 - c && a[1] <= t && a[1] > t - d && /^foul/.test(a[2]) && a[4] > 0.65).length; }
    for (const [k, v] of Object.entries(st?.ici ?? {})) { S[`${nom}:${k} relevé`] = z * v[c]; const w = st.avant?.[k]; if (w && v[c] >= w[c]) S[`${nom}:${k} relevé 10 min`] = v[c] - w[c]; }
  }
  return S;
}
/** Statistiques d'équipe de toutes les sources réunies en une seule liste. */
export const reunir = (m) => ({ ...m.equipe, ...Object.fromEntries([['espn', m.espn?.equipe], ['livescore', m.livescore?.equipe]].flatMap(([s, o]) => Object.entries(o ?? {}).filter(([, v]) => v.every(Number.isFinite)).map(([k, v]) => [`${s} ${k}`, v]))) });
/** Relevés en direct gardés sur le PC : match → [{ minute, st }] (chaque ligne ne contient que ce qui a changé). */
export function lireReleves() {
  const R = new Map(), d = path.join(DIR, 'direct'); if (!fs.existsSync(d)) return R;
  for (const f of fs.readdirSync(d).sort()) { const der = new Map(); for (const l of fs.readFileSync(path.join(d, f), 'utf8').split('\n')) { let x; try { x = JSON.parse(l); } catch { continue; } const m = { ...der.get(x.id), equipe: x.equipe ?? der.get(x.id)?.equipe, espn: x.espn ?? der.get(x.id)?.espn, livescore: x.livescore ?? der.get(x.id)?.livescore }; der.set(x.id, m); (R.get(x.id) ?? R.set(x.id, []).get(x.id)).push({ minute: x.minute, st: reunir(m) }); } }
  return R;
}
export const releveA = (l, t) => { const p = (u) => l?.findLast((r) => r.minute <= u && r.minute >= u - 3)?.st; const ici = p(t); return ici ? { ici, avant: p(t - 10) } : null; };

function resoudre(H, g, l2) { // Cholesky : la matrice est symétrique positive
  const d = g.length, L = H.map((r, i) => { const x = Float64Array.from(r); x[i] += l2; return x; });
  for (let i = 0; i < d; i++) for (let j = 0; j <= i; j++) { let s = L[i][j]; for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k]; L[i][j] = i === j ? Math.sqrt(s) : s / L[j][j]; }
  const y = new Float64Array(d); for (let i = 0; i < d; i++) { let s = g[i]; for (let k = 0; k < i; k++) s -= L[i][k] * y[k]; y[i] = s / L[i][i]; }
  for (let i = d - 1; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < d; k++) s -= L[k][i] * y[k]; y[i] = s / L[i][i]; } return y;
}
/** Correction du calcul actuel (log des buts attendus). Un signal absent compte comme « habituel » (0). */
export const corriger = (S, T) => { let c = T.w0; for (const k in T.w) if (Number.isFinite(S[k])) c += T.w[k][2] * Math.max(-4, Math.min(4, (S[k] - T.w[k][0]) / T.w[k][1])); return Math.max(-0.5, Math.min(0.5, c)); };
/** Apprend toutes les statistiques ensemble autour du calcul actuel ; plus `l2` est grand, plus un signal doit être net pour compter. */
function preparer(l) {
  const noms = new Map(); for (const x of l) for (const k in x.S) { const v = noms.get(k) ?? { n: 0, s: 0, c: 0, m: new Set() }; v.n++; v.s += x.S[k]; v.c += x.S[k] ** 2; v.m.add(x.id); noms.set(k, v); }
  const C = [...noms].filter(([, v]) => v.m.size >= 200).map(([k, v]) => [k, v.s / v.n, Math.sqrt(Math.max(0, v.c / v.n - (v.s / v.n) ** 2))]).filter((c) => c[2] > 1e-6), d = C.length + 1, H = Array.from({ length: d }, () => new Float64Array(d)), g = new Float64Array(d), z = new Float64Array(d);
  for (const x of l) { z[0] = 1; C.forEach(([k, m, s], i) => { const v = x.S[k]; z[i + 1] = Number.isFinite(v) ? Math.max(-4, Math.min(4, (v - m) / s)) : 0; }); for (let i = 0; i < d; i++) if (z[i]) { g[i] += z[i] * (x.y - x.lam); const a = x.lam * z[i], h = H[i]; for (let j = 0; j <= i; j++) h[j] += a * z[j]; } }
  for (let i = 0; i < d; i++) for (let j = 0; j < i; j++) H[j][i] = H[i][j];
  // ponytail: un seul pas de Newton depuis le calcul actuel, exact tant que les corrections restent petites (bornées à 0,5)
  return (l2) => { const w = resoudre(H, g, l2); return { w0: w[0], w: Object.fromEntries(C.map(([k, m, s], i) => [k, [m, s, w[i + 1]]])) }; };
}
/** Gain par match (log-vraisemblance) de la correction, et sa solidité (z). */
function juger(l, T) { const M = new Map(); for (const x of l) { const c = corriger(x.S, T); M.set(x.id, (M.get(x.id) ?? 0) + x.y * c - x.lam * (Math.exp(c) - 1)); } const v = [...M.values()], m = v.reduce((a, b) => a + b, 0) / v.length; return { matchs: v.length, gain: m, z: m / (Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length / v.length) || 1) }; }

function rechercher() {
  const ms = lireMatchs(), F = lireFils(), R = lireReleves(), { l } = exemples(ms), bons = l.filter((x) => x.eq.every((q) => q.n >= 3)), jours = bons.map((x) => x.m.date).sort(), A = jours[Math.floor(jours.length * 0.6)], B = jours[Math.floor(jours.length * 0.8)];
  const H = new Habitudes(), avant = [...ms].sort((a, b) => a.date.localeCompare(b.date)); let i = 0; const L = [];
  // Le calcul actuel est appris sur les seuls matchs anciens : la comparaison est honnête.
  const w = apprendre(bons.filter((x) => x.m.date < A)).avec;
  for (const x of bons) { while (i < avant.length && avant[i].date.slice(0, 10) < x.m.date.slice(0, 10)) H.apprendre(avant[i++]); const t = x.s.t, st = releveA(R.get(x.m.id), t), fil = F.get(x.m.id)?.fil; for (const e of [0, 1]) L.push({ id: x.m.id, date: x.m.date, y: x.eq[e].y, lam: butsAttendus(x.eq[e].avec, w), S: { ...H.signaux(x.m, x.s.la, e), ...signauxDirect(x.m, fil, st, t, e) } }); }
  const an = L.filter((x) => x.date < A), choix = L.filter((x) => x.date >= A && x.date < B), neuf = L.filter((x) => x.date >= B), res = [], bilan = {};
  for (const [groupe, f] of [['tout', () => true], ['match en cours', (k) => /^(équipe|adverse):/.test(k)], ['habitudes', (k) => !/^(équipe|adverse):/.test(k)]]) {
    const p = (l) => l.map((x) => ({ ...x, S: Object.fromEntries(Object.entries(x.S).filter(([k]) => f(k))) })), [a, c, n] = [p(an), p(choix), p(neuf)], faire = preparer(a), essais = [300, 1000, 3000, 10000, 30000, 100000].map((l2) => ({ l2, ...juger(c, faire(l2)) })), m = essais.reduce((x, y) => (y.gain > x.gain ? y : x)), T = faire(m.l2), v = juger(n, T), nul = juger(n, { w0: T.w0, w: {} });
    const nb = Object.keys(T.w).length; bilan[groupe] = { signaux: nb, l2: m.l2, choix: m, jamaisVus: v }; res.push({ groupe, l2: m.l2, v, m, f });
    console.log(`${groupe} : ${nb} signaux | réglage ${m.l2} : gain ${(1000 * m.gain).toFixed(1)} (z ${m.z.toFixed(1)}) | jamais vus : gain ${(1000 * v.gain).toFixed(1)} (z ${v.z.toFixed(1)}, ${v.matchs} matchs), niveau seul ${(1000 * nul.gain).toFixed(1)}`);
    console.log('  ' + Object.entries(T.w).sort((x, y) => Math.abs(y[1][2]) - Math.abs(x[1][2])).slice(0, 8).map(([k, x]) => `${k} ${(100 * x[2]).toFixed(1)} %`).join(' | '));
  }
  // Le groupe est choisi sur la partie « choix », jamais sur les matchs qui servent à juger.
  const g = res.reduce((x, y) => (y.m.gain > x.m.gain ? y : x)), adopte = g.m.z >= 1 && g.v.z >= 2;
  const final = adopte ? preparer(L.map((x) => ({ ...x, S: Object.fromEntries(Object.entries(x.S).filter(([k]) => g.f(k))) })))(g.l2) : null;
  console.log(adopte ? `ADOPTÉ : ${g.groupe}` : 'pas encore plus juste que le calcul actuel : rien ne change');
  if (!process.argv.includes('--essai')) { fs.writeFileSync(FICHIER + '.tmp', JSON.stringify({ le: new Date().toISOString(), adopte, groupe: g.groupe, bilan, T: final })); fs.renameSync(FICHIER + '.tmp', FICHIER); }
}

function test() {
  // Un vrai signal est retrouvé, le bruit reste près de zéro.
  let g = 7; const al = () => (g = (g * 16807) % 2147483647) / 2147483647, l = Array.from({ length: 12000 }, (_, i) => { const a = al() * 2 - 1, b = al() * 2 - 1, mu = Math.exp(0.3 * a); let y = 0, p = Math.exp(-mu), s = p, u = al(); while (u > s && y < 9) { y++; p *= mu / y; s += p; } return { id: i % 1000, y, lam: 1, S: { a, b } }; });
  const T = preparer(l.slice(0, 8000))(100); assert.ok(T.w.a[2] > 0.12 && Math.abs(T.w.b[2]) < 0.04); assert.ok(juger(l.slice(8000), T).z > 3);
  assert.equal(corriger({}, { w0: 0, w: T.w }), 0); assert.equal(corriger({ a: 1e9 }, { w0: 0, w: { a: [0, 1, 1] } }), 0.5);
  const m = { tirs: [{ t: 45, e: 0, xg: 0.3, xgc: 0.2, s: 1 }, { t: 80, e: 0, xg: 0.9 }] }, S = signauxDirect(m, [[2, 48, 'corner-awarded', 0, 0, 0], [2, 60, 'corner-awarded', 0, 0, 0]], { ici: { Attacks: [30, 9] }, avant: { Attacks: [20, 9] } }, 50, 0);
  assert.deepEqual([S['équipe:xG 10 min'], S['équipe:corner 10 min (fil)'], S['équipe:Attacks relevé 10 min'], S['adverse:Attacks relevé 10 min']], [0.3, 1, 10, 0]); // rien de ce qui arrive après la 50e
  assert.equal(releveA([{ minute: 38, st: 1 }, { minute: 49, st: 2 }], 50).ici, 2); assert.equal(releveA([{ minute: 30, st: 1 }], 50), null);
  console.log('tout : tests bons');
}
if (path.basename(process.argv[1] ?? '') === 'tout.mjs') { if (process.argv[2] === '--test') test(); else rechercher(); }
