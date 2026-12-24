// PATTERNS PROPRES À UNE ÉQUIPE OU À UN JOUEUR (grands championnats). Relancé chaque jour par pronos.mjs, donc de plus en plus riche.
// Le hasard fabrique des « habitudes » partout. Chaque TYPE d'habitude doit donc d'abord prouver qu'il existe : on prédit chaque match avec les
// seuls matchs précédents de l'équipe (ou du joueur), ramenés vers la moyenne ; le réglage est choisi sur les 70 % les plus anciens et jugé sur
// les 30 % récents, jamais vus. Un type qui ne prédit pas mieux que la moyenne générale est jeté, pour toutes les équipes.
//   node signatures.mjs --test
//   node signatures.mjs          recherche, montre et enregistre dans <adlane-server>/pronos/signatures.json
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lireFils } from './fil.mjs';

export const FICHIER_SIGNATURES = path.join(process.env.ADLANE_SERVER_DIR || path.join(os.homedir(), 'adlane-server'), 'pronos', 'signatures.json');
const cadre = (x) => x.r === 'Goal' || x.r === 'Saved', Z = 2.5, ECART = 0.07;

// ---------- Habitudes essayées : { type : [0/1, …] } ; la moyenne est celle des équipes dans la MÊME situation
const EQUIPES = {
  'marque en 1re mi-temps': (b) => [b.but(b.e, 0, 45)], 'encaisse en 1re mi-temps': (b) => [b.but(b.a, 0, 45)],
  'marque dans les 15 premières minutes': (b) => [b.but(b.e, 0, 15)], 'encaisse dans les 15 premières minutes': (b) => [b.but(b.a, 0, 15)],
  'marque après la 75e': (b) => [b.but(b.e, 75)], 'encaisse après la 75e': (b) => [b.but(b.a, 75)],
  'match à plus de 2,5 buts': (b) => [b.m.score[0] + b.m.score[1] > 2], 'les deux équipes marquent': (b) => [b.m.score[0] > 0 && b.m.score[1] > 0],
  'obtient 6 corners ou plus': (b) => b.stat('Corners', b.e, 6), 'concède 6 corners ou plus': (b) => b.stat('Corners', b.a, 6), 'match à 10 corners ou plus': (b) => b.total('Corners', 10),
  'prend 3 jaunes ou plus': (b) => b.stat('Yellow Cards', b.e, 3), 'fait prendre 3 jaunes ou plus à l’adversaire': (b) => b.stat('Yellow Cards', b.a, 3), 'match à 5 jaunes ou plus': (b) => b.total('Yellow Cards', 5),
  'cadre 5 tirs ou plus': (b) => b.stat('Shots On Target', b.e, 5), 'laisse cadrer 5 tirs ou plus': (b) => b.stat('Shots On Target', b.a, 5),
  'quand elle mène à la 60e, encaisse ensuite': (b) => b.si(b.ecart(60) > 0, () => b.but(b.a, 60)), 'quand elle mène à la 60e, marque encore': (b) => b.si(b.ecart(60) > 0, () => b.but(b.e, 60)),
  'quand elle est menée à la 60e, marque ensuite': (b) => b.si(b.ecart(60) < 0, () => b.but(b.e, 60)), 'quand elle est menée à la 60e, encaisse encore': (b) => b.si(b.ecart(60) < 0, () => b.but(b.a, 60)),
  'à égalité à la 60e, marque ensuite': (b) => b.si(b.ecart(60) === 0, () => b.but(b.e, 60)), 'à 0-0 à la pause, but en 2e mi-temps': (b) => b.si(!b.but(b.e, 0, 45) && !b.but(b.a, 0, 45), () => b.but(b.e, 45) || b.but(b.a, 45)),
  'après avoir encaissé, marque dans les 15 minutes': (b) => b.buts(b.a).filter((t) => t <= 75).map((t) => b.but(b.e, t, t + 15)), 'après avoir marqué, encaisse dans les 15 minutes': (b) => b.buts(b.e).filter((t) => t <= 75).map((t) => b.but(b.a, t, t + 15)),
  'après 3 tirs en 10 minutes, marque dans les 10 minutes': (b) => b.pression(b.e), 'quand l’adversaire tire 3 fois en 10 minutes, encaisse dans les 10 minutes': (b) => b.pression(b.a),
  // D'où viennent ses buts et ses tirs (k corner, s coup de pied arrêté, d coup franc, b contre-attaque, c centre, h tête)
  ...Object.fromEntries([['corner ou coup de pied arrêté', 'ksd', 4], ['contre-attaque', 'b', 1], ['centre', 'c', 3], ['tête', 'h', 3]].flatMap(([t, o, n]) => [
    [`marque sur ${t}`, (b) => b.venus(b.e, o, true, 1)], [`encaisse sur ${t}`, (b) => b.venus(b.a, o, true, 1)], [`quand elle marque, c’est sur ${t}`, (b) => b.parBut(b.e, o)], [`quand elle encaisse, c’est sur ${t}`, (b) => b.parBut(b.a, o)],
    [`tire ${n} fois ou plus sur ${t}`, (b) => b.venus(b.e, o, false, n)], [`laisse tirer ${n} fois ou plus sur ${t}`, (b) => b.venus(b.a, o, false, n)]])),
  'obtient un penalty': (b) => b.actions(b.e, /^penalty/, 1), 'concède un penalty': (b) => b.actions(b.a, /^penalty/, 1), 'commet 12 fautes ou plus': (b) => b.actions(b.e, /^foul/, 12), 'subit 12 fautes ou plus': (b) => b.actions(b.a, /^foul/, 12), 'hors-jeu 2 fois ou plus': (b) => b.actions(b.e, /^offside/, 2),
  // Ce que CETTE équipe fait après une séquence donnée
  'après 2 corners en 10 minutes, marque dans les 10 minutes': (b) => b.apres(b.e, /^corner/, 2, b.e, /^(goal|penalty---scored)/, 10), 'après 2 corners en 10 minutes, en obtient un autre dans les 10 minutes': (b) => b.apres(b.e, /^corner/, 2, b.e, /^corner/, 10), 'après 3 tirs en 10 minutes, obtient un corner dans les 10 minutes': (b) => b.apres(b.e, /^(shot|goal)/, 3, b.e, /^corner/, 10),
  'après 3 fautes en 10 minutes, prend un jaune dans les 10 minutes': (b) => b.apres(b.e, /^foul/, 3, b.e, /^yellow/, 10), 'après 3 fautes subies en 10 minutes, l’adversaire prend un jaune dans les 10 minutes': (b) => b.apres(b.a, /^foul/, 3, b.a, /^yellow/, 10),
};
const JOUEURS = {
  marque: (b) => b.si(b.j.min >= 45, () => b.marque(0)), 'tire au moins une fois cadré': (b) => b.si(b.j.min >= 45, () => b.m.tirs.some((x) => x.j === b.j.id && cadre(x))), 'tire 3 fois ou plus': (b) => b.si(b.j.min >= 60, () => b.m.tirs.filter((x) => x.j === b.j.id).length >= 3),
  'prend un jaune': (b) => b.si(b.j.min >= 45, () => b.m.ev.some((v) => v.k === 2 && v.j === b.j.id)), 'donne une passe décisive': (b) => b.si(b.j.min >= 45, () => b.j.pd > 0),
  'marque après la 60e': (b) => b.si(b.j.min >= 75, () => b.marque(60)), 'quand son équipe est menée à la 60e, marque ensuite': (b) => b.si(b.j.min >= 75 && b.ecart(60) < 0, () => b.marque(60)),
  'entré en jeu, tire au moins une fois': (b) => b.si(!b.j.tit && b.j.min >= 10, () => b.m.tirs.some((x) => x.j === b.j.id)), 'entré en jeu, marque': (b) => b.si(!b.j.tit && b.j.min >= 10, () => b.marque(0)),
};
function vue(m, e, j = null) {
  const a = 1 - e, B = [0, 1].map((k) => m.ev.filter((v) => v.k === 1 && v.e === k).map((v) => v.t)), eq = m.equipe ?? {};
  return { m, e, a, j, buts: (k) => B[k], but: (k, de, fin = 999) => B[k].some((t) => (t > de || (de === 0 && t === 0)) && t <= fin), ecart: (t) => B[e].filter((x) => x <= t).length - B[a].filter((x) => x <= t).length, si: (ok, f) => (ok ? [f()] : []),
    stat: (n, k, min) => (eq[n] ? [eq[n][k] >= min] : []), total: (n, min) => (eq[n] ? [eq[n][0] + eq[n][1] >= min] : []), marque: (de) => m.ev.some((v) => v.k === 1 && v.s !== 'Own Goal' && v.j === j.id && v.t > de),
    ...(() => { const F = m.fil, tirs = (k) => F.filter((a) => a[3] === k && a[0] <= 2 && /^(shot|goal)/.test(a[2])), vient = (a, o) => [...o].some((c) => (a[6] ?? '').includes(c)); return {
      venus: (k, o, but, min) => (F ? [tirs(k).filter((a) => (!but || /^goal/.test(a[2])) && vient(a, o)).length >= min] : []), parBut: (k, o) => (F ? tirs(k).filter((a) => /^goal/.test(a[2])).map((a) => vient(a, o)) : []), actions: (k, re, min) => (F ? [F.filter((a) => a[3] === k && a[0] <= 2 && re.test(a[2])).length >= min] : []),
      apres: (k, re, n, k2, re2, d) => { if (!F) return []; const l = F.filter((a) => a[3] === k && a[0] <= 2 && re.test(a[2])).map((a) => a[1]).sort((x, y) => x - y), s = F.filter((a) => a[3] === k2 && a[0] <= 2 && re2.test(a[2])).map((a) => a[1]), r = []; let der = -99; l.forEach((t, i) => { if (i >= n - 1 && t - l[i - n + 1] <= 10 && t - der > d && t <= 80) { der = t; r.push(s.some((x) => x > t && x <= t + d)); } }); return r; } }; })(),
    /** Une situation par vague de tirs : 3 tirs en 10 minutes, puis on attend 10 minutes avant d'en compter une autre. */
    pression: (k) => { const l = m.tirs.filter((x) => x.e === k).map((x) => x.t).sort((x, y) => x - y), r = []; let der = -99; l.forEach((t, i) => { if (i >= 2 && t - l[i - 2] <= 10 && t - der > 10 && t <= 80) { der = t; r.push(B[k].some((x) => x > t && x <= t + 10)); } }); return r; } };
}
/** Observations dans l'ordre : [clé (équipe ou joueur), groupe de comparaison, 0/1]. */
function observations(ms, f, joueurs) { return ms.flatMap((m) => [0, 1].flatMap((e) => (joueurs ? m.joueurs.filter((j) => j.e === e && j.min > 0 && j.poste !== 'Goalkeeper').map((j) => [j.id, `${j.poste}`, f(vue(m, e, j))]) : [[e ? m.idExt : m.idDom, `${e}`, f(vue(m, e))]]).flatMap(([id, g, l]) => l.map((y) => [id, g, +y])))); }

