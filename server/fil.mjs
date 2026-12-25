// FIL DU MATCH (PC) : toutes les actions d'un grand match chez ESPN (tirs, corners, fautes, hors-jeu, cartons, changements), avec l'heure et la position,
// plus ses statistiques d'équipe et de joueurs. Complète 365Scores sur les matchs du réel.
//   <adlane-server>/joueurs/fil.jsonl   une ligne par match fini
//   node joueurs.mjs --fil   récupère le fil des grands matchs déjà enregistrés
//   node fil.mjs --test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR = path.join(process.env.ADLANE_SERVER_DIR || path.join(os.homedir(), 'adlane-server'), 'joueurs');
export const FIL = path.join(DIR, 'fil.jsonl');
const LIGUES = { 7: 'eng.1', 11: 'esp.1', 17: 'ita.1', 25: 'ger.1', 35: 'fra.1', 572: 'uefa.champions' }, B = 'https://site.api.espn.com/apis/site/v2/sports/soccer/';
async function lireEspn(chemin) { const r = await fetch(B + chemin, { signal: AbortSignal.timeout(20_000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); }
const refus = (e) => /HTTP (403|429)/.test(e.message);

const mots = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z]/g, ' ').toLowerCase().split(' ').filter((x) => x.length > 3);
export const pareil = (a, b) => mots(a).some((x) => mots(b).some((y) => x.startsWith(y.slice(0, 5)) || y.startsWith(x.slice(0, 5))));
const nom = (e, cote) => e.competitions[0].competitors.find((x) => x.homeAway === cote)?.team.displayName ?? '';
/** Le même match chez ESPN : même heure et mêmes équipes (une seule suffit, les noms diffèrent d'une source à l'autre). */
export function choisir(evs, m, deux = false) {
  const l = evs.filter((e) => Math.abs(Date.parse(e.date) - Date.parse(m.date)) < 3_600_000), d = (e) => pareil(nom(e, 'home'), m.dom), x = (e) => pareil(nom(e, 'away'), m.ext);
  return l.find((e) => d(e) && x(e)) ?? (deux ? null : l.find((e) => d(e) || x(e)) ?? null); // `deux` : hors grands championnats, les deux équipes doivent correspondre
}
/** Origine d'un tir ou d'un but dite par la source : c centre, k corner, s coup de pied arrêté, b contre-attaque, p passe en profondeur, t passe de la tête, h tir de la tête, d coup franc direct. */
const ORIGINES = [['c', /with a cross/], ['k', /following a corner|from a corner/], ['s', /following a set piece|set piece situation/], ['b', /fast break/], ['p', /through ball/], ['t', /headed pass/], ['h', /\) header/], ['d', /from a free kick|direct free kick/]];
export const origine = (texte) => ORIGINES.filter(([, re]) => re.test(texte)).map(([k]) => k).join('');
/** [période, minute, action, équipe (0 domicile, 1 extérieur), distance au but attaqué 0-1, largeur 0-1, origine d'un tir ou « a » pour une faute subie dans le camp adverse], sans les doublons de la source.
 * La source a changé d'échelle en août 2026 : avant, 0-1 où 1 = milieu de terrain (le côté d'une faute est donc inconnu) ; depuis, 0-100 où 100 = but attaqué. */
