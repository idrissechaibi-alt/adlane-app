// LABORATOIRE (PC) : cherche chaque jour de nouvelles pistes pour le calcul, sans utiliser l'abonnement Claude.
// Il essaie toutes les combinaisons de deux signaux (≈1 800 par type de pari), et n'adopte une piste que si elle réussit trois épreuves
// successives : ressortir sur les matchs anciens, gagner sur une période de choix, gagner encore sur une période de
// confirmation. Une piste adoptée qui ne sert plus est retirée. Tout est noté dans <adlane-server>/pronos/labo.jsonl.
//   node labo.mjs            une recherche (n'écrit que le journal et pistes.json)
//   node labo.mjs --essai    même chose, sans rien écrire
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chargerMatchs, photo, ajuster, poserForme, traits, variables, valeurPiste, OPS, lirePistes } from './pronos.mjs';

const OUT = path.join(process.env.ADLANE_SERVER_DIR || path.join(os.homedir(), 'adlane-server'), 'pronos');
const ESSAI = process.argv.includes('--essai');
const GROUPES = { buts: ['bd', 'be'], corners: ['corners'], cartons: ['cartons'] };
const reste = (m, x, c) => ({ bd: m.f.goalsHome - x.home, be: m.f.goalsAway - x.away, corners: (m.f.cornersFT ?? NaN) - x.side.h[2] - x.side.a[2], cartons: (m.f.cardsFT ?? NaN) - x.side.h[3] - x.side.a[3] })[c];
const jour = (d) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);

const ms = chargerMatchs(); poserForme(ms);
const photos = ms.filter((m) => m.f && (m.s.at(-1)?.minute ?? 0) >= 80).flatMap((m) => [20, 60].map((quand) => ({ m, quand, x: photo(m, quand) })).filter((e) => e.x));
const pour = (c) => photos.map((e) => ({ ...e, c, y: reste(e.m, e.x, c) })).filter((e) => e.y >= 0).map((e) => ({ ...e, V: variables(e.x, c, e.m) }));
const LIGNES = Object.fromEntries(Object.values(GROUPES).flat().map((c) => [c, pour(c)]));
const [CHOIX, CONFIRME] = [jour(-24), jour(-11)];

const predire = (E, pistes, avant) => { // un modèle par moment (20e / 60e), appris avant la date `avant`
  const W = {}; for (const q of [20, 60]) { const a = E.filter((e) => e.quand === q && e.m.day < avant); W[q] = ajuster(a.map((e) => traits(e.x, e.c, e.m, pistes)), a.map((e) => e.y)); }
  return (e) => traits(e.x, e.c, e.m, pistes).reduce((s, v, i) => s + v * W[e.quand][i], 0);
};
/** Gain par match d'une liste de pistes sur une autre, sur [de, a[, appris avant `de`. */
function gain(groupe, pistes, ref, de, a) {
  const G = new Map();
  for (const c of GROUPES[groupe]) {
    const l0 = predire(LIGNES[c], ref, de), l1 = predire(LIGNES[c], pistes, de);
    for (const e of LIGNES[c]) if (e.m.day >= de && e.m.day < a) { const z0 = l0(e), z1 = l1(e); G.set(e.m.id, (G.get(e.m.id) ?? 0) + e.y * (z1 - z0) - Math.exp(z1) + Math.exp(z0)); }
  }
  const v = [...G.values()], n = v.length, moy = v.reduce((s, x) => s + x, 0) / n, et = Math.sqrt(v.reduce((s, x) => s + (x - moy) ** 2, 0) / n / n);
  return { gain: +(moy * 1000).toFixed(1), z: +(moy / (et || 1)).toFixed(1), n };
}

let adoptees = lirePistes(true); const journal = [], noter = (o) => { journal.push({ le: new Date().toISOString(), ...o }); console.log(JSON.stringify(o)); };
for (const p of [...adoptees]) { // une piste adoptée doit continuer de servir
  const g = Object.keys(GROUPES).find((k) => GROUPES[k][0] === p.cibles[0]), r = gain(g, adoptees, adoptees.filter((k) => k !== p), CONFIRME, '9999');
  if (r.gain < 0) { adoptees = adoptees.filter((k) => k !== p); noter({ retiree: p.nom, ...r }); }
}
for (const [groupe, cs] of Object.entries(GROUPES)) {
  // 1) Tri de toutes les combinaisons par leur lien avec l'erreur du calcul actuel, sur les matchs anciens.
  const E = cs.map((c) => { const l = LIGNES[c], f = predire(l, adoptees, CHOIX); return l.filter((e) => e.m.day < CHOIX).map((e) => { const mu = Math.exp(f(e)); return { V: e.V, c, res: e.y - mu, mu }; }); });
  const noms = Object.keys(E[0][0].V), cand = [];
  for (const op of Object.keys(OPS)) for (let i = 0; i < noms.length; i++) for (let j = 0; j < noms.length; j++) {
    if (i === j || (op !== 'divise' && j < i) || noms[j] === 'un' || (noms[i] === 'un' && op !== 'fois')) continue;
    const p = { nom: `${noms[i]} ${op} ${noms[j]}`, a: noms[i], op, b: noms[j], cibles: cs, moy: {}, et: {} }; let num = 0, den = 0;
    for (const l of E) {
      let s = 0, s2 = 0; const v = l.map((e) => { const k = OPS[op](e.V[p.a], e.V[p.b]); s += k; s2 += k * k; return k; });
      const moy = s / l.length, et = Math.sqrt(Math.max(0, s2 / l.length - moy * moy)) || 1; p.moy[l[0].c] = +moy.toFixed(5); p.et[l[0].c] = +et.toFixed(5);
      for (let k = 0; k < l.length; k++) { const z = Math.max(-4, Math.min(4, (v[k] - moy) / et)); num += z * l[k].res; den += z * z * l[k].mu; }
    }
    cand.push({ p, tri: num / Math.sqrt(den || 1) });
  }
  cand.sort((a, b) => Math.abs(b.tri) - Math.abs(a.tri));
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
