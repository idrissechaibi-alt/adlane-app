// FICHES ÉQUIPES ET JOUEURS (PC) : à la fin de chaque match, le tableau relevé toutes les 30 s est résumé et rangé dans
//   <adlane-server>/fiches/reel/equipes/<équipe>.json            ses derniers matchs : valeurs finales, quart d'heure par quart d'heure, et ses tendances
//   <adlane-server>/fiches/reel/joueurs/<équipe>/<joueur>.json   pareil pour chaque joueur : match entier et 1re mi-temps
//   <adlane-server>/fiches/reel/noms.json                        une seule fiche par équipe, quel que soit le nom donné par la source
//   <adlane-server>/fiches/autres/...                            les autres championnats, à part : « Everton » du Chili n'est pas celui d'Angleterre
// Priorité au réel (demande de l'utilisateur, 26/12) : fiches complètes données à Claude pour un grand match, résumé pour les autres.
// Rangé par tableau.mjs, lu par pronos.mjs (direFiches) pour les matchs suivants. Toutes les statistiques sont gardées ; les cotes restent dans le tableau.
//   node fiches.mjs --test
//   node fiches.mjs --rattraper        range tous les tableaux déjà enregistrés
//   node fiches.mjs --voir "Arsenal"   montre ce que Claude lit (réel)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ajuster } from './pronos.mjs';

const RACINE = process.env.ADLANE_SERVER_DIR || path.join(os.homedir(), 'adlane-server'), DOSSIER = path.join(RACINE, 'fiches');
const GARDES = 40, BORNES = [15, 30, 45, 60, 75, 90];
const cle = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_|_$/g, '').slice(0, 80) || 'inconnu';
let attente = null; // rattrapage : fiches gardées en mémoire et écrites une seule fois à la fin
const lire = (f) => { if (attente?.has(f)) return attente.get(f); try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const ecrire = (f, x) => { if (attente) { attente.set(f, x); return; } fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(x)); fs.renameSync(f + '.tmp', f); };
const deux = (v) => { const p = typeof v === 'string' ? /^(-?[\d.]+)-(-?[\d.]+)$/.exec(v) : null; return p && [Number(p[1]), Number(p[2])]; };
/** Statistiques qui ne se cumulent pas : leur différence entre deux instants ne veut rien dire. */
const NIVEAU = /possession|pct|percentage|score|\(total\)|note/i;

/** Résumé d'un match d'après son tableau ({ t, m, d } par relevé) ; null s'il n'a pas été suivi jusqu'au bout. */
export function resumer(L) {
  if (!L.length || L.at(-1).m < 85) return null;
  const etat = {}, a = {}; let i = 0, dernier = -99;
  // ponytail: les arrêts de jeu de la 1re mi-temps (46e, 47e) comptent dans le quart d'heure suivant, le tableau ne note pas la période.
  for (const b of BORNES) { for (; i < L.length && (b === 90 || L[i].m <= b); i++) { Object.assign(etat, L[i].d); dernier = L[i].m; } a[b] = dernier >= b - 4 ? { ...etat } : null; }
  const fin = {}, quarts = [], J = {};
  for (const [k, v] of Object.entries(etat)) { const p = !/^[jca]\|/.test(k) && deux(v); if (p) fin[k] = p; }
  BORNES.forEach((b, n) => {
    const x = a[b], y = n ? a[BORNES[n - 1]] : {}, d = {}; if (!x || !y) return; // un trou dans les relevés : ce quart d'heure n'est pas inventé
    for (const k in fin) { if (!/^[sr]\|/.test(k) || NIVEAU.test(k)) continue; const u = deux(x[k]), w = n ? deux(y[k]) : [0, 0]; if (u && w) d[k] = u.map((z, c) => Math.max(0, +(z - w[c]).toFixed(2))); }
    const s = deux(x['s|score']), t = n ? deux(y['s|score']) : [0, 0]; if (s && t) d.buts = [Math.max(0, s[0] - t[0]), Math.max(0, s[1] - t[1])];
    quarts.push({ de: n ? BORNES[n - 1] : 0, a: b, d });
  });
  for (const [quand, e] of [['fin', etat], ['mt', a[45] ?? {}]]) for (const [k, v] of Object.entries(e)) { const p = /^j\|(dom|ext) (.+)\|([^|]+)$/.exec(k); if (p && v != null) ((J[`${p[1]}|${p[2]}`] ??= { fin: {}, mt: {} })[quand])[p[3]] = v; }
  return { score: deux(etat['s|score']), releves: L.length, fin, quarts, joueurs: J };
}
const tourner = (p, e) => (e ? [p[1], p[0]] : p), retourner = (o, e) => Object.fromEntries(Object.entries(o).map(([k, p]) => [k, tourner(p, e)]));
const moy = (l) => +(l.reduce((s, x) => s + x, 0) / l.length).toFixed(2);
/** Moyennes [pour, contre] des statistiques présentes dans deux matchs au moins (ou dans le seul match connu). */
function moyennes(l) { const G = {}; for (const o of l) for (const [k, p] of Object.entries(o)) (G[k] ??= []).push(p); return Object.fromEntries(Object.entries(G).filter(([, v]) => v.length >= Math.min(2, l.length)).map(([k, v]) => [k, [0, 1].map((c) => moy(v.map((p) => p[c])))])); }
export const tendancesEquipe = (ms) => ({ matchs: ms.length, parMatch: moyennes(ms.map((m) => ({ ...m.fin, ...(m.score ? { buts: m.score } : {}) }))), parQuart: BORNES.map((b, n) => ({ de: n ? BORNES[n - 1] : 0, a: b, d: moyennes(ms.flatMap((m) => m.quarts.filter((q) => q.a === b).map((q) => q.d))) })) });
/** Une statistique absente vaut zéro : le joueur a joué, il ne l'a pas faite. « réussis/tentés » est gardé en deux nombres.
 *  Un match d'archive (`partiel`) ne connaît de la 1re mi-temps que les tirs : il ne compte pas dans les autres moyennes de mi-temps. */
