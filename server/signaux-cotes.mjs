// MOUVEMENTS DE COTES (test en fictif seulement, 23/12) : règles FIXES, aucun apprentissage. Chaque pari fictif reçoit l'état de sa cote
// au moment où il est pris ; aucun pari n'est changé. On compare ensuite les mêmes paris avec et sans la règle « on évite si la cote
// part contre nous ou si le pari est retiré ». Le réel n'est pas touché.
//   node signaux-cotes.mjs --test
//   node signaux-cotes.mjs --rejouer <journal.jsonl>   compte les signaux sur des relevés archivés
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const MIN = 60_000, SEUIL = 0.03, SEUIL_LIBRE = 0.05; // 3 points au-delà du temps qui passe ; 5 quand cet effet n'est pas calculable (1X2, les deux marquent)
const pois = (l, n) => { let p = Math.exp(-l), s = p; for (let i = 1; i <= n; i++) s += p *= l / i; return 1 - s; }; // P(X > n)
/** Probabilité attendue après `ms` si rien ne se passe : « plus de » baisse toute seule quand le temps restant diminue. */
export function usee(p, besoin, minute, ms) {
  let a = 0, b = 40; for (let i = 0; i < 40; i++) { const l = (a + b) / 2; if (pois(l, besoin) < p) a = l; else b = l; }
  const reste = Math.max(2, 94 - minute); return pois((a * reste) / (reste + ms / MIN), besoin);
}
/** Temps JOUÉ (ms) entre deux relevés, d'après le chrono du site : à la pause il est arrêté, une cote n'a pas à bouger. Sans chrono : le temps écoulé. */
const joue = (a, b) => (a.s != null && b.s != null ? Math.min(b.t - a.t, Math.max(0, b.s - a.s) * 1000) : b.t - a.t);
/** Relevés gardés pour un match : 6 dernières minutes. */
export const garder = (h, c) => [...(h ?? []), { t: Date.parse(c.at), score: c.score, ...(c.sec != null ? { s: c.sec } : {}), q: Object.fromEntries(Object.entries(c.q).map(([k, v]) => [k, v.p])) }].filter((x) => Date.parse(c.at) - x.t <= 6 * MIN);
/** État de la cote d'une question : monte, baisse, cascade+ / cascade- (3 pas de suite), retire, calme ; undefined si l'historique est trop court.
 *  Un but remet tout à zéro pendant une minute, et un mouvement ne compte que s'il tient depuis une minute : sinon c'est souvent un but que notre score ne montre pas encore. */
export function etatCote(h, k, x) {
  const n = h?.at(-1); if (!n || n.score !== `${x.home}-${x.away}`) return undefined;
  let d = h.length; while (d > 0 && h[d - 1].score === n.score) d--; const l = h.slice(d).filter((y) => d === 0 || y.t - h[d].t >= MIN), avant = l.filter((y) => y !== n && n.t - y.t <= 5 * MIN);
  if (n.q[k.id] == null) { const a = avant.findLast((y) => y.q[k.id] != null && n.t - y.t <= 3 * MIN), autres = a && Object.keys(a.q).filter((q) => q !== k.id); return autres?.length >= 3 && autres.filter((q) => n.q[q] != null).length >= 0.7 * autres.length ? 'retire' : undefined; }
  const s = avant.filter((y) => y.q[k.id] != null), base = s.find((y) => n.t - y.t >= 2 * MIN); if (!base) return undefined;
  const [quoi, ligne] = k.id.split('>'), deja = { buts: x.home + x.away, dom: x.home, ext: x.away }[quoi] ?? k.n0 ?? 0, besoin = ligne ? Math.floor(ligne - deja) : -1, seuil = besoin >= 0 ? SEUIL : SEUIL_LIBRE;
  const ecart = (a, b) => b.q[k.id] - (besoin >= 0 ? usee(a.q[k.id], besoin, x.minute - joue(b, n) / MIN, joue(a, b)) : a.q[k.id]);
  const suite = [...s, n]; let ref = suite[0], sens = 0, pas = 0; for (const y of suite.slice(1)) { const e = ecart(ref, y); if (Math.abs(e) < 0.01) continue; pas = Math.sign(e) === sens ? pas + 1 : 1; sens = Math.sign(e); ref = y; }
  const e = ecart(base, n), tient = s.findLast((y) => n.t - y.t >= 55_000), f = tient && tient !== base ? ecart(base, tient) : 0;
  if (pas >= 3 && Math.sign(e) === sens && Math.abs(e) >= SEUIL) return sens > 0 ? 'cascade+' : 'cascade-';
  return Math.abs(e) >= seuil && Math.abs(f) >= seuil && Math.sign(e) === Math.sign(f) ? (e > 0 ? 'monte' : 'baisse') : 'calme';
}
/** Le même état, vu du pari : pour, contre, cascade (dans notre sens), retire ou calme. */
export const vuDuPari = (mv, sens) => (!mv || mv === 'calme' || mv === 'retire' ? mv : (mv === 'monte' || mv === 'cascade+') === (sens === 'o') ? (mv.startsWith('cascade') ? 'cascade' : 'pour') : 'contre');
/** Bilan des paris fictifs réglés : par état, puis avec et sans la règle. `z` : écart réussi - annoncé (2 = le hasard l'explique mal), calculé par match. */
export function bilanSignaux(paris) {
  const l = paris.filter((b) => !b.reel && b.mv && b.gagne != null); if (!l.length) return null;
  const mesure = (g) => { const M = new Map(); for (const b of g) M.set(b.match, (M.get(b.match) ?? 0) + b.gagne - b.prob); const e = [...M.values()], v = e.reduce((a, x) => a + x * x, 0); return { n: g.length, matchs: M.size, reussis: g.filter((b) => b.gagne).length, annonce: g.length ? +(g.reduce((a, b) => a + b.prob, 0) / g.length).toFixed(3) : null, z: v ? +(e.reduce((a, x) => a + x, 0) / Math.sqrt(v)).toFixed(2) : null }; };
  const etats = Object.fromEntries(['pour', 'cascade', 'contre', 'retire', 'calme'].map((k) => [k, mesure(l.filter((b) => b.mv === k))])), ecarte = l.filter((b) => b.mv === 'contre' || b.mv === 'retire');
  return { sans: mesure(l), avec: mesure(l.filter((b) => !ecarte.includes(b))), ecartes: mesure(ecarte), etats };
}
export const direSignaux = (b) => { const f = (x) => `${x.reussis}/${x.n}${x.n ? ` (${Math.round((100 * x.reussis) / x.n)} %)` : ''}`; return `mouvements de cotes (test fictif) : sans ${f(b.sans)}, avec ${f(b.avec)}, paris évités ${f(b.ecartes)}, cascade pour nous ${f(b.etats.cascade)}`; };

