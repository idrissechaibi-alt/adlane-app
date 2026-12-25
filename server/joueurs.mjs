// JOUEURS (PC) : statistiques par joueur publiées par 365Scores (accès libre, sans clé), pour tous les matchs suivis qui en ont.
//   <adlane-server>/joueurs/matchs.jsonl   une ligne par match fini : joueurs, tirs minute par minute, buts, remplacements, arbitre
//   node joueurs.mjs --historique 2026-08-15   charge les grands matchs finis depuis cette date (1 à 3 requêtes par seconde)
//   node joueurs.mjs --enrichir   relit les fiches enregistrées avant l'ajout des centres, passes, dribbles et statistiques d'équipe
//   node joueurs.mjs --test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { completerFil, direRecent, lireFil, lireLiveScore, recent } from './fil.mjs';
import { lireOfficiel } from './officiels.mjs';
import { corriger, FICHIER as TOUT, Habitudes, reunir, signauxDirect } from './tout.mjs';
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
const CLES = { Minutes: 'min', Goals: 'b', Assists: 'pd', 'Total Shots': 't', 'Shots On Target': 'tc', 'Expected Goals': 'xg', 'Expected Goals On Target': 'xgc', 'Expected Assists': 'xa', 'Key Passes': 'pc', 'Big Chances Missed': 'gr', 'Big Chances Created': 'gc', Touches: 'to', 'Passes Into Final Third': 'pt', 'Fouls Made': 'f', 'Was Fouled': 'fs', 'Goalkeeper Saves': 'ar', 'Goals Conceded': 'be', 'Expected Goals Prevented': 'xe', 'Successful Dribbles': 'dr', 'Tackles Won': 'ta', Interceptions: 'in', 'Ball Recovery': 'rb', 'Possession Lost': 'pp', 'Passes Completed': 'pa', 'Crosses Completed': 'ce', 'Long Passes Completed': 'lg', 'Ground Duels Won': 'ds', 'Aerial Duels Won': 'da', 'Was Dribbled Past': 'dp', 'Final Third Possession Won': 'rh', 'Shots Blocked': 'tb', Offsides: 'hj', Clearances: 'dg', 'Penalty Won': 'pg', 'Shots Off Target': 'tn', Blocks: 'bl', 'Hit Woodwork': 'po', 'Error Led To Shot': 'et', 'Error Led To Goal': 'eb', 'Big Chances Scored': 'gm', 'Backward Passes': 'ba', 'High Claims': 'sa', Punches: 'dp2', 'Played Sweeper': 'so', 'Expected Goals On Target Conceded': 'xs' };
// « 6/8 (75%) » : réussis dans la clé, tentés dans la clé suivie de T (centres ce/ceT, dribbles dr/drT, passes pa/paT, duels ds/dsT).
const tentes = (v) => { const m = /^\d+\/(\d+)/.exec(String(v ?? '')); return m ? Number(m[1]) : null; };
/** Tir pris dans la surface : position en % du terrain. */
const SURFACE = (v) => v.side >= 84.3 && v.line >= 20 && v.line <= 80;
/** Fiche compacte d'un match (fini ou en cours) à partir de la réponse complète. */
export function compacter(g, stats = null) {
  const noms = new Map((g.members ?? []).map((m) => [m.id, m])), ids = [g.homeCompetitor?.id, g.awayCompetitor?.id], cote = (id) => (id === ids[0] ? 0 : 1);
  const joueurs = [g.homeCompetitor, g.awayCompetitor].flatMap((c, e) => (c?.lineups?.members ?? []).filter((m) => m.status === 1 || m.status === 2 || m.stats?.length).map((m) => {
    const n = noms.get(m.id) ?? {}, s = {}; for (const t of m.stats ?? []) if (CLES[t.name]) { const k = CLES[t.name], n2 = tentes(t.value); s[k] = num(t.value); if (n2 != null) s[k + 'T'] = n2; }
    return { id: n.athleteId ?? m.id, nom: n.name ?? '', e, tit: m.status === 1, poste: m.position?.name ?? '', note: m.ranking > 0 ? m.ranking : undefined, ...s };
  }));
  const ath = (id) => noms.get(id)?.athleteId ?? id, ev = (g.events ?? []).map((v) => ({ t: Math.floor(v.gameTime), e: cote(v.competitorId), j: ath(v.playerId), k: v.eventType?.id, n: v.eventType?.name, s: v.eventType?.subTypeName, x: (v.extraPlayers ?? []).map(ath) }));
  const equipe = stats && Object.fromEntries([...Map.groupBy(stats, (x) => x.name)].map(([k, l]) => [k, ids.map((id) => num(l.find((x) => x.competitorId === id)?.value))]));
  return { v: 2, ...(equipe ? { equipe } : {}), id: g.id, date: g.startTime, comp: g.competitionId, ligue: g.competitionDisplayName, dom: g.homeCompetitor?.name, ext: g.awayCompetitor?.name, idDom: ids[0], idExt: ids[1], score: [g.homeCompetitor?.score, g.awayCompetitor?.score], minute: g.gameTime, formations: [g.homeCompetitor?.lineups?.formation, g.awayCompetitor?.lineups?.formation], arbitre: g.officials?.[0]?.name, jeu: g.actualPlayTime?.actualTime?.name?.match(/[\d:]+$/)?.[0], joueurs, ev,
    tirs: (g.chartEvents?.events ?? []).map((v) => ({ t: Math.floor(num(v.time)), e: cote(v.competitorId ?? ids[(v.competitorNum ?? 1) - 1]), j: ath(v.playerId), xg: num(v.xg), xgc: num(v.xgot), r: v.outcome?.name ?? v.type, p: [num(v.side), num(v.line)], c: v.bodyPart, ...(SURFACE(v) ? { s: 1 } : {}) })) };
}
export const lireMatchs = () => { try { return [...new Map(fs.readFileSync(MATCHS, 'utf8').split('\n').flatMap((l) => { try { const m = JSON.parse(l); return [[m.id, m]]; } catch { return []; } })).values()]; } catch { return []; } };
/** Fiches complètes (joueurs + statistiques d'équipe), 3 matchs par seconde au plus. S'arrête net si la source refuse (403, 429). */
async function charger(ids) {
  let n = 0; fs.mkdirSync(DIR, { recursive: true });
  for (let i = 0; i < ids.length; i += 3) {
    const r = await Promise.all(ids.slice(i, i + 3).map((id) => Promise.all([lire365(`game/?gameId=${id}`), lire365(`game/stats/?games=${id}`)]).catch((e) => { if (/HTTP (403|429)/.test(e.message)) throw e; return null; })));
    for (const x of r) if (x?.[0].game) { const c = compacter(x[0].game, x[1].statistics ?? []); if (c.joueurs.some((j) => j.min)) { fs.appendFileSync(MATCHS, JSON.stringify(c) + '\n'); n++; } }
    await new Promise((ok) => setTimeout(ok, 1000));
  }
  return n;
}
/** Ajoute les grands matchs finis qui manquent encore depuis `depuis`. */
export async function completer(depuis, comps = Object.keys(GRANDES), dire = console.log) {
  const deja = new Set(lireMatchs().map((m) => m.id)), a = [];
  for (const c of comps) { // résultats du championnat, page par page, du plus récent au plus ancien
    let l = await lire365(`games/results/?competitions=${c}`);
    for (let page = 0; page < 60; page++) {
      for (const g of l.games ?? []) if (g.statusGroup === 4 && String(g.competitionId) === String(c) && g.startTime.slice(0, 10) >= depuis && !deja.has(g.id)) { deja.add(g.id); a.push([g.startTime, g.id]); }
      const suite = l.paging?.previousPage; if (!suite || !l.games?.length || l.games.every((g) => g.startTime.slice(0, 10) < depuis)) break;
      await new Promise((ok) => setTimeout(ok, 300)); l = await lire365(suite.replace(/^\/web\//, ''));
    }
  }
  const n = await charger(a.sort((x, y) => x[0].localeCompare(y[0])).map((x) => x[1]));
  if (n) await completerFil(lireMatchs()).catch((e) => dire(`fil des matchs : ${e.message}`));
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
// ---------- Tendances des équipes et situations passées semblables (toutes les grandes compétitions)
const somme = (m, e, k) => m.joueurs.reduce((a, j) => a + (j.e === e ? (j[k] ?? 0) : 0), 0);
/** Moyennes des 10 derniers matchs de l'équipe, avant ce match ; null sous 4 matchs. */
export function tendances(ms, id) {
  const l = ms.filter((m) => m.v === 2 && (m.idDom === id || m.idExt === id)).sort((a, b) => a.date.localeCompare(b.date)).slice(-10); if (l.length < 4) return null;
  const c = l.map((m) => ({ m, e: m.idDom === id ? 0 : 1 })), moy = (f) => { const v = c.map(f).filter(Number.isFinite); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; }, xg = (m, e, de = 0) => m.tirs.filter((t) => t.e === e && t.t >= de).reduce((a, t) => a + t.xg, 0);
  const a60 = (signe) => { const g = c.map((x) => ({ ...x, s: etat(x.m, 60).but })).filter((x) => Math.sign(x.s[x.e] - x.s[1 - x.e]) === signe); return { n: g.length, pour: g.reduce((t, x) => t + x.m.score[x.e] - x.s[x.e], 0), contre: g.reduce((t, x) => t + x.m.score[1 - x.e] - x.s[1 - x.e], 0) }; };
  return { n: l.length, forme: c.slice(-5).map(({ m, e }) => 'DNV'[Math.sign(m.score[e] - m.score[1 - e]) + 1]).join(''), buts: moy(({ m, e }) => m.score[e]), encaisses: moy(({ m, e }) => m.score[1 - e]), xg: moy(({ m, e }) => xg(m, e)), xgContre: moy(({ m, e }) => xg(m, 1 - e)), fin: moy(({ m, e }) => xg(m, e, 70)), finContre: moy(({ m, e }) => xg(m, 1 - e, 70)),
    surface: moy(({ m, e }) => m.tirs.filter((t) => t.e === e && t.s).length), centres: moy(({ m, e }) => somme(m, e, 'ce')), dribbles: moy(({ m, e }) => somme(m, e, 'dr')), tiers: moy(({ m, e }) => somme(m, e, 'pt')), corners: moy(({ m, e }) => m.equipe?.Corners?.[e]), cornersContre: moy(({ m, e }) => m.equipe?.Corners?.[1 - e]), jaunes: moy(({ m, e }) => m.equipe?.['Yellow Cards']?.[e]), menant: a60(1), menee: a60(-1) };
}
const direTendance = (nom, t) => `${nom}, ${t.n} derniers matchs : forme ${t.forme}, buts ${t.buts.toFixed(1)} pour ${t.encaisses.toFixed(1)} contre, xG ${t.xg.toFixed(1)}-${t.xgContre.toFixed(1)} (dont après la 70e ${t.fin.toFixed(2)}-${t.finContre.toFixed(2)}), tirs dans la surface ${t.surface.toFixed(1)}, centres réussis ${t.centres.toFixed(1)}, dribbles réussis ${t.dribbles.toFixed(1)}, passes dernier tiers ${t.tiers.toFixed(0)}${t.corners == null ? '' : `, corners ${t.corners.toFixed(1)}-${t.cornersContre.toFixed(1)}, jaunes ${t.jaunes.toFixed(1)}`}${[['menant', 'devant'], ['menee', 'menée']].map(([k, mot]) => (t[k].n >= 2 ? ` ; ${mot} à la 60e (${t[k].n} fois) : ${t[k].pour} but(s) marqué(s) ensuite, ${t[k].contre} encaissé(s)` : '')).join('')}`;
/** Position d'une situation parmi toutes les autres : minute, score, xG, tirs, niveau, joueurs, rouges. */
const situation = (s, d, e) => [s.t / 8, (s.but[0] - s.but[1]) * 1.5, (s.but[0] + s.but[1]) * 0.6, ...[d, e].flatMap((f) => [f[8] * 1.2, f[10] * 1.2, f[6] * 2.5, f[7] * 2.5, f[11] * 2]), (s.rouge[1] - s.rouge[0]) * 4];
/** Les `k` situations les plus semblables et ce qui a suivi. */
export function semblables(base, ici, k = 300) {
  const h = base.map((b) => { let q = 0; for (let i = 0; i < ici.length; i++) q += (ici[i] - b.d[i]) ** 2; return [q, b]; }).sort((a, b) => a[0] - b[0]).slice(0, k).map((x) => x[1]); if (h.length < k) return null;
  const part = (f) => h.filter(f).length / h.length; return { n: k, but: part((b) => b.y[0] + b.y[1] > 0), deux: part((b) => b.y[0] + b.y[1] > 1), dom: part((b) => b.y[0] > 0), ext: part((b) => b.y[1] > 0), v: part((b) => b.ecart > 0), nul: part((b) => !b.ecart) };
}
export const baseDe = (l) => l.filter((x) => x.eq.every((q) => q.n >= 3)).map((x) => ({ m: x.m.id, jour: x.m.date.slice(0, 10), d: situation(x.s, x.eq[0].avec, x.eq[1].avec), y: x.eq.map((q) => q.y), ecart: x.m.score[0] - x.m.score[1] }));

/** Cartons jaunes habituels des deux équipes (reçus et provoqués) et de l'arbitre : rend, pour un match à venir, le log du total attendu
 *  par rapport à un grand match moyen. Seule tendance d'équipe confirmée sur des matchs jamais vus (étude du 23/12). */
export function tendanceCartons(ms) {
  const T = new Map(), A = new Map(), X = [], Y = []; let s = 0, n = 0;
  const f = (m) => { const mo = n ? s / n : 4, v = (id, k) => { const t = T.get(id); return Math.log(((t?.[k] ?? 0) + 3 * mo) / ((t?.n ?? 0) + 6) / (mo / 2)); }, a = A.get(m.arbitre); return [1, v(m.idDom, 'p') + v(m.idExt, 'p'), v(m.idDom, 'c') + v(m.idExt, 'c'), Math.log(((a?.s ?? 0) + 8 * mo) / ((a?.n ?? 0) + 8) / mo)]; };
  for (const [, jour] of Map.groupBy(ms.filter((m) => m.equipe?.['Yellow Cards']).sort((a, b) => a.date.localeCompare(b.date)), (m) => m.date.slice(0, 10))) {
    for (const m of jour) if (Math.min(T.get(m.idDom)?.n ?? 0, T.get(m.idExt)?.n ?? 0) >= 3) { X.push(f(m)); Y.push(m.equipe['Yellow Cards'][0] + m.equipe['Yellow Cards'][1]); }
    for (const m of jour) { const j = m.equipe['Yellow Cards'], t = j[0] + j[1]; n++; s += t; if (m.arbitre) { const a = A.get(m.arbitre) ?? { n: 0, s: 0 }; A.set(m.arbitre, { n: a.n + 1, s: a.s + t }); } [m.idDom, m.idExt].forEach((id, e) => { const o = T.get(id) ?? { n: 0, p: 0, c: 0 }; T.set(id, { n: o.n * 0.95 + 1, p: o.p * 0.95 + j[e], c: o.c * 0.95 + j[1 - e] }); }); }
  }
  if (X.length < 200) return () => null;
  const w = ajuster(X, Y, { l2: 5 }); return (m) => { const g = f(m); return w[1] * g[1] + w[2] * g[2] + w[3] * g[3]; };
}

// ---------- En direct
/** Modèle appris sur tous les matchs enregistrés ; null tant qu'il n'y en a pas assez. */
export function modele(ms = lireMatchs()) { const { l, V } = exemples(ms), bons = l.filter((x) => x.eq.every((q) => q.n >= 3)); return bons.length < 2000 ? null : { V, w: apprendre(bons), n: ms.length, ms, base: baseDe(l), cartons: tendanceCartons(ms), ...toutesStats(ms) }; }
/** Habitudes des équipes et joueurs, et correction par toutes les statistiques (tout.mjs) si elle s'est montrée plus juste. */
function toutesStats(ms) { let T = null; try { const x = JSON.parse(fs.readFileSync(TOUT, 'utf8')); if (x.adopte) T = x.T; } catch { /* pas encore de recherche */ } if (!T) return { T }; const H = new Habitudes(); for (const m of [...ms].sort((a, b) => a.date.localeCompare(b.date))) H.apprendre(m); return { T, H }; }
/** Matchs en cours chez 365Scores : [{ id, dom, ext, minute, grand }]. */
export const enCours = async () => ((await lire365('games/current/?sports=1')).games ?? []).filter((g) => g.statusGroup === 3).map((g) => ({ id: g.id, dom: g.homeCompetitor.name, ext: g.awayCompetitor.name, minute: g.gameTime > 0 ? g.gameTime : null, grand: !!GRANDES[g.competitionId] }));
/** Relevés du match en cours (un toutes les 30 s environ), pour mesurer les variations. */
const suivis = new Map();
const pauses = { espn: 0, livescore: 0, officiel: 0 };
/** Ce qui a changé depuis le relevé précédent : tout est gardé sur le PC sans recopier 40 joueurs toutes les 30 s. */
export function changements(a, b) {
  if (!a) return b; const pareil = (x, y) => JSON.stringify(x) === JSON.stringify(y), J = new Map(a.joueurs.map((j) => [j.id, j])), r = { id: b.id, minute: b.minute };
  for (const k in b) if (k !== 'joueurs' && !pareil(a[k], b[k])) r[k] = b[k];
  const j = b.joueurs.filter((x) => !pareil(J.get(x.id), x)); if (j.length) r.joueurs = j;
  return r;
}
/** Un match en direct : joueurs, équipes et tirs (365Scores), actions et statistiques (ESPN, LiveScore, site officiel). Chaque source ne répond que si elle suit ce match. */
export async function lireMatch(id) {
  const [g, st] = await Promise.all([lire365(`game/?gameId=${id}`), lire365(`game/stats/?games=${id}`).catch((e) => { if (/HTTP (403|429)/.test(e.message)) throw e; return null; })]);
  const m = compacter(g.game, st?.statistics ?? null), h = suivis.get(id) ?? [];
  // Une source qui refuse est laissée tranquille 30 min ; les autres continuent.
  await Promise.all([['espn', lireFil], ['livescore', lireLiveScore], ['officiel', lireOfficiel]].map(async ([k, lire]) => { if (Date.now() >= pauses[k]) m[k] = await lire(m).catch((e) => { if (/HTTP (403|429)/.test(e.message)) pauses[k] = Date.now() + 1_800_000; return null; }); }));
  if (!GRANDES[m.comp]) return m; // le tableau garde déjà tout ; la mémoire des 10 dernières minutes ne sert qu'aux grands matchs
  const d = path.join(DIR, 'direct'); fs.mkdirSync(d, { recursive: true }); fs.appendFileSync(path.join(d, `${m.date.slice(0, 10)}.jsonl`), JSON.stringify({ at: new Date().toISOString(), ...changements(h.at(-1), m) }) + '\n');
  m.avant = h.findLast((r) => m.minute - r.minute >= 9 && m.minute - r.minute <= 13) ?? null;
  suivis.set(id, [...h.filter((r) => m.minute - r.minute <= 15), { ...m, avant: null }]);
  return m;
}
const VAR_EQUIPE = { 'Expected Goals': 'xG', 'Total Shots': 'tirs', 'Shots Inside The Box': 'tirs dans la surface', 'Big Chances Created': 'grosses occasions', Corners: 'corners', Attacks: 'attaques', 'Passes Into Final Third': 'passes dernier tiers', 'Crosses Completed': 'centres réussis', 'Successful Dribbles': 'dribbles', 'Final Third Possession Won': 'ballons gagnés haut', Fouls: 'fautes' };
const VAR_JOUEUR = { t: 'tir(s)', xg: 'xG', pc: 'passe(s) clé(s)', dr: 'dribble(s)', ce: 'centre(s)', pt: 'passe(s) dernier tiers', to: 'touches' };
/** Variation des 10 dernières minutes, équipe par équipe et pour les joueurs les plus actifs. */
export function variations(m) {
  const a = m.avant, arr = (v) => Math.round(v * 100) / 100, r = [];
  if (a?.equipe && m.equipe) { const l = Object.entries(VAR_EQUIPE).flatMap(([k, nom]) => { const x = m.equipe[k], y = a.equipe[k]; if (!x || !y) return []; const v = [arr(x[0] - y[0]), arr(x[1] - y[1])]; return v[0] < 0 || v[1] < 0 || !(v[0] + v[1]) ? [] : [`${nom} ${v[0]}-${v[1]}`]; }); if (l.length) r.push(`Depuis ${m.minute - a.minute} minutes (domicile-extérieur) : ${l.join(', ')}`); }
  if (a) { const J = new Map(a.joueurs.map((j) => [j.id, j])), l = m.joueurs.flatMap((j) => { const y = J.get(j.id); if (!y || j.poste === 'Goalkeeper') return []; const v = Object.keys(VAR_JOUEUR).map((k) => [k, arr((j[k] ?? 0) - (y[k] ?? 0))]).filter(([, n]) => n > 0), o = Object.fromEntries(v); return [{ n: (o.t ?? 0) * 3 + (o.xg ?? 0) * 10 + (o.pc ?? 0) * 2 + (o.dr ?? 0) + (o.ce ?? 0) + (o.pt ?? 0) * 0.3, t: `${j.nom} (${j.e ? 'extérieur' : 'domicile'}) ${v.map(([k, n]) => `+${n} ${VAR_JOUEUR[k]}`).join(', ')}` }]; }).filter((x) => x.n >= 2).sort((x, y) => y.n - x.n).slice(0, 5); if (l.length) r.push(`Joueurs les plus actifs sur cette période : ${l.map((x) => x.t).join(' ; ')}`); }
  const f = m.espn?.fil?.length ? direRecent(recent(m.espn.fil, m.minute)) : ''; if (f) r.push(`Actions des 10 dernières minutes : ${f}`);
  return r;
}
const auMoinsUn = (l) => 1 - Math.exp(-l);
/** Buts encore attendus de chaque équipe et, pour chaque joueur de champ présent, chances de marquer et de cadrer encore. */
export function lecture(m, M, t = m.minute) {
  if (!M || !(t >= 5 && t <= 88) || m.joueurs.filter((j) => j.tit).length !== 22 || !m.tirs.length) return null;
  const s = etat(m, t), sig = [0, 1].map((e) => signaux(m, s, e, M.V)), lam = sig.map((f, e) => point(f, M.w.avec) * (M.T ? Math.exp(corriger({ ...M.H.signaux(m, s.la, e), ...signauxDirect(m, m.espn?.fil, { ici: reunir(m), avant: m.avant && reunir(m.avant) }, t, e) }, M.T)) : 1));
  const joueurs = m.joueurs.filter((j) => s.la[j.e].has(j.id) && j.poste !== 'Goalkeeper').map((j) => { const f = signauxJoueur(j, s, M.V, lam[j.e]), d = s.duJoueur(j.id); return { id: j.id, nom: j.nom, e: j.e, min: M.V.joueur(j).min, buts: butsDe(m, j.id, t), tirs: d.t, tc: d.tc, xg: +d.xg.toFixed(2), fait: { surface: m.tirs.filter((x) => x.j === j.id && x.s && x.t <= t).length, centres: [j.ce ?? 0, j.ceT ?? 0], dribbles: [j.dr ?? 0, j.drT ?? 0], passes: [j.pa ?? 0, j.paT ?? 0], cles: j.pc ?? 0, tiers: j.pt ?? 0, touches: j.to ?? 0 }, but: auMoinsUn(point(f, M.w.b)), cadre: auMoinsUn(point(f, M.w.tc)) }; });
  return { minute: t, lam, variations: variations(m), cartons: M.cartons?.(m) ?? null, noms: [m.dom, m.ext], tendances: [m.idDom, m.idExt].map((id) => tendances(M.ms ?? [], id)), semblables: M.base ? semblables(M.base, situation(s, ...sig)) : null, joueurs, sortis: m.ev.filter((v) => v.k === CHANGEMENT && v.t <= t).map((v) => m.joueurs.find((j) => j.id === v.x[0])).filter((j) => j && M.V.joueur(j).xg90 >= 0.3).map((j) => ({ nom: j.nom, e: j.e })) };
}
/** Ce que Claude lit sur les joueurs d'un grand match. */
export function raconter(l) {
  const pc = (x) => `${Math.round(100 * x)} %`, f = (j) => [j.fait.surface && `${j.fait.surface} dans la surface`, j.fait.centres[1] && `centres ${j.fait.centres.join('/')}`, j.fait.dribbles[1] && `dribbles ${j.fait.dribbles.join('/')}`, j.fait.cles && `${j.fait.cles} passe(s) clé(s)`, j.fait.tiers && `${j.fait.tiers} passes dernier tiers`, j.fait.touches && `${j.fait.touches} touches`].filter(Boolean).join(', ');
  const eq = (e) => l.joueurs.filter((j) => j.e === e).sort((a, b) => b.but - a.but).slice(0, 4).map((j) => `${j.nom} (${j.tirs} tir(s), ${j.tc} cadré(s), xG ${j.xg}${f(j) ? `, ${f(j)}` : ''} ; marque encore ${pc(j.but)})`).join(' ; '), z = l.semblables;
  return [`Joueurs dangereux sur le terrain, domicile : ${eq(0)}`, `extérieur : ${eq(1)}`, l.sortis.length && `Attaquants importants déjà sortis : ${l.sortis.map((j) => `${j.nom} (${j.e ? 'extérieur' : 'domicile'})`).join(', ')}`, ...l.tendances.map((t, e) => t && direTendance(l.noms[e], t)),
    z && `Les ${z.n} situations passées les plus semblables (minute, score, xG, niveau des équipes) : encore un but ${pc(z.but)}, encore deux ${pc(z.deux)}, le domicile marque ${pc(z.dom)}, l'extérieur ${pc(z.ext)} ; fin : domicile ${pc(z.v)}, nul ${pc(z.nul)}, extérieur ${pc(1 - z.v - z.nul)}`,
    ...(l.variations ?? []),
    `Buts encore attendus d'après les joueurs : ${l.lam[0].toFixed(2)} - ${l.lam[1].toFixed(2)}`].filter(Boolean).join('\n');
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
  const m2 = { ...m, v: 2, score: [1, 1], equipe: { Corners: [6, 2], 'Yellow Cards': [1, 3] } }, t = tendances(Array(5).fill(m2), 10); assert.deepEqual([t.forme, t.buts, t.corners, t.menant], ['NNNNN', 1, 6, { n: 5, pour: 0, contre: 5 }]); assert.equal(tendances([m2], 10), null);
  const bs = Array.from({ length: 10 }, (_, i) => ({ d: [i], y: [i < 3 ? 1 : 0, 0], ecart: i < 3 ? 1 : 0 })); assert.deepEqual([semblables(bs, [0], 3).dom, semblables(bs, [9], 3).dom, semblables(bs, [0], 11)], [1, 0, null]);
  const cj = (id, d, a, j) => ({ date: `2026-01-${String(10 + d)}`, idDom: id, idExt: 5, arbitre: a, equipe: { 'Yellow Cards': [j, 1] } }); assert.equal(tendanceCartons([cj(1, 1, 'A', 2)])({}), null);
  const tj = tendanceCartons(Array.from({ length: 600 }, (_, i) => cj(1 + (i % 2), Math.floor(i / 30), `A${i % 2}`, i % 2 ? 5 : 1))); assert.ok(tj({ idDom: 2, idExt: 5, arbitre: 'A1' }) > tj({ idDom: 1, idExt: 5, arbitre: 'A0' }));
  const av = { ...m, minute: 40, equipe: { Corners: [1, 1] }, joueurs: m.joueurs.map((j) => ({ ...j, t: 0 })) }, ap = { ...m, minute: 50, equipe: { Corners: [4, 1] }, joueurs: m.joueurs.map((j) => ({ ...j, t: j.id === 1 ? 2 : 0 })), avant: av };
  assert.match(variations(ap)[0], /10 minutes.*corners 3-0/); assert.match(variations(ap)[1], /\+2 tir/); assert.deepEqual(variations({ ...m, avant: null }), []);
  assert.deepEqual(changements(av, { ...ap, avant: undefined }).joueurs.map((j) => j.id), [1]);
  assert.equal(modele([m]), null); assert.equal(lecture(m, null), null);
  console.log('tests bons');
}
const lance = path.basename(process.argv[1] ?? '') === 'joueurs.mjs' ? process.argv[2] : null;
if (lance === '--historique') await completer(process.argv[3] ?? '2026-08-15');
else if (lance === '--fil') console.log(`${await completerFil(lireMatchs())} fil(s) ajouté(s)`);
else if (lance === '--enrichir') { const ids = lireMatchs().filter((m) => m.v !== 2).map((m) => m.id); console.log(`${await charger(ids)} fiche(s) complétée(s) sur ${ids.length}`); } // anciennes fiches sans centres, passes, dribbles
else if (lance === '--test') test();