const DES_TIRS = new Set(['tirs', 'cadrés', 'xG', 'buts']);
export function tendancesJoueur(ms) {
  const f = (quand) => { const K = new Set(ms.flatMap((m) => Object.keys(m[quand]))), v = (x) => String(x ?? 0).split('/').map(Number); return Object.fromEntries([...K].map((k) => { const l = ms.filter((m) => quand === 'fin' || !m.partiel || DES_TIRS.has(k)).map((m) => v(m[quand][k])), t = l.some((p) => p.length > 1); if (k === 'note') { const n = l.map((p) => p[0]).filter(Boolean); return [k, n.length ? moy(n) : 0]; } return [k, t ? [moy(l.map((p) => p[0])), moy(l.map((p) => p[1] ?? 0))] : moy(l.map((p) => p[0]))]; })); };
  return { matchs: ms.length, parMatch: f('fin'), parMiTemps1: f('mt') };
}
/** Ajoute un match à une fiche : un seul par jour (le même match arrive parfois sous deux noms), le mieux suivi gagne. */
function ajouter(f, tete, x, tendances) {
  const v = lire(f), l = v?.matchs ?? [], deja = l.find((m) => m.jour === x.jour); if (deja && (deja.releves > x.releves || JSON.stringify(deja) === JSON.stringify(x))) return false;
  const matchs = [...l.filter((m) => m.jour !== x.jour), x].sort((a, b) => a.jour.localeCompare(b.jour)).slice(-GARDES);
  ecrire(f, { ...tete, tendances: tendances(matchs), matchs, ...(v?.lectures ? { lectures: v.lectures } : {}) }); return true;
}
const rayon = (D, reel) => path.join(D, reel ? 'reel' : 'autres');
/** Clé de la fiche d'une équipe : en réel, ses différents noms mènent à la même. */
const cleEquipe = (R, nom) => lire(path.join(R, 'noms.json'))?.[cle(nom)] ?? cle(nom);
/** Range un match fini. `g` : { jour, home, away, league, reel, noms: [nom de référence domicile, extérieur], partiel }. Renvoie le nombre de fiches écrites. */
export function ranger(g, L, D = DOSSIER) {
  const r = resumer(L), Ra = rayon(D, g.reel); if (!r) return 0; let n = 0;
  if (g.reel && g.noms) { const f = path.join(Ra, 'noms.json'), N = lire(f) ?? {}, neufs = [g.home, g.away].map((x, e) => [cle(x), cle(g.noms[e])]).filter(([a, b]) => N[a] !== b); if (neufs.length) ecrire(f, { ...N, ...Object.fromEntries(neufs) }); }
  for (const e of [0, 1]) {
    const nom = g.noms?.[e] ?? (e ? g.away : g.home), k0 = cleEquipe(Ra, nom), base = { jour: g.jour, ligue: g.league, contre: e ? g.home : g.away, lieu: e ? 'ext' : 'dom', score: r.score && tourner(r.score, e), releves: r.releves, ...(g.partiel ? { partiel: true } : {}) };
    n += ajouter(path.join(Ra, 'equipes', `${k0}.json`), { nom }, { ...base, fin: retourner(r.fin, e), quarts: r.quarts.map((q) => ({ ...q, d: retourner(q.d, e) })) }, tendancesEquipe);
    for (const [k, j] of Object.entries(r.joueurs)) if (k.startsWith(e ? 'ext|' : 'dom|')) n += ajouter(path.join(Ra, 'joueurs', k0, `${cle(k.slice(4))}.json`), { nom: k.slice(4), equipe: nom }, { ...base, ...j }, tendancesJoueur);
  } return n;
}
/** Un grand match de l'archive (joueurs.mjs) sous forme de tableau : tirs, xG, buts et cartons à chaque quart d'heure, puis toutes les valeurs finales.
 *  `S` : nos relevés du même match, s'il a été suivi. `ligne` : celle de tableau.mjs. */
