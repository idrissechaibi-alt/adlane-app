// RYTHME DU MATCH (PC) : à chaque relevé (30 s), compare ce qui se passe maintenant au rythme propre de ce match, sur 2, 4 et 6 minutes à la fois.
// Une poussée est signalée quand elle serait trop rare au rythme habituel de l'équipe pour être un hasard.
//   node rythme.mjs            ce que chaque changement annonce, mesuré sur les anciens matchs (écrit <adlane-server>/joueurs/rythme.json)
//   node rythme.mjs --essai    même chose, sans rien écrire
//   node rythme.mjs --test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FIL, lireFils } from './fil.mjs';
import { lireMatchs } from './joueurs.mjs';
import { ajuster } from './pronos.mjs';

export const FICHIER = path.join(path.dirname(FIL), 'rythme.json');
const HABITUEL = 0.165, K = 20; // offensives (tir ou corner) par équipe et par minute dans un grand match ; poids de cette moyenne au début du match
const FENETRES = [2, 4, 6];
/** Chance d'avoir au moins n actions quand on en attend mu. */
export const rarete = (n, mu) => { let p = Math.exp(-mu), s = 0; for (let i = 0; i < n; i++) { s += p; p *= mu / (i + 1); } return Math.max(0, 1 - s); };
export const TYPES = { poussee: 'poussée soudaine', emballe: "le match s'emballe des deux côtés", bascule: 'la domination change de camp', arret: "coup d'arrêt d'une équipe qui dominait" };
/** Un tir contré et son corner sont une seule offensive : un corner à moins de 36 s d'une action de la même équipe ne compte pas en plus. */
export const offensives = (l) => l.filter((a, i) => !/^corner/.test(a[2]) || !l.some((b, j) => j !== i && b[3] === a[3] && b[0] === a[0] && Math.abs(b[1] - a[1]) < 0.6 && (!/^corner/.test(b[2]) || j < i)));
/** Changements de rythme à l'instant T. `ev` : [minute, équipe] de chaque offensive, dans l'ordre ; `joue` : minutes jouées depuis le début du match. */
export function changementsDeRythme(ev, T, joue) {
  if (joue < 10) return [];
  const r = [], n = (c, a, b) => { let k = 0; for (const [t, e] of ev) if (e === c && t > a && t <= b) k++; return k; }, total = [0, 1].map((c) => n(c, -1e9, T));
  const attendu = (c, W) => (((total[c] - n(c, T - W, T)) + K * HABITUEL) / (joue - W + K)) * W;
  for (const c of [0, 1]) {
    let m = null; for (const W of FENETRES) { const k = n(c, T - W, T), p = rarete(k, attendu(c, W)); if (k >= 2 && p < 0.01 && (!m || p < m.p)) m = { type: 'poussee', eq: c, W, k, p }; } if (m) r.push(m);
    const v = n(c, T - 8, T), mu = attendu(c, 8); if (v === 0 && mu >= 2.5) r.push({ type: 'arret', eq: c, W: 8, k: 0, p: Math.exp(-mu) });
    const o = 1 - c, av = [n(c, T - 28, T - 8), n(o, T - 28, T - 8)], ap = [n(c, T - 8, T), n(o, T - 8, T)]; if (av[1] >= av[0] + 4 && ap[0] >= ap[1] + 3) r.push({ type: 'bascule', eq: c, W: 8, k: ap[0], p: null });
  }
  for (const W of FENETRES) { const k = [n(0, T - W, T), n(1, T - W, T)]; if (k[0] && k[1] && rarete(k[0] + k[1], attendu(0, W) + attendu(1, W)) < 0.01) { r.push({ type: 'emballe', eq: null, W, k: k[0] + k[1], p: null }); break; } }
  return r;
}
/** Temps mort (minutes) entre deux relevés : la pause, où personne ne joue. Il ne compte jamais dans une fenêtre de temps. */
const mort = (a, b, d) => (b.status === a.status && b.status !== 'HT' ? 0 : Math.max(0, d - Math.max(0, b.minute - a.minute)));
/** Offensives datées à partir des relevés de 30 s, en minutes JOUÉES jusqu'à maintenant (T) : la pause est retirée. */
export function evenementsDe(h, x) {
  const ev = [], T = Date.parse(x.ts) / 60_000, l = [...h, x].filter((s) => s.side); if (!l.length) return { ev, T, trou: true };
  let trou = false; const fin = l.map(() => 0); for (let i = l.length - 1; i > 0; i--) fin[i - 1] = fin[i] + mort(l[i - 1], l[i], (Date.parse(l[i].ts) - Date.parse(l[i - 1].ts)) / 60_000); // temps mort entre chaque relevé et maintenant
  // corners de la première photo : un tiers environ s'ajoute aux tirs (les autres suivent un tir)
  ['h', 'a'].forEach((c, e) => { const n = l[0].side[c][0] + Math.round(l[0].side[c][2] / 3); for (let i = 0; i < n; i++) ev.push([-1e6, e]); }); // avant le premier relevé : compte dans le total, sans date
  for (let i = 1; i < l.length; i++) { const t = Date.parse(l[i].ts) / 60_000 + fin[i], d = t - Date.parse(l[i - 1].ts) / 60_000 - fin[i - 1], a = l[i - 1].side, b = l[i].side; if (d > 2.5 && T - t < 8 && l[i].status === l[i - 1].status) trou = true; ['h', 'a'].forEach((c, e) => { const n = Math.max(b[c][0] - a[c][0], b[c][2] - a[c][2]); for (let k = 0; k < n; k++) ev.push([d > 2.5 ? t - d / 2 : t, e]); }); }
  return { ev, T, trou };
}
export const lireRythme = () => { try { return JSON.parse(fs.readFileSync(FICHIER, 'utf8')).mesures; } catch { return {}; } };
/** Changements de rythme en ce moment dans un match suivi. Pas de conclusion s'il manque des relevés récents. */
export function detecterRythme(h, x) {
  if (!x?.side || !/^(1H|2H)$/.test(x.status) || (x.status === '2H' && x.minute < 48)) return [];
  const { ev, T, trou } = evenementsDe(h, x); return trou ? [] : changementsDeRythme(ev, T, x.minute);
}
export function direRythme(d, noms, M = {}) { const m = M[d.type]; return `Changement de rythme : ${TYPES[d.type]}${d.eq == null ? '' : ` (${noms[d.eq]})`}, ${d.k} offensive(s) (tirs, corners) en ${d.W} min${m ? ` → but${d.eq == null ? '' : ' de cette équipe'} dans les 10 min : ${(100 * m.obtenu).toFixed(0)} % des ${m.n} cas passés, ${(100 * m.habituel).toFixed(0)} % attendus au même moment` : ''}.`; }

