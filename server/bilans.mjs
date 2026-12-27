// OÙ LA FORMULE SE TROMPE (PC). Pour chaque marché, des situations (moment, carton rouge, domination, tirs, cotes, style d'équipe, ligue) où la chance
// annoncée est trop haute ou trop basse, fictif et réel confondus. Rien n'est cru sur parole : mesuré sur le passé avant de servir en fictif,
// puis sur des matchs NOUVEAUX avant de servir en réel ; retiré dès que les nouveaux le contredisent.
//
//   node bilans.mjs --test
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const lgt = (p) => { const q = Math.min(0.98, Math.max(0.02, p)); return Math.log(q / (1 - q)); }, sig = (z) => 1 / (1 + Math.exp(-z));
export const MARCHES = ['total_buts', 'btts', '1X2', 'buts_equipe', 'egalisation', 'prochain_but', 'buts_1ere_mt', 'corners', 'corners_equipe', 'cartons', 'fautes', 'tirs_match', 'tirs_equipe'];
export const CONDITIONS = ['carton rouge', 'domicile domine', 'extérieur domine', 'beaucoup de tirs', 'peu de tirs', 'bloc bas', 'contre-attaque', 'pressing haut', 'cotes pour', 'cotes contre'];
const PAS = 0.2, MAX = 0.3; // un ajustement déplace la probabilité d'environ 5 points ; 7 points au plus quand plusieurs s'appliquent

const etatDe = (score) => { const [h, a] = score.split('-').map(Number); return h === a ? 'nul' : h > a ? 'domicile mène' : 'extérieur mène'; };
const mouvement = (mv) => (mv === 'monte' || mv === 'cascade+' ? 'cotes pour' : mv === 'baisse' || mv === 'cascade-' ? 'cotes contre' : null);
const present = (cond, r, q) => (cond.startsWith('ligue:') ? r.ligue === cond.slice(6) : !!r.sit?.includes(cond) || mouvement(q.mv) === cond);
const concerne = (j, r, q) => q.marche === j.marche && r.minute >= j.de && r.minute <= j.a && (j.etat === 'tous' || j.etat === etatDe(r.score)) && (!j.cond || present(j.cond, r, q));
const cle = (j) => [j.marche, j.de, j.a, j.etat, j.cond ?? '', j.sens].join('|');
const decaler = (p, d) => sig(lgt(p) + d);
/** Déplacement à appliquer à la probabilité « oui » d'une question : en réel, seulement les ajustements confirmés sur des matchs nouveaux. */
export function decalage(ajustements, r, q) {
  const d = ajustements.filter((j) => (j.etape === 'confirmé' || (!r.reel && j.etape === 'fictif')) && concerne(j, r, q)).reduce((s, j) => s + (j.sens === 'trop bas' ? PAS : -PAS), 0);
  return Math.max(-MAX, Math.min(MAX, d));
}
/** Ce qu'un ajustement aurait changé : gain d'erreur par match (positif = plus juste) et sa solidité (z). `proba` = notre probabilité sans lui. */
export function mesurer(j, rows, proba) {
  const M = new Map(), d = j.sens === 'trop bas' ? PAS : -PAS; let n = 0;
  for (const r of rows) for (const q of r.q) { if (q.vrai == null || !concerne(j, r, q)) continue; const p = proba(q); n++; M.set(r.id, (M.get(r.id) ?? 0) + (p - q.vrai) ** 2 - (decaler(p, d) - q.vrai) ** 2); }
  const g = [...M.values()], s = g.reduce((a, b) => a + b, 0), v = g.reduce((a, b) => a + b * b, 0);
  return { n, matchs: g.length, z: v ? +(s / Math.sqrt(v)).toFixed(2) : 0 };
}
/** passé : z ≥ 2 sur 40 matchs → sert en fictif ; nouveaux : z ≥ 2 sur 40 matchs → sert aussi en réel ; dès que les nouveaux le contredisent, retiré. */
export function juger(j, rows, proba) {
  // `auto` : des centaines de situations sont essayées d'office ; il faut une preuve plus forte pour ne pas retenir un hasard.
  const passe = mesurer(j, rows.filter((r) => !r.at || r.at < j.le), proba), neuf = mesurer(j, rows.filter((r) => r.at >= j.le), proba);
  const etape = neuf.matchs >= 25 && neuf.z <= -1 ? 'retiré' : neuf.matchs >= 40 && neuf.z >= 2 ? 'confirmé' : passe.matchs >= 40 && passe.z >= (j.auto ? 3 : 2) ? 'fictif' : 'à l’étude';
  return { ...j, passe, neuf, etape };
}
/** Les paris fictifs réglés, sous la forme des questions : l'affirmation « oui », la chance de la formule seule, le résultat. */
export const lignesDesParis = (paris) => paris.filter((b) => !b.reel && b.brut != null && b.gagne != null).map((b) => {
  const oui = b.sens === 'o', mv = b.mv === 'pour' || b.mv === 'cascade' ? (oui ? 'monte' : 'baisse') : b.mv === 'contre' ? (oui ? 'baisse' : 'monte') : null;
  return { id: b.match, at: b.at, reel: false, minute: b.minute, score: b.score, ligue: b.ligue, sit: b.sit, q: [{ marche: b.marche, repere: oui ? b.brut : 1 - b.brut, vrai: oui ? !!b.gagne : !b.gagne, mv }] };
});
/** Situations essayées d'office : chaque marché, trois moments du match, chaque condition et chaque ligue assez vue, trop haut ou trop bas. */
export const situationsAuto = (le, ligues = []) => MARCHES.flatMap((marche) => [...[[1, 45], [46, 65], [66, 90]].map(([de, a]) => ({ de, a })), ...[...CONDITIONS, ...ligues.map((l) => `ligue:${l}`)].map((cond) => ({ de: 1, a: 90, cond }))]
  .flatMap((s) => ['trop haut', 'trop bas'].map((sens) => ({ marche, ...s, etat: 'tous', sens, auto: true, le, etape: 'à l’étude' }))));