export function deLArchive(c, ligne, S = []) {
  const L = S.map((x) => ({ t: x.ts, m: Math.min(x.minute, 90), d: ligne({ s: x }) })), n = (l) => [0, 1].map((e) => l.filter((x) => x.e === e)), buts = n(c.ev.filter((v) => v.k === 1)).map((l) => l.length), justes = buts.every((b, e) => b === c.score[e]), noms = new Map(c.joueurs.map((j) => [j.id, `${j.e ? 'ext' : 'dom'} ${j.nom}`]));
  for (const b of BORNES.slice(0, -1)) {
    const T = c.tirs.filter((x) => x.t <= b), tirs = n(T), cadres = tirs.map((l) => l.filter((x) => x.r === 'Goal' || x.r === 'Saved')), jaunes = n(c.ev.filter((v) => v.k === 2 && v.t <= b)), but = n(c.ev.filter((v) => v.k === 1 && v.t <= b)), p = (l) => l.map((x) => x.length).join('-'), i = L.findLastIndex((x) => x.m <= b);
    const d = i >= 0 && L[i].m < b - 4 ? Object.fromEntries(L.slice(0, i + 1).flatMap((x) => Object.keys(x.d)).map((k) => [k, null])) : {}; // relevé trop ancien : inconnu à cet instant, jamais recopié
    Object.assign(d, { 's|tirs': p(tirs), 's|cadrés': p(cadres), 's|xG': tirs.map((l) => +l.reduce((a, x) => a + x.xg, 0).toFixed(2)).join('-'), 's|jaunes': p(jaunes), 's|score': justes ? p(but) : null });
    if (b === 45) for (const [id, l] of Map.groupBy(T, (x) => x.j)) if (noms.has(id)) { const k = `j|${noms.get(id)}|`, g = l.filter((x) => x.r === 'Goal').length, q = l.filter((x) => x.r === 'Goal' || x.r === 'Saved').length; d[`${k}tirs`] = l.length; d[`${k}xG`] = +l.reduce((a, x) => a + x.xg, 0).toFixed(2); if (q) d[`${k}cadrés`] = q; if (g) d[`${k}buts`] = g; }
    L.splice(i + 1, 0, { t: '', m: b, d });
  }
  const f = ligne({ s: { minute: 90, home: c.score[0], away: c.score[1] }, m: { equipe: c.equipe, joueurs: c.joueurs } }), tc = c.tirs.filter((x) => x.r === 'Goal' || x.r === 'Saved'); for (const [id, l] of Map.groupBy(tc, (x) => x.j)) if (noms.has(id)) f[`j|${noms.get(id)}|cadrés`] ??= l.length;
  L.push({ t: '', m: 90, d: f }); return L;
}

/** Ce que les analyses lues après un match disent d'une équipe (FreeLLM), gardé dans sa fiche réelle : les 15 dernières. */
export function noterLecture(nom, jour, contre, lecture, D = DOSSIER) {
  const Ra = rayon(D, true), f = path.join(Ra, 'equipes', `${cleEquipe(Ra, nom)}.json`), v = lire(f) ?? { nom, matchs: [] };
  ecrire(f, { ...v, lectures: [...(v.lectures ?? []).filter((l) => l.jour !== jour), { jour, contre, ...lecture }].slice(-15) });
}

/** Le dernier style lu pour chacune des deux équipes, avant ce jour. */
export function lecturesDe(home, away, jour, D = DOSSIER) {
  const Ra = rayon(D, true);
  return [home, away].flatMap((nom) => (lire(path.join(Ra, 'equipes', `${cleEquipe(Ra, nom)}.json`))?.lectures ?? []).filter((l) => l.jour < jour).slice(-1));
}