function mesurer() {
  const L = [], but = /^(goal|penalty---scored)/, F = [...lireFils().values()].filter((f) => f.fil.length > 40); let mi = 0;
  const dates = new Map(lireMatchs().map((m) => [m.id, m.date])), fils = F.filter((f) => dates.has(f.id)).sort((a, b) => dates.get(a.id).localeCompare(dates.get(b.id)));
  for (const f of fils) { mi++;
    for (const P of [1, 2]) {
      const A = f.fil.filter((a) => a[3] != null && a[0] <= P), ev = offensives(A.filter((a) => /^(shot|goal|corner|penalty)/.test(a[2]))).map((a) => [a[0] < P ? -1e6 : a[1], a[3]]), B = f.fil.filter((a) => a[0] === P && but.test(a[2])).map((a) => [a[1], a[3]]), av = [0, 1].map((c) => f.fil.filter((a) => a[0] < P && but.test(a[2]) && a[3] === c).length), der = new Map();
      for (let T = P === 1 ? 12 : 48; T <= (P === 1 ? 35 : 82); T += 0.5) {
        const passe = ev.filter((e) => e[0] <= T), d = changementsDeRythme(passe, T, T), s = [0, 1].map((c) => av[c] + B.filter((b) => b[1] === c && b[0] <= T).length), tot = [0, 1].map((c) => passe.filter((e) => e[1] === c).length / T);
        // but entre 1 et 11 minutes après : un but immédiat ne laisse pas le temps de parier
        const y = [0, 1].map((c) => +B.some((b) => b[1] === c && b[0] > T + 1 && b[0] <= T + 11)), base = (c) => [1, T / 90, (T / 90) ** 2, 1 - c, Math.max(-2, Math.min(2, s[c] - s[1 - c])), Math.abs(s[c] - s[1 - c]), tot[c] * 3, tot[1 - c] * 3];
        const g = d.filter((x) => { const k = `${x.type}|${x.eq}`; if (T - (der.get(k) ?? -99) < 8) return false; der.set(k, T); return true; });
        if (T % 3 === 0 || g.length) for (const c of [0, 1]) L.push({ mi, c, T, reg: T % 3 === 0, y: y[c], y2: +(y[0] || y[1]), b: base(c), b2: [1, T / 90, (T / 90) ** 2, Math.abs(s[0] - s[1]), (tot[0] + tot[1]) * 3], g });
      }
    } }
  const C = Math.floor(mi * 0.6), app = (b, y) => { const l = L.filter((x) => x.mi <= C && x.reg); return ajuster(l.map((x) => x[b]), l.map((x) => x[y]), { logistique: true, prior: new Array(l[0][b].length).fill(0) }); }, w = app('b', 'y'), w2 = app('b2', 'y2'), p = (f, v) => 1 / (1 + Math.exp(-f.reduce((a, x, i) => a + x * v[i], 0))), M = {};
  const eva = (l, f) => { const m = new Map(); let n = 0, o = 0, q = 0; for (const x of l) { const [y, e] = f(x); n++; o += y; q += e; m.set(x.mi, (m.get(x.mi) ?? 0) + y - e); } let v = 0; for (const e of m.values()) v += e * e; return { n, obtenu: o / n, habituel: q / n, z: (o - q) / Math.sqrt(v || 1) }; };
  console.log(`${mi} matchs ; jugé sur les ${mi - C} derniers`);
  const temoin = eva(L.filter((x) => x.mi > C && x.reg), (x) => [x.y, p(x.b, w)]); console.log(`témoin (tous les moments) : obtenu ${(100 * temoin.obtenu).toFixed(1)} %, prévu ${(100 * temoin.habituel).toFixed(1)} %`);
  for (const t of Object.keys(TYPES)) for (const [qui, sel, f] of t === 'emballe' ? [['but', (x) => x.c === 0 && x.g.some((d) => d.type === t), (x) => [x.y2, p(x.b2, w2)]]] : [['cette équipe', (x) => x.g.some((d) => d.type === t && d.eq === x.c), (x) => [x.y, p(x.b, w)]], ['adversaire', (x) => x.g.some((d) => d.type === t && d.eq === 1 - x.c), (x) => [x.y, p(x.b, w)]]]) {
    const l = L.filter(sel), a = eva(l.filter((x) => x.mi <= C), f), r = eva(l.filter((x) => x.mi > C), f), tout = eva(l, f), s = (e) => `${(100 * e.obtenu).toFixed(1)} % contre ${(100 * e.habituel).toFixed(1)} (z ${e.z.toFixed(1)}, ${e.n} cas)`;
    console.log(`${TYPES[t]} → but de ${qui} : anciens ${s(a)} | jamais vus ${s(r)}`);
    if (qui !== 'adversaire') M[t] = { n: tout.n, obtenu: +tout.obtenu.toFixed(3), habituel: +tout.habituel.toFixed(3), z: +r.z.toFixed(1), confirme: Math.abs(a.z) >= 2 && Math.abs(r.z) >= 2 && a.z * r.z > 0 };
  }
  if (!process.argv.includes('--essai')) fs.writeFileSync(FICHIER, JSON.stringify({ le: new Date().toISOString(), matchs: mi, mesures: M }));
}
function test() {
  assert.ok(Math.abs(rarete(1, 1) - 0.632) < 0.001); assert.equal(rarete(0, 1), 1);
  const calme = [[5, 0], [15, 1], [25, 0]], P = changementsDeRythme([...calme, [38, 0], [39, 0], [40, 0]], 40, 40);
  assert.deepEqual(P.map((d) => [d.type, d.eq]), [['poussee', 0]]); assert.deepEqual(changementsDeRythme(calme, 40, 40), []);
  assert.ok(changementsDeRythme([...Array.from({ length: 16 }, (_, i) => [i * 2, 1])], 40, 40).some((d) => d.type === 'arret' && d.eq === 1));
  assert.equal(offensives([[1, 10, 'shot-blocked', 0], [1, 10.3, 'corner-awarded', 0], [1, 14, 'corner-awarded', 0], [1, 14.1, 'corner-awarded', 1]]).length, 3);
  const r = (s, h, a = 0) => ({ ts: new Date(1e12 + s * 1000).toISOString(), minute: 30 + Math.floor(s / 60), status: '1H', side: { h: [h, 0, 0, 0, 0], a: [a, 0, 0, 0, 0] } }), h = Array.from({ length: 16 }, (_, i) => r(i * 30, 2));
  assert.deepEqual(detecterRythme(h, r(480, 5)).map((d) => d.type), ['poussee']); assert.deepEqual(detecterRythme(h, r(480, 2)), []);
  assert.deepEqual(detecterRythme(h.slice(0, 3), r(480, 5)), []); // relevés manquants : on ne sait pas quand les tirs ont eu lieu
  // La pause ne compte pas : une équipe qui dominait n'est pas « à l'arrêt » parce que 15 minutes ont passé sans jeu.
  const v = (min, mt, tirs, s) => ({ ts: new Date(1e12 + s * 1000).toISOString(), minute: min, status: mt, side: { h: [tirs, 0, 0, 0, 0], a: [0, 0, 0, 0, 0] } }), l = []; for (let k = 0; k <= 90; k++) l.push(v(Math.floor(k / 2), '1H', Math.floor(k / 4), k * 30)); for (let k = 1; k <= 30; k++) l.push(v(45, 'HT', 22, 2700 + k * 30)); for (let k = 0; k <= 6; k++) l.push(v(45 + Math.floor(k / 2), '2H', 22, 3630 + k * 30));
  assert.deepEqual(detecterRythme(l.slice(0, -1), l.at(-1)), []); const { ev, T } = evenementsDe(l.slice(0, -1), l.at(-1)); assert(T - ev.at(-1)[0] < 6); assert.equal(evenementsDe(l.filter((x) => x.status !== 'HT').slice(0, -1), l.at(-1)).ev.at(-1)[0], ev.at(-1)[0]); // relevés de la pause absents : même résultat
  console.log('rythme : tests bons');
}
if (path.basename(process.argv[1] ?? '') === 'rythme.mjs') { if (process.argv[2] === '--test') test(); else mesurer(); }