export function compacterFil(z, dom) {
  const l = (z.commentary ?? []).filter((x) => x.play), neuf = l.some(({ play: y }) => y.fieldPositionX > 1), vus = new Map(), arr = (v) => +v.toFixed(3);
  for (const { play: y, text } of l) {
    const k = y.type?.type ?? y.type?.text ?? '', t = text ?? y.text ?? '', X = y.fieldPositionX, Y = y.fieldPositionY, but = /^(shot|goal|penalty)/.test(k), faute = k === 'foul';
    const a = [y.period?.number ?? null, Math.floor((y.clock?.value ?? 0) / 6) / 10, k, y.team?.displayName == null ? null : +(y.team.displayName !== dom), X == null ? null : neuf ? arr(1 - X / 100) : but || /^corner/.test(k) ? arr(X / 2) : null, Y == null ? null : arr(neuf ? Y / 100 : Y)], id = JSON.stringify(a);
    if (but) a.push(origine(t)); else if (faute && /attacking half|on the (left|right) wing/.test(t)) a[6] = 'a';
    if (!vus.has(id) || a[6]) vus.set(id, a);
  }
  return [...vus.values()];
}
const statsDe = (l) => Object.fromEntries((l ?? []).map((s) => [s.name, Number(s.displayValue ?? s.value)]).filter(([, v]) => Number.isFinite(v)));
const evenements = new Map(), journees = new Map(), vides = new Map();
/** Une source sans rien sur un match est réinterrogée 10 minutes plus tard seulement. */
const rien = (k) => { vides.set(k, Date.now() + 600_000); return null; }, attend = (k) => Date.now() < (vides.get(k) ?? 0);
/** La source range ses matchs par jour américain. */
const jourEspn = (date) => new Date(Date.parse(date) - 5 * 3_600_000).toISOString().slice(0, 10);
/** Matchs d'un championnat ce jour-là, demandés une seule fois toutes les 10 minutes. */
function journee(lg, jour) {
  const k = `${lg}|${jour}`, v = journees.get(k); if (v && Date.now() - v.at < 600_000) return v.l;
  const l = lireEspn(`${lg}/scoreboard?limit=400&dates=${jour.replaceAll('-', '')}`).then((z) => z.events ?? []); l.catch(() => journees.delete(k)); if (journees.size > 60) journees.clear(); journees.set(k, { at: Date.now(), l }); return l;
}
/** Fil et statistiques d'un match (en cours ou fini) ; null si ESPN ne le suit pas. `m` : { id, comp, date, dom, ext }. */
export async function lireFil(m) {
  const lg = LIGUES[m.comp] ?? 'all', cle = `espn${m.id}`; if (attend(cle)) return null;
  if (!evenements.has(m.id)) { const ev = choisir(await journee(lg, jourEspn(m.date)), m, lg === 'all'); if (!ev) return rien(cle); evenements.set(m.id, { id: ev.id, dom: nom(ev, 'home') }); }
  const ev = evenements.get(m.id), z = await lireEspn(`${lg}/summary?event=${ev.id}`), cote = (t) => (t?.displayName === ev.dom ? 0 : 1), equipe = {};
  for (const t of z.boxscore?.teams ?? []) for (const [k, v] of Object.entries(statsDe(t.statistics))) (equipe[k] ??= [null, null])[cote(t.team)] = v;
  if (lg === 'all' && !Object.keys(equipe).length && !z.commentary?.some((x) => x.play)) return rien(cle);
  return { id: m.id, o: 2, espn: ev.id, dom: ev.dom, fil: compacterFil(z, ev.dom), equipe, joueurs: (z.rosters ?? []).flatMap((r) => (r.roster ?? []).filter((j) => j.stats?.length).map((j) => ({ nom: j.athlete?.displayName, e: cote(r.team), ...statsDe(j.stats) }))) };
}
const LS = 'https://prod-public-api.livescore.com/v1/api/app', PAYS = { 7: ['England', 'Premier League'], 11: ['Spain', 'LaLiga'], 17: ['Italy', 'Serie A'], 25: ['Germany', 'Bundesliga'], 35: ['France', 'Ligue 1'], 572: [null, 'Champions League'] };
const NOMS_LS = { Shon: 'tirs cadrés', Shof: 'tirs non cadrés', Shbl: 'tirs bloqués', Shwd: 'poteaux', Cos: 'corners', Crs: 'centres', Ofs: 'hors-jeu', Fls: 'fautes', Ycs: 'jaunes', Rcs: 'rouges', YRcs: 'seconds jaunes', Ths: 'touches', Gks: 'arrêts', Goa: 'six mètres', Pss: 'possession', Att: 'contre-attaques', Xg: 'xG' };
async function lireLs(chemin) { const r = await fetch(`${LS}/${chemin}?locale=en`, { signal: AbortSignal.timeout(20_000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); }
export function statsLs(z) { const d = [1, 2].map((n) => (z.Stat ?? []).find((s) => s.Tnb === n)); return d[0] && d[1] ? Object.fromEntries(Object.entries(NOMS_LS).filter(([k]) => d.every((s) => Number.isFinite(s[k]))).map(([k, nom]) => [nom, d.map((s) => s[k])])) : null; }
const matchsLs = new Map(), joursLs = new Map();
function jourLs(j) { const v = joursLs.get(j); if (v && Date.now() - v.at < 600_000) return v.l; const l = lireLs(`date/soccer/${j.replaceAll('-', '')}/0`).then((z) => z.Stages ?? []); l.catch(() => joursLs.delete(j)); if (joursLs.size > 5) joursLs.clear(); joursLs.set(j, { at: Date.now(), l }); return l; }
const heureLs = (e) => Date.parse(String(e.Esd ?? '').replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/, '$1-$2-$3T$4:$5:$6Z'));
/** Statistiques d'équipe et notes des joueurs chez LiveScore ; null si le match n'y est pas. */
export async function lireLiveScore(m) {
  const cle = `ls${m.id}`, grand = PAYS[m.comp]; if (attend(cle)) return null;
  if (!matchsLs.has(m.id)) {
    const [pays, ligue] = grand ?? [], l = (await jourLs(m.date.slice(0, 10))).filter((s) => !grand || (pays ? s.Cnm === pays && s.Snm === ligue : `${s.Cnm} ${s.Snm} ${s.CompN ?? ''}`.includes(ligue))).flatMap((s) => s.Events ?? []).filter((e) => grand || Math.abs(heureLs(e) - Date.parse(m.date)) < 3_600_000);
    const d = (e) => pareil(e.T1?.[0]?.Nm ?? '', m.dom), x = (e) => pareil(e.T2?.[0]?.Nm ?? '', m.ext), ev = l.find((e) => d(e) && x(e)) ?? (grand ? l.find((e) => d(e) || x(e)) : null); if (!ev) return rien(cle); matchsLs.set(m.id, ev.Eid);
  }
  const id = matchsLs.get(m.id), [s, c] = await Promise.all([lireLs(`statistics/soccer/${id}`), lireLs(`lineups/soccer/${id}`).catch((e) => { if (refus(e)) throw e; return null; })]), equipe = statsLs(s);
  if (!equipe) return rien(cle);
  return { id, equipe, notes: Object.fromEntries((c?.Lu ?? []).flatMap((u) => (u.Ps ?? []).filter((p) => Number(p.Rate) > 0).map((p) => [`${p.Fn ?? ''} ${p.Ln ?? ''}`.trim(), Number(p.Rate)]))) };
}
export const lireFils = () => { try { return new Map(fs.readFileSync(FIL, 'utf8').split('\n').flatMap((l) => { try { const x = JSON.parse(l); return [[x.id, x]]; } catch { return []; } })); } catch { return new Map(); } };
/** Fil des matchs finis qui manquent encore : 3 par seconde au plus, arrêt net si la source refuse. */
export async function completerFil(ms) {
  const deja = lireFils(), l = ms.filter((m) => LIGUES[m.comp] && !deja.get(m.id)?.o !== 2); let n = 0; for (const m of l) { const v = deja.get(m.id); if (v) evenements.set(m.id, { id: v.espn, dom: v.dom }); } fs.mkdirSync(DIR, { recursive: true });
  for (let i = 0; i < l.length; i += 3) {
    const t = Date.now(), r = await Promise.all(l.slice(i, i + 3).map((m) => lireFil(m).catch((e) => { if (refus(e)) throw e; return null; })));
    for (const x of r) if (x?.fil.length) { fs.appendFileSync(FIL, JSON.stringify(x) + '\n'); n++; }
    await new Promise((ok) => setTimeout(ok, Math.max(0, 1000 - (Date.now() - t))));
  }
  return n;
}

const ACTIONS = { foul: 'fautes', 'corner-awarded': 'corners', offside: 'hors-jeu', substitution: 'changements', 'yellow-card': 'jaunes' };
/** Actions de chaque équipe sur les `d` dernières minutes ; `proches` = tirs pris à moins de 17 m environ du but. */
export function recent(fil, t, d = 10) {
  const l = fil.filter((a) => a[1] > t - d && a[1] <= t + 1 && a[3] != null), r = { tirs: [0, 0], proches: [0, 0] };
  for (const [, , k, e, x] of l) {
    if (/^(shot|goal)/.test(k)) { r.tirs[e]++; if (x != null && x <= 0.16) r.proches[e]++; }
    if (ACTIONS[k]) (r[ACTIONS[k]] ??= [0, 0])[e]++;
  }
  return r;
}
export const direRecent = (r) => Object.entries(r).filter(([, v]) => v[0] + v[1]).map(([k, v]) => `${k === 'proches' ? 'tirs de près' : k} ${v[0]}-${v[1]}`).join(', ');

function test() {
  const ev = (id, h, a, date = '2026-12-21T20:00Z') => ({ id, date, competitions: [{ competitors: [{ homeAway: 'home', team: { displayName: h } }, { homeAway: 'away', team: { displayName: a } }] }] });
  const m = { date: '2026-12-21T20:00:00+00:00', dom: 'Athletic Bilbao', ext: 'Real Betis' };
  assert.equal(choisir([ev(1, 'Girona', 'Sevilla'), ev(2, 'Athletic Club', 'Real Betis')], m).id, 2);
  assert.equal(choisir([ev(3, 'Athletic Club', 'Sevilla')], m).id, 3); assert.equal(choisir([ev(3, 'Athletic Club', 'Sevilla')], m, true), null); assert.equal(jourEspn('2026-12-24T02:00:00Z'), '2026-12-23'); assert.equal(heureLs({ Esd: 20261224170000 }), Date.parse('2026-12-24T17:00:00Z'));
  assert.equal(choisir([ev(1, 'Girona', 'Sevilla')], m), null); assert.equal(choisir([ev(2, 'Athletic Club', 'Real Betis', '2026-12-21T12:00Z')], m), null);
  const c = (sec, type, team, x) => ({ play: { period: { number: 1 }, clock: { value: sec }, type: { type }, team: { displayName: team }, fieldPositionX: x, fieldPositionY: 50 } });
  const f = compacterFil({ commentary: [c(600, 'foul', 'A', 37.2), { ...c(600, 'foul', 'A', 37.2), text: 'B wins a free kick in the attacking half.' }, c(1200, 'shot-on-target', 'B', 91), c(1260, 'corner-awarded', 'B', 99), {}] }, 'A');
  assert.deepEqual(f[0], [1, 10, 'foul', 0, 0.628, 0.5, 'a']); assert.equal(f.length, 3); assert.equal(f[1][6], ''); assert.equal(f[1][4], 0.09); assert.deepEqual(compacterFil({ commentary: [c(60, 'goal', 'A', 0.2), c(70, 'foul', 'A', 0.7)] }, 'A').map((x) => x[4]), [0.1, null]); assert.equal(origine('X (A) header from the centre of the box. Assisted by Y with a cross following a corner.'), 'ckh'); assert.equal(origine('Assisted by Y following a fast break.'), 'b');
  assert.equal(direRecent(recent(f, 22)), 'tirs 0-1, tirs de près 0-1, corners 0-1'); assert.equal(direRecent(recent(f, 45)), '');
  assert(pareil('Al-Nasr SC', 'Al Nasr Dubai') && pareil('Atlético Madrid', 'Atletico') && !pareil('Al-Wasl', 'Al Nasr Dubai'));
  assert.deepEqual(statsLs({ Stat: [{ Tnb: 2, Cos: 3, Xg: 1.8 }, { Tnb: 1, Cos: 5, Xg: 2.2 }] }), { corners: [5, 3], xG: [2.2, 1.8] }); assert.equal(statsLs({}), null);
  console.log('fil : tests bons');
}
if (path.basename(process.argv[1] ?? '') === 'fil.mjs' && process.argv[2] === '--test') test();