// ---------- Ce que la FORMULE lit (grands matchs) : les deux fiches, et ce que chaque équipe fait face au style de l'autre.
// Mesuré le 27/12, mois par mois, sur 1 125 grands matchs jamais vus : buts z 2,8 ; tirs cadrés z 2,8 ; cartons et corners un peu mieux ; fautes non (retirées).
const LUES = { buts: ['score', 'xG', 'tirs dans la surface', 'grosses occasions'], corners: ['corners', 'centres réussis', 'passes vers le dernier tiers', 'tirs dans la surface', 'possession', 'tirs'], cartons: ['jaunes', 'fautes', 'duels gagnés', 'tacles gagnés', 'possession'], cadres: ['cadrés', 'xG', 'tirs dans la surface', 'passes vers le dernier tiers', 'possession'] };
const DU_STYLE = ['possession', 'ballons gagnés haut', 'xG', 'tirs'];
/** Apprend sur les matchs d'avant `jusqu`. Rend (domicile, extérieur, jour) → ce que les fiches changent à la formule, en coefficients
 *  multiplicateurs ({ buts, corners, cadres : [domicile, extérieur], cartons }), ou null sans cinq matchs de chaque équipe. */
export function modeleFiches(jusqu = '9999', D = DOSSIER, minimum = 300) {
  const Ra = rayon(D, true), dir = path.join(Ra, 'equipes'), N = lire(path.join(Ra, 'noms.json')) ?? {}, de = (nom) => N[cle(nom)] ?? cle(nom);
  const F = new Map((fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => f.endsWith('.json')).map((f) => [f.slice(0, -5), (lire(path.join(dir, f))?.matchs ?? []).sort((a, b) => a.jour.localeCompare(b.jour))]));
  const tous = [...F.values()].flat().filter((m) => m.jour < jusqu), MOY = {};
  for (const k of new Set([...Object.values(LUES).flat(), ...DU_STYLE])) { const v = tous.map((m) => m.fin[`s|${k}`]?.[0]).filter(Number.isFinite); MOY[k] = v.length ? v.reduce((a, b) => a + b, 0) / v.length || 1 : 1; }
  const avant = (t, j) => (F.get(t) ?? []).filter((m) => m.jour < j), val = (m, k, c) => m.fin[`s|${k}`]?.[c];
  // [pour, contre] des 10 derniers matchs, ramené vers la moyenne générale quand il y en a peu ; en logarithme (0 = équipe moyenne)
  const taux = (ms, k, c) => { const v = ms.slice(-10).map((m) => val(m, k, c)).filter(Number.isFinite); return Math.log((v.reduce((a, b) => a + b, 0) + 4 * MOY[k]) / (v.length + 4) / MOY[k]); };
  // STYLE d'une équipe avant un jour donné : tient le ballon, le laisse (bloc bas) ou le laisse et pique en contre ; presse haut ou attend
  const styles = new Map();
  const style = (t, j) => { const k = `${t}|${j}`; if (styles.has(k)) return styles.get(k); const ms = avant(t, j).slice(-10), m = (x) => ms.reduce((a, y) => a + (val(y, x, 0) ?? MOY[x]), 0) / ms.length; let s = null;
    if (ms.length >= 3) s = [m('possession') >= 53 ? 'domine' : m('possession') > 47 ? 'équilibré' : m('xG') / Math.max(1, m('tirs')) > MOY.xG / MOY.tirs ? 'contre' : 'bloc bas', m('ballons gagnés haut') > MOY['ballons gagnés haut'] ? 'presse' : 'attend'];
    styles.set(k, s); return s; };
  /** Écart entre ce que l'équipe fait face à ce style et sa moyenne, pour chacun des deux traits du style. */
  const face = (ms, adv, k) => [0, 1].map((n) => { const tout = ms.map((m) => val(m, k, 0)).filter(Number.isFinite), v = ms.filter((m) => adv && style(de(m.contre), m.jour)?.[n] === adv[n]).map((m) => val(m, k, 0)).filter(Number.isFinite); if (!v.length) return 0; const g = tout.reduce((a, b) => a + b, 0) / tout.length; return Math.log((v.reduce((a, b) => a + b, 0) + 5 * g + 0.01) / (v.length + 5) / (g + 0.01)); });
  // Un côté d'un match : l'équipe (moi) contre l'autre (lui). `riche` : avec tout ce que disent les deux fiches.
  const ligues = [...new Set(tous.map((m) => m.ligue))].sort();
  const signaux = (cible, c, riche) => { const { a, b, maison, ligue, sa, sb } = c, k = LUES[cible][0];
    const base = [1, maison, ...ligues.slice(1).map((l) => (l === ligue ? 1 : 0)), taux(a, k, 0), taux(b, k, 1)];
    return riche ? [...base, ...LUES[cible].slice(1).flatMap((x) => [taux(a, x, 0), taux(b, x, 1), taux(a, x, 1), taux(b, x, 0)]), ...face(a, sb, k), ...face(b, sa, k)] : base; };
  const cotes = (home, away, jour) => { const h = de(home), x = de(away), a = avant(h, jour), b = avant(x, jour); if (a.length < 5 || b.length < 5) return null;
    const n = Map.groupBy(a, (m) => m.ligue), ligue = [...n].sort((p, q) => q[1].length - p[1].length)[0][0], sa = style(h, jour), sb = style(x, jour);
    return [{ a, b, maison: 1, ligue, sa, sb }, { a: b, b: a, maison: 0, ligue, sa: sb, sb: sa }]; };
  const lignes = [];
  for (const [t, ms] of F) for (const m of ms) { if (m.lieu !== 'dom' || m.jour >= jusqu) continue; const c = cotes(t, m.contre, m.jour); if (c) lignes.push({ m, c }); }
  if (lignes.length < minimum) return null;
  const W = Object.fromEntries(Object.keys(LUES).map((cible) => { const l = lignes.flatMap(({ m, c }) => c.map((x, e) => ({ x, y: val(m, LUES[cible][0], e) }))).filter((q) => Number.isFinite(q.y));
    return [cible, l.length && [[false, 5], [true, 40]].map(([riche, l2]) => ajuster(l.map((q) => signaux(cible, q.x, riche)), l.map((q) => q.y), { l2 }))]; }));
  const attendu = (cible, c, riche) => (W[cible] ? Math.exp(Math.max(-8, Math.min(5, signaux(cible, c, riche).reduce((s, v, i) => s + v * W[cible][riche ? 1 : 0][i], 0)))) : 1); // aucune valeur : les fiches ne changent rien
  const borne = (v) => Math.max(0.7, Math.min(1.4, v));
  return (home, away, jour) => { const c = cotes(home, away, jour); if (!c) return null;
    const cote = (cible) => c.map((x) => borne(attendu(cible, x, true) / attendu(cible, x, false)));
    const k = c.map((x) => attendu('cartons', x, false)), K = c.map((x) => attendu('cartons', x, true));
    return { buts: cote('buts'), corners: cote('corners'), cadres: cote('cadres'), cartons: borne((K[0] + K[1]) / (k[0] + k[1])) }; };
}