// ---------- Juge
const KS = [5, 10, 20, 40, 80, 160], ll = (p, y) => -Math.log(y ? p : 1 - p), borne = (p) => Math.min(0.98, Math.max(0.02, p));
/** Le type existe-t-il vraiment ? Gain sur les 30 % récents face à la moyenne du groupe, avec les seuls matchs précédents. */
export function juger(obs) {
  const G = new Map(), H = new Map(), coupe = Math.floor(obs.length * 0.7), gains = KS.map(() => 0), recents = KS.map(() => []);
  obs.forEach(([id, g, y], i) => {
    const b = G.get(g) ?? { n: 20, s: 20 * 0.3 }, h = H.get(id) ?? { n: 0, r: 0 }, base = borne(b.s / b.n);
    if (h.n >= 5) KS.forEach((K, k) => { const d = ll(base, y) - ll(borne(base + h.r / (K + h.n)), y); if (i < coupe) gains[k] += d; else recents[k].push(d); });
    G.set(g, { n: b.n + 1, s: b.s + y }); H.set(id, { n: h.n + 1, r: h.r + y - base });
  });
  const k = gains.indexOf(Math.max(...gains)), l = recents[k], moy = l.reduce((a, b) => a + b, 0) / (l.length || 1), et = Math.sqrt(l.reduce((a, b) => a + (b - moy) ** 2, 0) / Math.max(1, l.length - 1) / (l.length || 1));
  return { K: KS[k], n: l.length, gain: moy, z: gains[k] > 0 && et ? moy / et : 0, G, H };
}
export function chercher(ms, F = new Map()) {
  const tri = ms.filter((m) => m.tirs?.length && m.joueurs?.length).map((m) => ({ ...m, fil: F.get(m.id)?.o === 2 ? F.get(m.id).fil : null })).sort((a, b) => a.date.localeCompare(b.date)), noms = {}, r = { le: new Date().toISOString(), matchs: tri.length, types: [], equipes: {}, joueurs: {} }, groupe = new Map();
  for (const m of tri) { noms[`e${m.idDom}`] = m.dom; noms[`e${m.idExt}`] = m.ext; for (const j of m.joueurs) { noms[`j${j.id}`] = j.nom; groupe.set(j.id, j.poste); } }
  for (const [ou, T, joueurs] of [['equipes', EQUIPES, false], ['joueurs', JOUEURS, true]]) for (const [type, f] of Object.entries(T)) {
    const x = juger(observations(tri, f, joueurs)), garde = x.z >= Z; r.types.push({ ou, type, z: +x.z.toFixed(1), n: x.n, garde }); if (!garde) continue;
    const moyenne = [...x.G.values()].reduce((a, b) => ({ n: a.n + b.n, s: a.s + b.s }));
    for (const [id, h] of x.H) {
      const b = joueurs ? x.G.get(groupe.get(id)) ?? moyenne : moyenne, base = b.s / b.n, ecart = h.r / (x.K + h.n); if (h.n < 8 || Math.abs(ecart) < Math.max(0.03, Math.min(ECART, base / 2))) continue;
      (r[ou][id] ??= { nom: noms[`${joueurs ? 'j' : 'e'}${id}`], l: [] }).l.push({ type, n: h.n, p: +borne(base + ecart).toFixed(3), base: +base.toFixed(3) });
    }
  }
  for (const ou of ['equipes', 'joueurs']) for (const v of Object.values(r[ou])) v.l.sort((a, b) => Math.abs(b.p - b.base) - Math.abs(a.p - a.base));
  return r;
}

