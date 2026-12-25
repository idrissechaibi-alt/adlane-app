// SITES OFFICIELS (PC) : statistiques publiées par la Premier League (environ 280 par équipe) et l'UEFA (jusqu'à 430), accès libre, sans clé.
// Lues avec la fiche du match (joueurs.mjs), gardées en entier dans le tableau sous « o| ».
//   node officiels.mjs --test
//   node officiels.mjs --voir     un match fini de chaque site
import assert from 'node:assert/strict';
import path from 'node:path';
import { pareil } from './fil.mjs';

const PL = 'https://sdp-prem-prod.premier-league-prod.pulselive.com/api', UEFA = 'https://match.uefa.com/v5/matches', UEFA_STATS = 'https://matchstats.uefa.com/v1/team-statistics';
async function lire(u) { const r = await fetch(u, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15_000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); }
/** Les plus parlantes, dites en français ; toutes les autres gardent le nom de la source. */
const NOMS = {
  touchesInOppBox: 'ballons touchés dans la surface adverse', penAreaEntries: 'entrées dans la surface', finalThirdEntries: 'entrées dans le dernier tiers', successfulFinalThirdPasses: 'passes réussies dans le dernier tiers', possWonAtt3rd: 'ballons gagnés haut', possWonMid3rd: 'ballons gagnés au milieu', possWonDef3rd: 'ballons gagnés près de son but', bigChanceCreated: 'grosses occasions', bigChanceMissed: 'grosses occasions ratées', expectedGoals: 'xG', expectedGoalsOnTarget: 'xG cadrés', expectedAssists: 'passes décisives attendues', totalAttAssist: 'passes menant à un tir', attIboxTarget: 'cadrés dans la surface', attemptsIbox: 'tirs dans la surface', attemptsObox: 'tirs hors surface', attHdTotal: 'tirs de la tête', totalFastbreak: 'contre-attaques', shotFastbreak: 'tirs en contre', totalThroughBall: 'passes en profondeur', totalCross: 'centres', accurateCross: 'centres réussis', cornerTaken: 'corners tirés', attCorner: 'tirs sur corner', attSetpiece: 'tirs sur coup de pied arrêté', fouls: 'fautes', fouledFinalThird: 'fautes subies près du but', duelWon: 'duels gagnés', aerialWon: 'duels aériens gagnés', wonContest: 'dribbles réussis', effectiveClearance: 'dégagements', outfielderBlock: 'tirs contrés', errorLeadToShot: 'erreurs menant à un tir', errorLeadToGoal: 'erreurs menant à un but', possLostAll: 'ballons perdus', turnover: 'pertes de balle', totalTackle: 'tacles', interception: 'interceptions', totalYelCard: 'jaunes',
  attempts: 'tirs', attempts_on_target: 'cadrés', attempts_blocked: 'tirs bloqués', attempts_in_open_play: 'tirs dans le jeu', attempts_from_set_pieces: 'tirs sur coup de pied arrêté', attacks: 'attaques', dangerous_attacks: 'attaques dangereuses', cross_attempted: 'centres', cross_completed: 'centres réussis', recovered_ball: 'ballons récupérés', fouls_committed: 'fautes', fouls_committed_in_defensive_third: 'fautes près de son but', fouls_suffered: 'fautes subies', dribbling_successful: 'dribbles réussis', corners: 'corners', yellow_cards: 'jaunes', offsides: 'hors-jeu', ball_possession: 'possession', passes_accuracy: 'réussite des passes', expected_goals: 'xG',
};
/** Suivies à chaque relevé par Claude ; le reste une fois toutes les 5 minutes (tout est gardé dans le fichier). */
export const VIVES = new Set(Object.values(NOMS));
/** { nom : [domicile, extérieur] } ; les lignes à zéro des deux côtés sont laissées de côté. */
export function paires(dom, ext) { const r = {}; for (const k of new Set([...Object.keys(dom), ...Object.keys(ext)])) { const v = [Number(dom[k] ?? 0), Number(ext[k] ?? 0)]; if (v.every(Number.isFinite) && (v[0] || v[1])) r[NOMS[k] ?? k] = v; } return r; }
const jours = new Map(), heure = 600_000;
function liste(cle, u) { const v = jours.get(cle); if (v && Date.now() - v.at < heure) return v.l; const l = lire(u); l.catch(() => jours.delete(cle)); if (jours.size > 20) jours.clear(); jours.set(cle, { at: Date.now(), l }); return l; }
const demain = (j) => new Date(Date.parse(j) + 86_400_000).toISOString().slice(0, 10);
export const saison = (date) => Number(date.slice(0, 4)) - (Number(date.slice(5, 7)) < 7 ? 1 : 0);
const JEUNES = /\bU ?\d\d\b|youth/i;
/** Même heure, même catégorie d'âge (les U19 jouent le même jour sous le même nom), puis les deux équipes, ou une seule si la source abrège l'autre. */
export function choisirUefa(l, m) {
  const s = l.filter((x) => Math.abs(Date.parse(x.kickOffTime?.dateTime) - Date.parse(m.date)) < 1_800_000 && JEUNES.test(x.competition?.metaData?.name ?? '') === JEUNES.test(`${m.ligue} ${m.dom}`));
  const d = (x) => pareil(x.homeTeam?.internationalName ?? '', m.dom), e = (x) => pareil(x.awayTeam?.internationalName ?? '', m.ext); return s.find((x) => d(x) && e(x)) ?? s.find((x) => d(x) || e(x)) ?? null;
}
/** Statistiques du site officiel ; null si le match n'y est pas. `m` : { comp, ligue, date, dom, ext }. */
export async function lireOfficiel(m) {
  const j = m.date.slice(0, 10), deux = (a, b) => pareil(a ?? '', m.dom) && pareil(b ?? '', m.ext);
  if (m.comp === 7) {
    const g = ((await liste(`pl${j}`, `${PL}/v2/matches?competition=8&season=${saison(j)}&kickoff%3E${j}&kickoff%3C${demain(j)}&_limit=20`)).data ?? []).find((x) => deux(x.homeTeam?.name, x.awayTeam?.name)); if (!g) return null;
    const s = await lire(`${PL}/v3/matches/${g.matchId}/stats`), de = (c) => s.find((x) => x.side === c)?.stats; return de('Home') && de('Away') ? { site: 'Premier League', equipe: paires(de('Home'), de('Away')) } : null;
  }
  if (!/uefa|champions league|europa league|conference league/i.test(m.ligue ?? '')) return null;
  const g = await liste(`uefa${j}`, `${UEFA}?fromDate=${j}&toDate=${j}&limit=100&offset=0&order=ASC`); const c = Array.isArray(g) ? choisirUefa(g, m) : null; if (!c) return null;
  const s = await lire(`${UEFA_STATS}/${c.id}`), de = (t) => { const l = s.find?.((x) => String(x.teamId) === String(t.id))?.statistics; return l && Object.fromEntries(l.map((x) => [x.name, x.value])); }, a = de(c.homeTeam), b = de(c.awayTeam);
  return a && b ? { site: 'UEFA', equipe: paires(a, b) } : null;
}

