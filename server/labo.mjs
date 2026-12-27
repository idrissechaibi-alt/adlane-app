// LABORATOIRE (PC) : cherche chaque jour, pour chaque marché, ce qui annonce le nombre restant : chaque signal (dont la variation de chaque statistique
// sur 5, 10 et 15 minutes) seul, par deux, puis par trois ; FreeLLM propose aussi des combinaisons à essayer. Une piste n'est adoptée que si elle réussit
// trois épreuves successives : ressortir sur les matchs anciens, gagner sur une période de choix, gagner encore sur une période de confirmation.
// Une piste adoptée qui ne sert plus est retirée. Tout est noté dans <adlane-server>/pronos/labo.jsonl.
//   node labo.mjs            une recherche (n'écrit que le journal et pistes.json)
//   node labo.mjs --essai    même chose, sans rien écrire
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chargerMatchs, photo, ajuster, poserForme, traits, variables, OPS, lirePistes, reste } from './pronos.mjs';
import { demander } from './freellm.mjs';

const OUT = path.join(process.env.ADLANE_SERVER_DIR || path.join(os.homedir(), 'adlane-server'), 'pronos');
const ESSAI = process.argv.includes('--essai');
const GROUPES = { buts: ['bd', 'be'], corners: ['corners'], 'corners par équipe': ['cd', 'ce'], cartons: ['cartons'], fautes: ['fautes'], 'buts 1re mi-temps': ['mt'], 'corners 1re mi-temps': ['corners1'], 'cartons 1re mi-temps': ['cartons1'], 'fautes 1re mi-temps': ['fautes1'], 'tirs cadrés': ['sotd', 'sote'] };
const MOMENTS = (cs) => (cs[0] === 'mt' || cs[0].endsWith('1') ? [20, 30] : [20, 60]); // la 1re mi-temps n'a pas de 60e
const jour = (d) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);

const ms = chargerMatchs(); poserForme(ms);
const finis = ms.filter((m) => m.f && (m.s.at(-1)?.minute ?? 0) >= 80), PHOTOS = new Map();
const photosA = (quand) => PHOTOS.get(quand) ?? PHOTOS.set(quand, finis.map((m) => ({ m, quand, x: photo(m, quand) })).filter((e) => e.x)).get(quand);
const pour = (c, cs) => MOMENTS(cs).flatMap(photosA).map((e) => ({ ...e, c, y: reste(e.m, e.x, c) })).filter((e) => e.y >= 0); // les signaux ne sont calculés qu'au moment du tri : gardés pour chaque ligne, ils remplissaient la mémoire
const LIGNES = Object.fromEntries(Object.values(GROUPES).flatMap((cs) => cs.map((c) => [c, pour(c, cs)])));
const [CHOIX, CONFIRME] = [jour(-24), jour(-11)];

const predire = (E, pistes, avant) => { // un modèle par moment, appris avant la date `avant`
  const W = {}; for (const q of new Set(E.map((e) => e.quand))) { const a = E.filter((e) => e.quand === q && e.m.day < avant); W[q] = a.length > 200 ? ajuster(a.map((e) => traits(e.x, e.c, e.m, pistes)), a.map((e) => e.y)) : null; }
  return (e) => (W[e.quand] ? traits(e.x, e.c, e.m, pistes).reduce((s, v, i) => s + v * W[e.quand][i], 0) : null);
};
/** Gain par match d'une liste de pistes sur une autre, sur [de, a[, appris avant `de`. */
function gain(groupe, pistes, ref, de, a) {
  const G = new Map();
  for (const c of GROUPES[groupe]) {
    const l0 = predire(LIGNES[c], ref, de), l1 = predire(LIGNES[c], pistes, de);
    for (const e of LIGNES[c]) if (e.m.day >= de && e.m.day < a) { const z0 = l0(e), z1 = l1(e); if (z0 == null || z1 == null) continue; G.set(e.m.id, (G.get(e.m.id) ?? 0) + e.y * (z1 - z0) - Math.exp(z1) + Math.exp(z0)); }
  }
  const v = [...G.values()], n = v.length, moy = v.reduce((s, x) => s + x, 0) / n, et = Math.sqrt(v.reduce((s, x) => s + (x - moy) ** 2, 0) / n / n);
  return { gain: +(moy * 1000).toFixed(1), z: +(moy / (et || 1)).toFixed(1), n };
}