// ---------- Ce que Claude lit
export function lireSignatures() { try { return JSON.parse(fs.readFileSync(FICHIER_SIGNATURES, 'utf8')); } catch { return null; } }
const pc = (x) => `${Math.round(100 * x)} %`, direUne = (s) => `${s.type} ${pc(s.p)} (moyenne ${pc(s.base)}, ${s.n} cas)`;
/** Patterns vérifiés des deux équipes et des joueurs présents. `m` : fiche complète du match. */
export function direSignatures(S, m) {
  if (!S || !m) return ''; const L = [[m.idDom, m.dom], [m.idExt, m.ext]].flatMap(([id, nom]) => (S.equipes[id] ? [`${nom} : ${S.equipes[id].l.map(direUne).join(' ; ')}`] : []));
  for (const j of m.joueurs ?? []) if ((j.tit || j.min > 0) && S.joueurs[j.id]) L.push(`${j.nom} (${j.e ? m.ext : m.dom}) : ${S.joueurs[j.id].l.map(direUne).join(' ; ')}`);
  return L.length ? `PATTERNS PROPRES À CES ÉQUIPES ET JOUEURS (vérifiés sur des matchs jamais vus, déjà ramenés vers la moyenne ; fréquences sur un match ENTIER, à ajuster au temps restant et à ce qui est déjà arrivé) :\n${L.join('\n')}` : '';
}