function test() {
  assert.deepEqual(paires({ touchesInOppBox: 27, penGoals: 0, x: 'abc', attLfTotal: '3' }, { touchesInOppBox: 12, penGoals: 0, x: 1 }), { 'ballons touchés dans la surface adverse': [27, 12], attLfTotal: [3, 0] });
  assert.deepEqual([saison('2026-12-26'), saison('2027-03-01')], [2026, 2026]); assert(VIVES.has('xG'));
  const u = (id, h, a, dateTime, name) => ({ id, homeTeam: { internationalName: h }, awayTeam: { internationalName: a }, kickOffTime: { dateTime }, competition: { metaData: { name } } }), lu = [u(1, 'Paris', 'Barcelona', '2026-12-08T15:00:00Z', 'UEFA Youth League'), u(2, 'Paris', 'Barcelona', '2026-12-08T20:00:00Z', 'UEFA Champions League')], pm = { ligue: 'UEFA Champions League', date: '2026-12-08T20:00:00+00:00', dom: 'PSG', ext: 'Barcelona' };
  assert.equal(choisirUefa(lu, pm).id, 2); assert.equal(choisirUefa(lu, { ...pm, date: '2026-12-08T15:00:00+00:00' }), null); assert.equal(choisirUefa(lu, { ...pm, ligue: 'UEFA Youth League', date: '2026-12-08T15:00:00+00:00' }).id, 1); assert.equal(choisirUefa(lu, { ...pm, dom: 'Lens', ext: 'Porto' }), null);
  console.log('officiels : tests bons');
}
if (path.basename(process.argv[1] ?? '') === 'officiels.mjs') {
  if (process.argv[2] === '--test') test();
  else if (process.argv[2] === '--voir') for (const m of [{ comp: 7, date: '2026-12-19', dom: 'Brentford', ext: 'Newcastle' }]) { const r = await lireOfficiel(m); console.log(r?.site, Object.keys(r?.equipe ?? {}).length, JSON.stringify(r?.equipe).slice(0, 700)); }
}