export const direAjustement = (j) => `${j.marche}, ${j.cond ?? `de la ${j.de}e à la ${j.a}e`} : annoncé ${j.sens}`;

/** Gardé dans <dossier>/ajustements.json. */
export function ouvrir(dossier) {
  const F = path.join(dossier, 'ajustements.json');
  let e = { ajustements: [] }; try { e = { ...e, ...JSON.parse(fs.readFileSync(F, 'utf8')) }; } catch { /* premier lancement */ }
  const garder = () => { fs.writeFileSync(F + '.tmp', JSON.stringify(e)); fs.renameSync(F + '.tmp', F); };
  return {
    e, garder,
    /** Tout est remesuré ; renvoie les situations qui viennent de se mettre à servir. */
    remesurer(rows, essais, proba) {
      const tout = [...essais, ...rows], vues = new Map(); for (const r of tout) (vues.get(r.ligue) ?? vues.set(r.ligue, new Set()).get(r.ligue)).add(r.id);
      const connues = new Set(e.ajustements.map(cle)), avant = new Map(e.ajustements.map((j) => [cle(j), j.etape]));
      e.ajustements.push(...situationsAuto(new Date().toISOString(), [...vues].filter(([l, m]) => l && m.size >= 40).map(([l]) => l)).filter((j) => !connues.has(cle(j))));
      e.ajustements = e.ajustements.map((j) => juger(j, tout, proba)); garder();
      return e.ajustements.filter((j) => (j.etape === 'fictif' || j.etape === 'confirmé') && avant.get(cle(j)) !== j.etape);
    },
  };
}

if (path.basename(process.argv[1] ?? '') === 'bilans.mjs' && process.argv[2] === '--test') {
  const j = { marche: 'total_buts', de: 46, a: 90, etat: 'nul', sens: 'trop haut', le: '2026-12-25' }, proba = (q) => q.repere;
  const rows = (n, vrai, at, o = {}) => Array.from({ length: n }, (_, i) => ({ id: `${at}${i}`, at, minute: 60, score: '1-1', q: [{ marche: 'total_buts', repere: 0.6, vrai: vrai(i) }], ...o }));
  const biais = (i) => i % 10 < 4, juste = (i) => i % 10 < 6, pire = (i) => i % 10 < 9; // arrivé 40 %, 60 % ou 90 % pour 60 % annoncés
  assert.equal(juger(j, rows(200, biais, '2026-12-24'), proba).etape, 'fictif'); // vrai défaut passé
  assert.equal(juger(j, rows(200, juste, '2026-12-24'), proba).etape, 'à l’étude'); // rien à corriger
  assert.equal(juger(j, rows(30, biais, '2026-12-24'), proba).etape, 'à l’étude'); // trop peu de matchs
  assert.equal(juger(j, [...rows(200, biais, '2026-12-24'), ...rows(200, biais, '2026-12-26')], proba).etape, 'confirmé');
  assert.equal(juger(j, [...rows(200, biais, '2026-12-24'), ...rows(40, pire, '2026-12-26')], proba).etape, 'retiré');
  assert.equal(mesurer(j, rows(50, biais, '2026-12-24', { score: '1-0' }), proba).n, 0); // autre situation : pas concernée
  const r = { reel: false, minute: 60, score: '1-1', ligue: 'L', sit: ['carton rouge'] }, q = { marche: 'total_buts', mv: 'cascade-' }, f = { ...j, etape: 'fictif' };
  assert.deepEqual([decalage([f], r, q), decalage([f], { ...r, reel: true }, q), decalage([{ ...f, etape: 'confirmé' }], { ...r, reel: true }, q), decalage([f, f, f], r, q), decalage([{ ...f, etape: 'retiré' }], r, q)], [-0.2, 0, -0.2, -0.3, 0]);
  assert.deepEqual(['carton rouge', 'cotes contre', 'ligue:L', 'bloc bas', 'ligue:M'].map((cond) => decalage([{ ...f, cond }], r, q)), [-0.2, -0.2, -0.2, 0, 0]);
  const [a] = lignesDesParis([{ match: 'M', at: 'x', reel: false, minute: 30, score: '0-0', ligue: 'L', marche: 'btts', sens: 'n', brut: 0.7, gagne: true, mv: 'pour' }, { reel: true, brut: 0.7, gagne: true }]);
  assert.deepEqual([a.q[0].vrai, +a.q[0].repere.toFixed(1), a.q[0].mv], [false, 0.3, 'baisse']);
  const auto = situationsAuto('2026-12-25', ['L']); assert.equal(auto.length, MARCHES.length * (3 + CONDITIONS.length + 1) * 2); assert.equal(juger({ ...j, auto: true }, rows(200, biais, '2026-12-24'), proba).etape, 'fictif'); assert.equal(juger({ ...j, auto: true }, rows(200, juste, '2026-12-24'), proba).etape, 'à l’étude');
  console.log('bilans : tests bons');
}