function test() {
  let g = 7; const h = () => (g = (g * 16807) % 2147483647) / 2147483647;
  const obs = (vrai) => Array.from({ length: 4000 }, (_, i) => { const id = i % 100; return [id, 'a', +(h() < (vrai ? (id < 50 ? 0.2 : 0.5) : 0.35))]; });
  const oui = juger(obs(true)); assert(oui.z > 4, `${oui.z}`); const faux = Array.from({ length: 20 }, () => juger(obs(false)).z); assert(faux.filter((z) => z >= Z).length <= 1, faux.join()); // le hasard est rejeté
  const m = { idDom: 1, idExt: 2, dom: 'A', ext: 'B', score: [1, 2], equipe: { Corners: [7, 2] }, ev: [{ k: 1, e: 1, t: 20, j: 9 }, { k: 1, e: 0, t: 30, j: 5 }, { k: 1, e: 1, t: 80, j: 9, s: 'Own Goal' }], tirs: [21, 24, 27, 28, 29].map((t) => ({ t, e: 0, j: 5, r: t === 29 ? 'Goal' : 'Missed' })), joueurs: [{ id: 5, nom: 'J', e: 0, tit: true, min: 90, poste: 'Attacker' }] }, v = vue(m, 0);
  const E = (t) => EQUIPES[t](v); assert.deepEqual([E('marque en 1re mi-temps'), E('encaisse après la 75e'), E('obtient 6 corners ou plus'), E('prend 3 jaunes ou plus'), E('à égalité à la 60e, marque ensuite'), E('quand elle mène à la 60e, marque encore'), E('après avoir encaissé, marque dans les 15 minutes'), E('après 3 tirs en 10 minutes, marque dans les 10 minutes')], [[true], [true], [true], [], [false], [], [true], [true]]);
  const j = vue(m, 0, m.joueurs[0]); assert.deepEqual([JOUEURS.marque(j), JOUEURS['marque après la 60e'](j), JOUEURS['entré en jeu, marque'](j)], [[true], [false], []]); assert.deepEqual(JOUEURS.marque(vue(m, 1, { id: 9, min: 90 })), [true]);
  { const w = vue({ ...m, fil: [[1, 3, 'corner-awarded', 0], [1, 9, 'corner-awarded', 0], [1, 12, 'goal', 0, 0.1, 0.5, 'ck'], [2, 60, 'goal', 1, 0.1, 0.5, 'b']] }, 0); assert.deepEqual(['marque sur corner ou coup de pied arrêté', 'encaisse sur contre-attaque', 'quand elle marque, c’est sur contre-attaque', 'après 2 corners en 10 minutes, marque dans les 10 minutes', 'commet 12 fautes ou plus'].map((k) => EQUIPES[k](w)), [[true], [true], [false], [true], [false]]); assert.deepEqual(EQUIPES['marque sur centre'](v), []); }
  const S = { equipes: { 1: { nom: 'A', l: [{ type: 'marque après la 75e', n: 30, p: 0.41, base: 0.28 }] } }, joueurs: { 5: { nom: 'J', l: [{ type: 'marque', n: 20, p: 0.3, base: 0.15 }] } } }, t = direSignatures(S, m).split('\n');
  assert.equal(t[1], 'A : marque après la 75e 41 % (moyenne 28 %, 30 cas)'); assert.equal(t[2], 'J (A) : marque 30 % (moyenne 15 %, 20 cas)'); assert.equal(direSignatures(null, m), ''); console.log('signatures : tests bons');
}
if (path.basename(process.argv[1] ?? '') === 'signatures.mjs') {
  if (process.argv[2] === '--test') test();
  else import('./joueurs.mjs').then(({ lireMatchs }) => { const r = chercher(lireMatchs(), lireFils()); // sans « await » : joueurs.mjs dépend indirectement de ce fichier
    if (process.argv[2] !== '--voir') { fs.writeFileSync(FICHIER_SIGNATURES + '.tmp', JSON.stringify(r)); fs.renameSync(FICHIER_SIGNATURES + '.tmp', FICHIER_SIGNATURES); }
    console.log(`${r.matchs} matchs`); for (const t of [...r.types].sort((a, b) => b.z - a.z)) console.log(`${t.garde ? 'GARDÉ ' : 'rejeté'} z ${t.z.toFixed(1).padStart(5)}  ${t.ou} : ${t.type} (${t.n})`);
    for (const ou of ['equipes', 'joueurs']) { const l = Object.values(r[ou]); console.log(`\n${ou} avec un pattern : ${l.length}`); for (const v of l.sort((a, b) => Math.abs(b.l[0].p - b.l[0].base) - Math.abs(a.l[0].p - a.l[0].base)).slice(0, 8)) console.log(`  ${v.nom} : ${v.l.slice(0, 3).map(direUne).join(' ; ')}`); } });
}
