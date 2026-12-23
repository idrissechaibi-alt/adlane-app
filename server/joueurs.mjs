// JOUEURS (PC) : statistiques par joueur publiées par 365Scores (accès libre, sans clé), pour tous les matchs suivis qui en ont.
//   <adlane-server>/joueurs/matchs.jsonl   une ligne par match fini : joueurs, tirs minute par minute, buts, remplacements, arbitre
//   node joueurs.mjs --historique 2026-08-15   charge les grands matchs finis depuis cette date (1 à 3 requêtes par seconde)
//   node joueurs.mjs --test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ajuster } from './pronos.mjs';

const DIR = path.join(process.env.ADLANE_SERVER_DIR || path.join(os.homedir(), 'adlane-server'), 'joueurs');
export const MATCHS = path.join(DIR, 'matchs.jsonl');
export const GRANDES = { 7: 'Premier League', 11: 'LaLiga', 17: 'Serie A', 25: 'Bundesliga', 35: 'Ligue 1', 572: 'Ligue des champions' };
const B = 'https://webws.365scores.com/web', Q = 'appTypeId=5&langId=1&timezoneName=UTC&userCountryId=-1';
const UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36';
export async function lire365(chemin) {
  const r = await fetch(`${B}/${chemin}${chemin.includes('?') ? '&' : '?'}${Q}`, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json();
}
const num = (v) => { const n = parseFloat(String(v ?? '').replace('%', '')); return Number.isFinite(n) ? n : 0; };
const CLES = { Minutes: 'min', Goals: 'b', Assists: 'pd', 'Total Shots': 't', 'Shots On Target': 'tc', 'Expected Goals': 'xg', 'Expected Goals On Target': 'xgc', 'Expected Assists': 'xa', 'Key Passes': 'pc', 'Big Chances Missed': 'gr', 'Big Chances Created': 'gc', Touches: 'to', 'Passes Into Final Third': 'pt', 'Fouls Made': 'f', 'Was Fouled': 'fs', 'Goalkeeper Saves': 'ar', 'Goals Conceded': 'be', 'Expected Goals Prevented': 'xe', 'Successful Dribbles': 'dr', 'Tackles Won': 'ta', Interceptions: 'in', 'Ball Recovery': 'rb', 'Possession Lost': 'pp' };
/** Fiche compacte d'un match (fini ou en cours) à partir de la réponse complète. */
export function compacter(g) {
  const noms = new Map((g.members ?? []).map((m) => [m.id, m])), ids = [g.homeCompetitor?.id, g.awayCompetitor?.id], cote = (id) => (id === ids[0] ? 0 : 1);
  const joueurs = [g.homeCompetitor, g.awayCompetitor].flatMap((c, e) => (c?.lineups?.members ?? []).filter((m) => m.status === 1 || m.status === 2 || m.stats?.length).map((m) => {
    const n = noms.get(m.id) ?? {}, s = {}; for (const t of m.stats ?? []) if (CLES[t.name]) s[CLES[t.name]] = num(t.value);
    return { id: n.athleteId ?? m.id, nom: n.name ?? '', e, tit: m.status === 1, poste: m.position?.name ?? '', note: m.ranking > 0 ? m.ranking : undefined, ...s };
  }));
  const ath = (id) => noms.get(id)?.athleteId ?? id, ev = (g.events ?? []).map((v) => ({ t: Math.floor(v.gameTime), e: cote(v.competitorId), j: ath(v.playerId), k: v.eventType?.id, n: v.eventType?.name, s: v.eventType?.subTypeName, x: (v.extraPlayers ?? []).map(ath) }));
  return { id: g.id, date: g.startTime, comp: g.competitionId, ligue: g.competitionDisplayName, dom: g.homeCompetitor?.name, ext: g.awayCompetitor?.name, idDom: ids[0], idExt: ids[1], score: [g.homeCompetitor?.score, g.awayCompetitor?.score], minute: g.gameTime, formations: [g.homeCompetitor?.lineups?.formation, g.awayCompetitor?.lineups?.formation], arbitre: g.officials?.[0]?.name, joueurs, ev,
    tirs: (g.chartEvents?.events ?? []).map((v) => ({ t: Math.floor(num(v.time)), e: cote(v.competitorId ?? ids[(v.competitorNum ?? 1) - 1]), j: ath(v.playerId), xg: num(v.xg), xgc: num(v.xgot), r: v.outcome?.name ?? v.type })) };
}
export const lireMatchs = () => { try { return [...new Map(fs.readFileSync(MATCHS, 'utf8').split('\n').flatMap((l) => { try { const m = JSON.parse(l); return [[m.id, m]]; } catch { return []; } })).values()]; } catch { return []; } };
/** Ajoute les grands matchs finis qui manquent encore depuis `depuis`. S'arrête net si la source refuse (403, 429). */
export async function completer(depuis, comps = Object.keys(GRANDES), dire = console.log) {
  fs.mkdirSync(DIR, { recursive: true }); const deja = new Set(lireMatchs().map((m) => m.id)), a = [];
  for (const c of comps) { // résultats du championnat, page par page, du plus récent au plus ancien
    let l = await lire365(`games/results/?competitions=${c}`);
    for (let page = 0; page < 60; page++) {
      for (const g of l.games ?? []) if (g.statusGroup === 4 && String(g.competitionId) === String(c) && g.startTime.slice(0, 10) >= depuis && !deja.has(g.id)) { deja.add(g.id); a.push([g.startTime, g.id]); }
      const suite = l.paging?.previousPage; if (!suite || !l.games?.length || l.games.every((g) => g.startTime.slice(0, 10) < depuis)) break;
      await new Promise((ok) => setTimeout(ok, 300)); l = await lire365(suite.replace(/^\/web\//, ''));
    }
  }
  a.sort((x, y) => x[0].localeCompare(y[0])); for (let i = 0; i < a.length; i++) a[i] = a[i][1];
  let n = 0;
  for (let i = 0; i < a.length; i += 3) {
    const r = await Promise.all([lire365(`game/?gameId=${a[i]}`), ...a.slice(i + 1, i + 3).map((id) => lire365(`game/?gameId=${id}`))].map((p) => p.catch((e) => { if (/HTTP (403|429)/.test(e.message)) throw e; return null; })));
    for (const g of r) if (g?.game) { const c = compacter(g.game); if (c.joueurs.some((j) => j.min)) { fs.appendFileSync(MATCHS, JSON.stringify(c) + '\n'); n++; } }
    await new Promise((ok) => setTimeout(ok, 1000));
  }
  dire(`joueurs : ${n} match(s) ajouté(s) sur ${a.length} trouvé(s)`); return n;
}
// ---------- Lecture du match : l'état à la minute t, avec les joueurs présents sur le terrain
const BUT = 1, ROUGE = 3, CHANGEMENT = 1000, CSC = 'Own Goal', cadre = (x) => x.r === 'Goal' || x.r === 'Saved';
/** Ne regarde que ce qui s'est passé jusqu'à la minute t comprise. */
export function etat(m, t) {
  const ev = m.ev.filter((v) => v.t <= t), tirs = m.tirs.filter((v) => v.t <= t), la = [0, 1].map((e) => new Set(m.joueurs.filter((j) => j.e === e && j.tit).map((j) => j.id)));
  for (const v of ev) { if (v.k === CHANGEMENT) { la[v.e].delete(v.x[0]); la[v.e].add(v.j); } else if (v.k === ROUGE) la[v.e].delete(v.j); }
  const par = (f) => [0, 1].map((e) => f(tirs.filter((x) => x.e === e)));
  return { t, but: [0, 1].map((e) => ev.filter((v) => v.k === BUT && v.e === e).length), rouge: [0, 1].map((e) => ev.filter((v) => v.k === ROUGE && v.e === e).length), xg: par((l) => l.reduce((a, x) => a + x.xg, 0)), tirs: par((l) => l.length), la,
    duJoueur: (id) => { const l = tirs.filter((x) => x.j === id); return { t: l.length, tc: l.filter(cadre).length, xg: l.reduce((a, x) => a + x.xg, 0) }; } };
}
/** Ce que le joueur a fait APRÈS la minute t : buts (hors csc) et tirs cadrés. */
const apres = (m, id, t) => ({ b: m.ev.filter((v) => v.k === BUT && v.s !== CSC && v.j === id && v.t > t).length, tc: m.tirs.filter((x) => x.j === id && x.t > t && cadre(x)).length });

// ---------- Valeur des équipes et des joueurs, apprise match après match (jamais avec un match futur)
const POSTE = { Goalkeeper: [0.001, 0.01], Defender: [0.045, 0.16], Midfielder: [0.11, 0.38], Attacker: [0.33, 0.95] }; // xG et tirs cadrés par 90 min, point de départ
export class Valeurs {
  constructor() { this.J = new Map(); this.E = new Map(); }
  joueur(j) { const [x0, c0] = POSTE[j.poste] ?? POSTE.Midfielder, v = this.J.get(j.id) ?? { min: 0, xg: 0, tc: 0, xa: 0, tit: 0, mt: 0 }, K = 450; return { xg90: ((v.xg + (K / 90) * x0) / (v.min + K)) * 90, tc90: ((v.tc + (K / 90) * c0) / (v.min + K)) * 90, xa90: ((v.xa + (K / 90) * 0.08) / (v.min + K)) * 90, duree: (v.mt + 3 * 75) / (v.tit + 3), min: v.min }; }
  equipe(id) { const v = this.E.get(id) ?? { n: 0, f: 0, c: 0, g: 0 }, K = 5; return { f: (v.f + K * 1.4) / (v.n + K), c: (v.c + K * 1.4) / (v.n + K), g: v.g / (v.n + 10), n: v.n }; }
  apprendre(m) {
    const x = [0, 1].map((e) => m.tirs.filter((s) => s.e === e).reduce((a, s) => a + s.xg, 0)); if (!m.tirs.length) return;
    [m.idDom, m.idExt].forEach((id, e) => { const v = this.E.get(id) ?? { n: 0, f: 0, c: 0, g: 0 }, o = 0.95, gard = m.joueurs.filter((j) => j.e === e).reduce((a, j) => a + (j.xe ?? 0), 0); this.E.set(id, { n: v.n * o + 1, f: v.f * o + x[e], c: v.c * o + x[1 - e], g: v.g * o + gard }); });
    for (const j of m.joueurs) if (j.min > 0) { const v = this.J.get(j.id) ?? { min: 0, xg: 0, tc: 0, xa: 0, tit: 0, mt: 0 }, o = 0.97; this.J.set(j.id, { min: v.min * o + j.min, xg: v.xg * o + (j.xg ?? 0), tc: v.tc * o + (j.tc ?? 0), xa: v.xa * o + (j.xa ?? 0), tit: v.tit * o + (j.tit ? 1 : 0), mt: v.mt * o + (j.tit ? j.min : 0) }); }
  }
}
/** Signaux pour les buts qu'une équipe marquera encore. `joueurs` : ajoute la valeur des joueurs sur le terrain et du gardien. */
export function signaux(m, s, e, V, joueurs = true) {
  const a = V.equipe([m.idDom, m.idExt][e]), d = V.equipe([m.idDom, m.idExt][1 - e]), att = Math.sqrt(a.f * d.c), def = Math.sqrt(d.f * a.c), part = s.t / 95, poids = 90 / (s.t + 45), ecart = Math.max(-2, Math.min(2, s.but[e] - s.but[1 - e]));
  const f = [1, Math.log((96 - s.t) / 90), e ? 0 : 1, ecart, Math.abs(ecart), s.rouge[1 - e] - s.rouge[e], Math.log(a.f / 1.4), Math.log(d.c / 1.4), (s.xg[e] - att * part) * poids, (s.xg[1 - e] - def * part) * poids, (s.tirs[e] - 12.5 * part) * poids * 0.1];
  if (!joueurs) return f;
  const eq = (c) => { const l = m.joueurs.filter((j) => j.e === c && s.la[c].has(j.id)).map((j) => V.joueur(j)); return [l.reduce((x, j) => x + j.xg90, 0), l.reduce((x, j) => x + j.xa90, 0)]; }, [xg, xa] = eq(e);
  return [...f, Math.log((xg + 0.1) / 1.5), Math.log((xa + 0.1) / 1.0), d.g];
}
const TEMPS = [10, 20, 30, 40, 50, 60, 70, 80];
/** Signaux pour ce qu'un joueur fera encore ; `lam` = buts attendus de son équipe. */
export function signauxJoueur(j, s, V, lam) { const v = V.joueur(j), f = s.duJoueur(j.id), poids = 90 / (s.t + 45); return [1, Math.log((96 - s.t) / 90), Math.log(lam), Math.log(v.xg90), Math.log(v.tc90), (f.xg - (v.xg90 * s.t) / 90) * poids, (f.tc - (v.tc90 * s.t) / 90) * poids, (f.t - (2.4 * v.tc90 * s.t) / 90) * poids * 0.3, Math.log(v.duree / 75), j.tit ? 0 : 1, s.t / 90]; }
/** Tous les moments de tous les matchs, dans l'ordre, chaque équipe et joueur évalué avec ses seuls matchs précédents. */
export function exemples(ms) {
  const V = new Valeurs(), l = [];
  for (const [, jour] of Map.groupBy([...ms].filter((m) => m.tirs.length && m.joueurs.filter((j) => j.tit).length === 22).sort((a, b) => a.date.localeCompare(b.date)), (m) => m.date.slice(0, 10))) {
    for (const m of jour) for (const t of TEMPS) {
      const s = etat(m, t), fin = etat(m, 200).but;
      l.push({ m, s, eq: [0, 1].map((e) => ({ sans: signaux(m, s, e, V, false), avec: signaux(m, s, e, V), y: fin[e] - s.but[e], n: V.equipe([m.idDom, m.idExt][e]).n })), jo: m.joueurs.filter((j) => s.la[j.e].has(j.id) && j.poste !== 'Goalkeeper').map((j) => ({ j, f: signauxJoueur(j, s, V, 1), ...apres(m, j.id, t) })) });
    }
    for (const m of jour) V.apprendre(m);
  }
  return { l, V };
}
const point = (f, w) => Math.exp(Math.max(-8, Math.min(5, f.reduce((a, v, i) => a + v * w[i], 0))));
export function apprendre(l) {
  const eq = l.flatMap((x) => x.eq), poids = {}; for (const k of ['sans', 'avec']) poids[k] = ajuster(eq.map((x) => x[k]), eq.map((x) => x.y), { l2: 5 });
  const jo = l.filter((x) => x.s.t % 20 === 0).flatMap((x) => { const lam = x.eq.map((q) => Math.log(point(q.avec, poids.avec))); return x.jo.map((q) => ({ ...q, f: q.f.map((v, i) => (i === 2 ? lam[q.j.e] : v)) })); });
  for (const k of ['b', 'tc']) poids[k] = ajuster(jo.map((x) => x.f), jo.map((x) => x[k]), { l2: 5 });
  return poids;
}
export const butsAttendus = (f, w) => point(f, w);
// ---------- En direct
/** Modèle appris sur tous les matchs enregistrés ; null tant qu'il n'y en a pas assez. */
export function modele(ms = lireMatchs()) { const { l, V } = exemples(ms), bons = l.filter((x) => x.eq.every((q) => q.n >= 3)); return bons.length < 2000 ? null : { V, w: apprendre(bons), n: ms.length }; }
/** Grands matchs en cours chez 365Scores : [{ id, dom, ext }]. */
export const enCours = async () => ((await lire365('games/current/?sports=1')).games ?? []).filter((g) => GRANDES[g.competitionId] && g.statusGroup === 3).map((g) => ({ id: g.id, dom: g.homeCompetitor.name, ext: g.awayCompetitor.name }));
/** Lecture d'un grand match en direct, gardée sur le PC une fois par minute de jeu. */
const gardes = new Map();
export async function lireMatch(id) {
  const m = compacter((await lire365(`game/?gameId=${id}`)).game);
  if (gardes.get(id) !== m.minute) { gardes.set(id, m.minute); const d = path.join(DIR, 'direct'); fs.mkdirSync(d, { recursive: true }); fs.appendFileSync(path.join(d, `${m.date.slice(0, 10)}.jsonl`), JSON.stringify({ at: new Date().toISOString(), ...m }) + '\n'); }
  return m;
}
const auMoinsUn = (l) => 1 - Math.exp(-l);
/** Buts encore attendus de chaque équipe et, pour chaque joueur de champ présent, chances de marquer et de cadrer encore. */
export function lecture(m, M, t = m.minute) {
  if (!M || !(t >= 5 && t <= 88) || m.joueurs.filter((j) => j.tit).length !== 22 || !m.tirs.length) return null;
  const s = etat(m, t), lam = [0, 1].map((e) => point(signaux(m, s, e, M.V), M.w.avec));
  const joueurs = m.joueurs.filter((j) => s.la[j.e].has(j.id) && j.poste !== 'Goalkeeper').map((j) => { const f = signauxJoueur(j, s, M.V, lam[j.e]), d = s.duJoueur(j.id); return { id: j.id, nom: j.nom, e: j.e, min: M.V.joueur(j).min, buts: butsDe(m, j.id, t), tirs: d.t, tc: d.tc, xg: +d.xg.toFixed(2), but: auMoinsUn(point(f, M.w.b)), cadre: auMoinsUn(point(f, M.w.tc)) }; });
  return { minute: t, lam, joueurs, sortis: m.ev.filter((v) => v.k === CHANGEMENT && v.t <= t).map((v) => m.joueurs.find((j) => j.id === v.x[0])).filter((j) => j && M.V.joueur(j).xg90 >= 0.3).map((j) => ({ nom: j.nom, e: j.e })) };
}
/** Ce que Claude lit sur les joueurs d'un grand match. */
export function raconter(l) {
  const eq = (e) => l.joueurs.filter((j) => j.e === e).sort((a, b) => b.but - a.but).slice(0, 4).map((j) => `${j.nom} (${j.tirs} tir(s), ${j.tc} cadré(s), xG ${j.xg} ; chance de marquer encore ${Math.round(100 * j.but)} %)`).join(', ');
  return `Joueurs dangereux sur le terrain, domicile : ${eq(0)}\nextérieur : ${eq(1)}${l.sortis.length ? `\nAttaquants importants déjà sortis : ${l.sortis.map((j) => `${j.nom} (${j.e ? 'extérieur' : 'domicile'})`).join(', ')}` : ''}\nButs encore attendus d'après les joueurs : ${l.lam[0].toFixed(2)} - ${l.lam[1].toFixed(2)}`;
}
const butsDe = (m, id, t = 200) => m.ev.filter((v) => v.k === BUT && v.s !== CSC && v.j === id && v.t <= t).length;
/** Buts du joueur sur tout le match fini (hors csc) ; null si le match ou le joueur manque. */
export const butsFinal = (m, id) => (m?.joueurs.some((j) => j.id === id && j.min > 0) ? butsDe(m, id) : null);
/** Tirs cadrés du joueur sur tout le match fini ; null si le match ou le joueur manque. */
export const cadresFinal = (m, id) => (m?.joueurs.some((j) => j.id === id && j.min > 0) ? m.tirs.filter((x) => x.j === id && cadre(x)).length : null);

function test() {
  const J = (e, tit, id, poste = 'Attacker') => ({ id, nom: `J${id}`, e, tit, poste, min: 90, xg: 0.3, tc: 1 });
  const m = { id: 1, date: '2026-12-20', idDom: 10, idExt: 20, minute: 50, joueurs: [...Array.from({ length: 11 }, (_, i) => J(0, true, i + 1)), ...Array.from({ length: 11 }, (_, i) => J(1, true, i + 21)), J(0, false, 12)],
    ev: [{ t: 10, e: 0, j: 1, k: 1 }, { t: 30, e: 1, j: 21, k: 3 }, { t: 46, e: 0, j: 12, k: 1000, x: [2] }, { t: 70, e: 1, j: 3, k: 1, s: 'Own Goal' }],
    tirs: [{ t: 10, e: 0, j: 1, xg: 0.4, r: 'Goal' }, { t: 60, e: 0, j: 1, xg: 0.1, r: 'Saved' }, { t: 61, e: 0, j: 1, xg: 0.1, r: 'Missed' }] };
  const s = etat(m, 50);
  assert.deepEqual([s.but, s.rouge, s.tirs, s.la[0].has(12), s.la[0].has(2), s.la[1].has(21)], [[1, 0], [0, 1], [1, 0], true, false, false]);
  assert.deepEqual([etat(m, 45).la[0].has(2), etat(m, 90).but], [true, [1, 1]]); // rien de ce qui suit la minute n'est vu
  assert.deepEqual([apres(m, 1, 50), apres(m, 3, 50)], [{ b: 0, tc: 1 }, { b: 0, tc: 0 }]); // un csc n'est pas un but du joueur
  assert.deepEqual([cadresFinal(m, 1), cadresFinal(m, 99), cadresFinal(undefined, 1)], [2, null, null]);
  assert.deepEqual([butsFinal(m, 1), butsFinal(m, 3), butsFinal(undefined, 1)], [1, 0, null]);
  const V = new Valeurs(), avant = V.joueur(m.joueurs[0]).xg90; for (let i = 0; i < 30; i++) V.apprendre({ ...m, joueurs: m.joueurs.map((j) => ({ ...j, xg: j.id === 1 ? 0.9 : 0 })) });
  assert.ok(V.joueur(m.joueurs[0]).xg90 > avant && V.joueur(m.joueurs[1]).xg90 < avant);
  assert.equal(modele([m]), null); assert.equal(lecture(m, null), null);
  console.log('tests bons');
}
const lance = path.basename(process.argv[1] ?? '') === 'joueurs.mjs' ? process.argv[2] : null;
if (lance === '--historique') await completer(process.argv[3] ?? '2026-08-15');
else if (lance === '--test') test();