let adoptees = lirePistes(true); const journal = [], noter = (o) => { journal.push({ le: new Date().toISOString(), ...o }); console.log(JSON.stringify(o)); };
for (const p of [...adoptees]) { // une piste adoptée doit continuer de servir
  const g = Object.keys(GROUPES).find((k) => GROUPES[k][0] === p.cibles[0]), r = gain(g, adoptees, adoptees.filter((k) => k !== p), CONFIRME, '9999');
  if (r.gain < 0) { adoptees = adoptees.filter((k) => k !== p); noter({ retiree: p.nom, ...r }); }
}
/** Combinaisons de trois signaux proposées par un modèle gratuit : elles passent les mêmes épreuves que les autres. */
async function proposees(groupe, noms) {
  const E = { type: 'object', required: ['a', 'op', 'b', 'op2', 'c'], properties: { a: { type: 'string' }, op: { type: 'string' }, b: { type: 'string' }, op2: { type: 'string' }, c: { type: 'string' } } };
  const r = await demander('Tu es analyste de données de football. Propose 20 combinaisons de trois signaux susceptibles d’annoncer le nombre restant demandé, avec les noms et les opérations exactement comme écrits.', `Nombre restant à prévoir : ${groupe}.\nSignaux : ${noms.join(', ')}.\nOpérations : ${Object.keys(OPS).filter((o) => o !== 'seul').join(', ')}.`, { type: 'object', required: ['essais'], properties: { essais: { type: 'array', items: E } } }).catch(() => null);
  return (r?.value.essais ?? []).filter((p) => [p.a, p.b, p.c].every((n) => noms.includes(n)) && [p.op, p.op2].every((o) => o !== 'seul' && Object.hasOwn(OPS, o)));
}
for (const [groupe, cs] of Object.entries(GROUPES)) {
  // 1) Tri de toutes les combinaisons par leur lien avec l'erreur du calcul actuel, sur les matchs anciens. Une colonne par signal : des milliers d'essais.
  const E = cs.map((c) => {
    const l = LIGNES[c], f = predire(l, adoptees, CHOIX), a = l.filter((e) => e.m.day < CHOIX && f(e) != null); if (!a.length) return null;
    const mu = Float64Array.from(a, (e) => Math.exp(f(e))), col = Object.fromEntries(Object.keys(variables(a[0].x, c, a[0].m)).map((n) => [n, new Float64Array(a.length)])), cles = Object.keys(col);
    a.forEach((e, k) => { const V = variables(e.x, c, e.m); for (const n of cles) col[n][k] = V[n]; });
    return { c, mu, res: Float64Array.from(a, (e, k) => e.y - mu[k]), col, v: new Float64Array(a.length) };
  }).filter(Boolean);
  if (!E.length) continue;
  const noms = Object.keys(E[0].col), trier = ({ a, op, b, op2, c }) => {
    const p = { nom: op === 'seul' ? a : `${a} ${op} ${b}${op2 ? ` ${op2} ${c}` : ''}`, a, op, b, ...(op2 ? { op2, c } : {}), cibles: cs, moy: {}, et: {} }, f = OPS[op], g = op2 && OPS[op2]; let num = 0, den = 0;
    for (const l of E) {
      const A = l.col[a], B = l.col[b], C = op2 && l.col[c], v = l.v, n = v.length; let s = 0, s2 = 0;
      for (let k = 0; k < n; k++) { const u = g ? g(f(A[k], B[k]), C[k]) : f(A[k], B[k]); v[k] = u; s += u; s2 += u * u; }
      const moy = s / n, et = Math.sqrt(Math.max(0, s2 / n - moy * moy)) || 1; p.moy[l.c] = +moy.toFixed(5); p.et[l.c] = +et.toFixed(5);
      for (let k = 0; k < n; k++) { const z = Math.max(-4, Math.min(4, (v[k] - moy) / et)); num += z * l.res[k]; den += z * z * l.mu[k]; }
    }
    return { p, tri: num / Math.sqrt(den || 1) };
  };
  const mieux = (x, y) => Math.abs(y.tri) - Math.abs(x.tri), seuls = noms.filter((n) => n !== 'un').map((n) => trier({ a: n, op: 'seul', b: n })), paires = [];
  for (const op of Object.keys(OPS)) if (op !== 'seul') for (let i = 0; i < noms.length; i++) for (let j = 0; j < noms.length; j++) {
    if (i === j || (op !== 'divise' && j < i) || noms[j] === 'un' || (noms[i] === 'un' && op !== 'fois')) continue;
    paires.push(trier({ a: noms[i], op, b: noms[j] }));
  }
  paires.sort(mieux);
  const triples = [];
  for (const { p } of paires.slice(0, 20)) for (const c of noms) if (c !== 'un' && c !== p.a && c !== p.b) for (const op2 of ['fois', 'divise', 'moins', 'min', 'max']) triples.push(trier({ ...p, op2, c }));
  const cand = [...seuls, ...paires, ...triples, ...(await proposees(groupe, noms)).map(trier)].sort(mieux);
  // 2) Les 12 meilleures sur la période de choix ; 3) la gagnante seule passe la confirmation.
  const essais = cand.slice(0, 12).map(({ p, tri }) => ({ p, tri: +tri.toFixed(1), ...gain(groupe, [...adoptees, p], adoptees, CHOIX, CONFIRME) })).sort((a, b) => b.z - a.z), best = essais[0];
  if (best.z < 2) { noter({ groupe, essayees: cand.length, meilleure: best.p.nom, choix: best.z, decision: 'écartée au choix' }); continue; }
  const conf = gain(groupe, [...adoptees, best.p], adoptees, CONFIRME, '9999'), ok = conf.z >= 2.5;
  noter({ groupe, essayees: cand.length, meilleure: best.p.nom, tri: best.tri, choix: { gain: best.gain, z: best.z }, confirmation: conf, decision: ok ? 'ADOPTÉE' : 'écartée à la confirmation' });
  if (ok) adoptees = [...adoptees, best.p];
}
if (!ESSAI) {
  fs.appendFileSync(path.join(OUT, 'labo.jsonl'), journal.map((j) => JSON.stringify(j) + '\n').join(''));
  fs.writeFileSync(path.join(OUT, 'pistes.json.tmp'), JSON.stringify({ le: new Date().toISOString(), adoptees }, null, 1)); fs.renameSync(path.join(OUT, 'pistes.json.tmp'), path.join(OUT, 'pistes.json'));
}
console.log(`mémoire : ${Math.round(process.memoryUsage().rss / 1e6)} Mo`);