const modeles = new Map();
/** Ce que les fiches changent pour ce match : appris une fois par jour, sur les matchs d'avant ce jour. */
export function fichesDe(m, D = DOSSIER) {
  const k = `${D}|${m.day}`; if (!modeles.has(k)) { modeles.set(k, modeleFiches(m.day, D)); if (modeles.size > 3) modeles.delete(modeles.keys().next().value); }
  return modeles.get(k)?.(m.home, m.away, m.day) ?? null;
}

// ---------- Ce que Claude lit : jamais le jour même, et deux matchs au moins (un seul match n'est pas une tendance)
const PAR_MATCH = ['r|attaques dangereuses', 's|xG', 's|grosses occasions', 's|tirs dans la surface', 's|passes vers le dernier tiers', 's|possession', 's|ballons gagnés haut', 's|fautes', 's|hors-jeu'], PAR_QUART = ['buts', 's|tirs', 's|cadrés', 's|corners', 'r|attaques dangereuses', 's|xG', 's|fautes', 's|jaunes'], DU_JOUEUR = ['buts', 'tirs', 'cadrés', 'xG', 'passes clés', 'fautes'];
/** `reel` : toute la fiche (chaque statistique, chaque joueur vu dans les cinq derniers matchs de l'équipe) ; sinon l'essentiel. */
export function direFiches(m, reel = false, D = DOSSIER) {
  const Ra = rayon(D, reel), nb = (x) => +x.toFixed(x < 1 ? 2 : 1), dit = (K, o) => K.filter((k) => o[k] && o[k][0] + o[k][1] > 0).map((k) => `${k.replace(/^.\|/, '')} ${o[k].map(nb).join('-')}`).join(', '), toutes = (o) => ['buts', ...Object.keys(o).filter((k) => /^[sr]\|/.test(k) && k !== 's|score' && !(k.startsWith('r|') && o[`s|${k.slice(2)}`]))];
  return [m.home, m.away].map((nom) => {
    const k0 = cleEquipe(Ra, nom), avant = (l) => (l ?? []).filter((x) => x.jour < m.day), tous = avant(lire(path.join(Ra, 'equipes', `${k0}.json`))?.matchs), ms = tous.slice(-10); if (ms.length < 2) return null; const T = tendancesEquipe(ms), d = path.join(Ra, 'joueurs', k0), recent = ms.at(-5)?.jour ?? ms[0].jour;
    const J = (fs.existsSync(d) ? fs.readdirSync(d) : []).filter((f) => f.endsWith('.json')).map((f) => lire(path.join(d, f))).filter(Boolean).map((j) => ({ nom: j.nom, l: avant(j.matchs).slice(-10) })).filter((j) => j.l.length >= 2 && (!reel || j.l.at(-1).jour >= recent)).map((j) => ({ ...j, t: tendancesJoueur(j.l) })).sort((a, b) => (b.t.parMatch.tirs ?? 0) - (a.t.parMatch.tirs ?? 0)).filter((j, i) => reel || (i < 5 && j.t.parMatch.tirs > 0));
    const duJoueur = (o, K = Object.keys(o)) => K.filter((k) => [o[k] ?? 0].flat().some((x) => x > 0)).map((k) => `${k} ${[o[k]].flat().map(nb).join('/')}`).join(', '), mi = (j) => duJoueur(j.t.parMiTemps1, ['tirs', 'cadrés', 'xG', 'buts']);
    const saison = tous.filter((x) => x.jour >= `${Number(m.day.slice(0, 4)) - (m.day.slice(5, 7) < '08')}-08`), G = reel && saison.length > ms.length ? dit(['buts', 's|tirs', 's|cadrés', 's|corners', 's|jaunes', ...PAR_MATCH], tendancesEquipe(saison).parMatch) : '';
    return [`${nom}, fiche sur ses ${ms.length} derniers matchs suivis (pour-contre, par match) : ${dit(reel ? toutes(T.parMatch) : PAR_MATCH, T.parMatch)}`, G && `sur ses ${saison.length} matchs de la saison : ${G}`, `par quart d'heure : ${T.parQuart.map((q) => [q, dit(reel ? toutes(q.d) : PAR_QUART, q.d)]).filter(([, t]) => t).map(([q, t]) => `${q.de}-${q.a === 90 ? 'fin' : `${q.a}e`} ${t}`).join(' ; ')}`, J.length && `joueurs (par match) : ${J.map((j) => `${j.nom} (${j.l.length} matchs) ${reel ? duJoueur(j.t.parMatch) : duJoueur(j.t.parMatch, DU_JOUEUR)}${reel && mi(j) ? ` ; en 1re mi-temps ${mi(j)}` : ''}`).join(reel ? '\n' : ' ; ')}`].filter(Boolean).join('\n');
  }).filter(Boolean);
}