function test() {
  assert(Math.abs(usee(0.6, 0, 60, 0) - 0.6) < 1e-6); assert(usee(0.6, 0, 84, 3 * MIN) < 0.52); assert(usee(0.6, 0, 20, 3 * MIN) > 0.575);
  const serie = (ps, id = 'btts', score = '0-0') => ps.map((p, i) => ({ t: i * 30_000, score, q: { a: 0.5, b: 0.5, c: 0.5, ...(p == null ? {} : { [id]: p }) } })), x = { home: 0, away: 0, minute: 30 }, e = (ps, id = 'btts', xx = x) => etatCote(serie(ps, id), { id }, xx);
  assert.equal(e([0.5, 0.5, 0.5, 0.5, 0.5, 0.5]), 'calme'); assert.equal(e([0.5, 0.5]), undefined);
  assert.equal(e([0.5, 0.5, 0.58, 0.58, 0.58, 0.58]), 'monte'); assert.equal(e([0.5, 0.5, 0.42, 0.42, 0.42, 0.42]), 'baisse'); assert.equal(e([0.5, 0.5, 0.5, 0.5, 0.5, 0.58]), 'calme'); // trop récent : peut-être un but
  assert.equal(e([0.5, 0.52, 0.54, 0.56, 0.58, 0.6]), 'cascade+'); assert.equal(e([0.5, 0.5, 0.5, 0.5, 0.5, null]), 'retire');
  const t = [0]; for (let i = 0; i < 6; i++) t[i] = usee(0.6, 0, 80 + i / 2, i * 30_000); assert.equal(e(t, 'buts>0.5', { ...x, minute: 82 }), 'calme'); // la seule usure du temps n'est pas un signal
  const gele = (s) => e(Array(12).fill(0.5), 'buts>1.5', { ...x, minute: 75 }) && etatCote(Array.from({ length: 12 }, (_, i) => ({ t: i * 30_000, score: '0-0', s: s(i), q: { 'buts>1.5': 0.5 } })), { id: 'buts>1.5' }, { ...x, minute: 75 }); assert.equal(gele(() => 2700), 'calme'); assert.notEqual(gele((i) => 4500 + i * 30), 'calme'); // chrono arrêté : une cote immobile est normale ; en plein jeu, non
  const but = [...serie([0.3, 0.3, 0.3], 'btts'), ...serie([0.6, 0.6, 0.6, 0.6], 'btts', '1-0').map((y) => ({ ...y, t: y.t + 90_000 }))]; assert.equal(etatCote(but, { id: 'btts' }, { home: 1, away: 0, minute: 30 }), undefined);
  assert.equal(etatCote(but, { id: 'btts' }, x), undefined); // score différent du nôtre
  assert.deepEqual([vuDuPari('monte', 'o'), vuDuPari('monte', 'n'), vuDuPari('cascade-', 'n'), vuDuPari('cascade-', 'o'), vuDuPari('retire', 'o'), vuDuPari(undefined, 'o')], ['pour', 'contre', 'cascade', 'contre', 'retire', undefined]);
  const p = (match, mv, gagne, reel = false) => ({ match, mv, gagne, reel, prob: 0.6 }), b = bilanSignaux([p('A', 'calme', true), p('B', 'contre', false), p('C', 'retire', false), p('D', 'pour', true, true), p('E', undefined, true)]);
  assert.deepEqual([b.sans.n, b.avec.n, b.avec.reussis, b.ecartes.n], [3, 1, 1, 2]); assert.equal(bilanSignaux([p('D', 'pour', true, true)]), null); assert(direSignaux(b).includes('sans 1/3 (33 %)'));
  assert.equal(garder([{ t: 0, score: '0-0', q: {} }], { at: new Date(7 * MIN).toISOString(), score: '0-0', q: { a: { p: 0.5 } } }).length, 1);
  console.log('mouvements de cotes : tests bons');
}
if (path.basename(process.argv[1] ?? '') === 'signaux-cotes.mjs') {
  if (process.argv[2] === '--test') test();
  else if (process.argv[2] === '--rejouer') { // les relevés archivés n'ont pas la minute : 45 supposée, seul le nombre de signaux compte
    const H = {}, n = {}; for (const l of fs.readFileSync(process.argv[3], 'utf8').trim().split('\n')) { const c = JSON.parse(l), [home, away] = c.score.split('-').map(Number), vues = new Set([...Object.keys(c.q), ...Object.keys(H[c.id]?.at(-1)?.q ?? {})]); H[c.id] = garder(H[c.id], c); for (const id of vues) { const e = etatCote(H[c.id], { id }, { home, away, minute: 45 }) ?? 'trop tôt'; n[e] = (n[e] ?? 0) + 1; } } console.log(n);
  }
}