function test() {
  const D = fs.mkdtempSync(path.join(os.tmpdir(), 'fiches-')), L = [];
  for (let m = 0; m <= 95; m++) L.push({ t: String(m), m, d: { 's|score': m < 40 ? '0-0' : m < 80 ? '1-0' : '1-1', 's|tirs': `${Math.floor(m / 10)}-${m >= 75 ? 3 : 0}`, 's|possession': '60-40', 'e|passPct': '0.8-0.7', 'c|nul': 3, 'j|dom Saka|passes': `${m}/${m + 5}`, ...(m >= 50 ? { 'j|ext Son|tirs': 2 } : {}) } });
  const r = resumer(L); assert.deepEqual(r.score, [1, 1]); assert.deepEqual(r.fin['s|tirs'], [9, 3]); assert.equal(r.fin['c|nul'], undefined); assert.equal(r.quarts.length, 6);
  assert.deepEqual([r.quarts[2].d.buts, r.quarts[5].d.buts, r.quarts[0].d['s|tirs'], r.quarts[4].d['s|tirs'], r.quarts[0].d['s|possession']], [[1, 0], [0, 1], [1, 0], [1, 3], undefined]);
  assert.equal(resumer(L.slice(0, 70)), null); // pas suivi jusqu'au bout
  assert.deepEqual(resumer(L.filter((x) => x.m < 20 || x.m > 44)).quarts.map((q) => q.a), [15, 60, 75, 90]); // trou entre la 20e et la 45e
  const g = (jour, home, away) => ({ jour, home, away, league: 'L' }); assert.equal(ranger(g('2026-01-01', 'Arsenal', 'Spurs'), L, D), 4); assert.equal(ranger(g('2026-01-01', 'Arsenal', 'Spurs'), L, D), 0); // déjà rangé
  ranger(g('2026-01-01', 'Arsenal', 'Spurs FC'), L.slice(1), D); assert.equal(lire(path.join(D, 'autres', 'equipes', 'arsenal.json')).matchs.length, 1); // même jour, moins bien suivi
  ranger(g('2026-01-08', 'Chelsea', 'Arsenal'), L, D); const a = lire(path.join(D, 'autres', 'equipes', 'arsenal.json')); assert.deepEqual([a.matchs.length, a.matchs[1].lieu, a.matchs[1].fin['s|tirs'], a.tendances.parMatch['s|tirs']], [2, 'ext', [3, 9], [6, 6]]);
  const s = lire(path.join(D, 'autres', 'joueurs', 'arsenal', 'saka.json')); assert.deepEqual([s.equipe, s.matchs[0].fin.passes, s.matchs[0].mt.passes, s.tendances.parMatch.passes], ['Arsenal', '95/100', '45/50', [95, 100]]);
  const t = direFiches({ home: 'Arsenal', away: 'Chelsea', day: '2026-01-15' }, false, D); assert.equal(t.length, 1); assert(t[0].startsWith('Arsenal, fiche sur ses 2 derniers matchs') && t[0].includes('possession 50-50') && t[0].includes('75-fin buts 0.5-0.5')); // Chelsea : un seul match, rien
  assert.deepEqual(direFiches({ home: 'Arsenal', away: 'Chelsea', day: '2026-01-08' }, false, D), []); // jamais le jour même
  // Réel : deux noms, une seule fiche ; rangé à part des autres championnats ; l'archive donne les tirs par quart d'heure et la 1re mi-temps des joueurs.
  const li = ({ s: x, m }) => ({ 's|score': `${x.home}-${x.away}`, ...(m ? { 's|tirs': '2-1', 's|corners': '5-3', 'j|dom Yamal|passes': '30/40' } : { 's|corners': x.c }) });
  const c = { score: [1, 0], joueurs: [{ id: 1, nom: 'Yamal', e: 0, min: 90 }], ev: [{ t: 20, e: 0, k: 1, j: 1 }], tirs: [{ t: 20, e: 0, j: 1, xg: 0.3, r: 'Goal' }, { t: 70, e: 0, j: 1, xg: 0.1, r: 'Missed' }, { t: 50, e: 1, j: 9, xg: 0.2, r: 'Saved' }] };
  const ra = resumer(deLArchive(c, li, [{ ts: '1', minute: 14, home: 0, away: 0, c: '1-0' }, { ts: '2', minute: 29, home: 1, away: 0, c: '3-0' }]));
  assert.deepEqual(ra.quarts.map((q) => q.d['s|tirs']), [[0, 0], [1, 0], [0, 0], [0, 1], [1, 0], [0, 0]]); assert.deepEqual(ra.quarts.map((q) => q.d['s|corners']), [[1, 0], [2, 0], undefined, undefined, undefined, undefined]); assert.deepEqual([ra.quarts[1].d.buts, ra.joueurs['dom|Yamal'].mt.tirs, ra.joueurs['dom|Yamal'].fin.cadrés], [[1, 0], 1, 1]);
  const gr = (jour, home) => ranger({ jour, home, away: 'Betis', league: 'L', reel: true, noms: ['Barcelona', 'Real Betis'], partiel: true }, deLArchive(c, li), D); gr('2026-01-01', 'Barcelona'); gr('2026-01-08', 'FC Barcelona');
  const tb = direFiches({ home: 'FC Barcelona', away: 'Betis', day: '2026-01-15' }, true, D); assert.equal(tb.length, 2); assert(tb[0].startsWith('FC Barcelona, fiche sur ses 2 derniers') && tb[0].includes('passes 30/40') && tb[0].includes('en 1re mi-temps tirs 1'));
  assert.deepEqual(direFiches({ home: 'Barcelona', away: 'Betis', day: '2026-01-15' }, false, D), []);
  // Ce que la formule lit : douze matchs entre deux équipes, dont une marque bien plus que l'autre.
  const E = path.join(D, 'f'), ligne = (jour, contre, lieu, pour, c) => ({ jour, ligue: 'L', contre, lieu, fin: { 's|score': [pour, c], 's|xG': [pour, c] }, quarts: [] });
  const jours = Array.from({ length: 12 }, (_, i) => `2026-02-${String(i + 1).padStart(2, '0')}`);
  ecrire(path.join(E, 'reel', 'equipes', 'fort.json'), { matchs: jours.map((j) => ligne(j, 'Faible', 'dom', 3, 1)) }); ecrire(path.join(E, 'reel', 'equipes', 'faible.json'), { matchs: jours.map((j) => ligne(j, 'Fort', 'ext', 1, 3)) });
  const f = modeleFiches('2026-03-01', E, 1)('Fort', 'Faible', '2026-03-01'); assert.ok(f.buts.every((v) => v >= 0.7 && v <= 1.4) && f.cartons > 0); assert.equal(modeleFiches('2026-03-01', E, 1)('Fort', 'Inconnu', '2026-03-01'), null);
  fs.rmSync(D, { recursive: true }); console.log('fiches : tests bons');
}
if (path.basename(process.argv[1] ?? '') === 'fiches.mjs') {
  if (process.argv[2] === '--test') test();
  else if (process.argv[2] === '--rattraper') void (async () => { // pas d'attente au premier niveau : tableau.mjs importe ce fichier
    const noms = {}, { GRAND, ligne, lireTableau } = await import('./tableau.mjs'), { chargerMatchs } = await import('./pronos.mjs'), { lireMatchs } = await import('./joueurs.mjs'), { memeNom, relier } = await import('./cotes-agent.mjs');
    const archive = lireMatchs(), G = Map.groupBy(archive, (c) => c.date.slice(0, 10)), tous = chargerMatchs().filter((m) => m.f && (m.s.at(-1)?.minute ?? 0) >= 85 && m.home?.trim() && m.away?.trim());
    const jours = Map.groupBy(tous, (m) => m.day), pris = new Map(), seuls = []; let k = 0, riches = 0; attente = new Map();
    // Grands matchs suivis ↔ archive : les deux noms, sinon une seule équipe reconnue, le même jour et le même score (« Paris Saint-Germain » / « PSG »).
    for (const [jour, ms] of jours) {
      const gs = ms.filter(GRAND), A = (G.get(jour) ?? []).map((c) => ({ home: c.dom, away: c.ext, c })), R = new Map(relier(gs.map((m) => ({ id: m.id, home: m.home, away: m.away })), A).map((x) => [x.m.id, x.v.c]));
      for (const m of gs) { const l = A.filter((x) => (memeNom(x.home, m.home) || memeNom(x.away, m.away)) && x.c.score[0] === m.f.goalsHome && x.c.score[1] === m.f.goalsAway), c = R.get(m.id) ?? (l.length === 1 ? l[0].c : null); if (!c) { seuls.push(m); continue; } const v = pris.get(c.id); if (!v || v.s.length < m.s.length) pris.set(c.id, m); (noms[cle(m.home)] ??= {})[c.dom] = 1; (noms[cle(m.away)] ??= {})[c.ext] = 1; }
    }
    ecrire(path.join(DOSSIER, 'reel', 'noms.json'), Object.fromEntries(Object.entries(noms).filter(([, o]) => Object.keys(o).length === 1).map(([a, o]) => [a, cle(Object.keys(o)[0])])));
    for (const c of archive.sort((a, b) => a.date.localeCompare(b.date))) {
      const m = pris.get(c.id), T = m ? lireTableau(m.id) : [], g = { jour: c.date.slice(0, 10), home: m?.home ?? c.dom, away: m?.away ?? c.ext, league: c.ligue, reel: true, noms: [c.dom, c.ext] };
      if (resumer(T)?.quarts.length === 6 && T.some((x) => Object.keys(x.d).some((z) => z.startsWith('j|')))) { riches++; k += ranger(g, T) > 0; } else k += ranger({ ...g, partiel: true }, deLArchive(c, ligne, m?.s)) > 0;
    }
    for (const m of seuls) k += ranger({ jour: m.day, home: m.home, away: m.away, league: m.league, reel: true }, m.s.map((s) => ({ t: s.ts, m: s.minute, d: ligne({ s }) }))) > 0;
    const reels = k; for (const jour of [...jours.keys()].sort()) for (const m of jours.get(jour).filter((x) => !GRAND(x))) {
      const T = lireTableau(m.id), L = m.s.map((s) => ({ t: s.ts, m: s.minute, d: ligne({ s }) })), g = { jour, home: m.home, away: m.away, league: m.league };
      if (T.length > L.length / 2 && resumer(T)) { riches++; k += ranger(g, T) > 0; } else k += ranger(g, L) > 0;
    } const F = attente; attente = null; for (const [f, x] of F) ecrire(f, x); console.log(`${k} match(s) rangé(s), dont ${reels} grands (${riches} avec le tableau complet ; ${seuls.length} grands sans archive : ${seuls.map((m) => m.id).join(', ')}), ${F.size} fiche(s)`); process.exit();
  })(); else { const R = path.join(DOSSIER, 'reel', 'equipes'); for (const f of fs.readdirSync(R).filter((x) => x.includes(cle(process.argv[3] ?? '')))) console.log(direFiches({ home: lire(path.join(R, f)).nom, away: '', day: '9999-12-31' }, true).join('\n') || `${f} : un seul match`); }
}
