// LE MATCH ENTIER POUR CLAUDE (PC).
//   film()     tous les matchs : ce qui s'est passé par tranches de 5 minutes, d'après nos relevés
//   dossier()  grands matchs (réel) : toutes les statistiques d'équipe et de chaque joueur, chaque tir et chaque fait, 365Scores + ESPN + LiveScore
//   node dossier.mjs --test
//   node dossier.mjs          montre le dossier du dernier grand match enregistré
import assert from 'node:assert/strict';
import path from 'node:path';
import { direRecent, recent } from './fil.mjs';

const dit = (l) => l.filter(([, v]) => v && v[0] + v[1] > 0).map(([n, v]) => `${n} ${v.map((x) => +x.toFixed(2)).join('-')}`).join(', ');
const COTE = ['domicile', 'extérieur'];

const mesures = (s) => ({ ...(s.side ? Object.fromEntries(['tirs', 'cadrés', 'corners', 'jaunes'].map((n, i) => [n, [s.side.h[i], s.side.a[i]]])) : {}), attaques: s.more?.Attacks, 'tirs dans la surface': s.more?.['Shots Inside The Box'], fautes: s.more?.Fouls, 'coups francs': s.more?.['Free Kicks'], xG: s.more?.['Expected Goals'] });
/** Différences entre relevés, par tranches de `pas` minutes. Un trou dans les relevés donne une tranche plus longue, jamais une valeur inventée. */
export function film(releves, pas = 5) {
  const l = releves.filter((s) => s.side && s.minute > 0).sort((a, b) => a.minute - b.minute); if (!l.length) return '';
  const bornes = [l[0]]; for (const s of l) if (Math.floor(s.minute / pas) > Math.floor(bornes.at(-1).minute / pas)) bornes.push(s); if (l.at(-1) !== bornes.at(-1)) bornes.push(l.at(-1));
  const L = [[null, bornes[0]], ...bornes.slice(1).map((b, i) => [bornes[i], b])].map(([a, b]) => {
    const A = a ? mesures(a) : null, d = Object.entries(mesures(b)).filter(([k, v]) => v && (!A || A[k])).map(([k, v]) => [k, v.map((x, i) => Math.max(0, x - (A ? A[k][i] : 0)))]), but = a ? [b.home - a.home, b.away - a.away] : [b.home, b.away];
    return `${a ? a.minute : 0}-${b.minute}e : ${[but[0] > 0 && `BUT domicile${but[0] > 1 ? ` x${but[0]}` : ''}`, but[1] > 0 && `BUT extérieur${but[1] > 1 ? ` x${but[1]}` : ''}`, dit(d) || 'calme'].filter(Boolean).join(', ')}`;
  });
  return `Film du match (domicile-extérieur) :\n${L.join('\n')}`;
}

export const EQUIPE = { Possession: 'possession', 'Expected Goals': 'xG', 'Total Shots': 'tirs', 'Shots On Target': 'cadrés', 'Shots Off Target': 'non cadrés', 'Shots Blocked': 'tirs bloqués', 'Hit Woodwork': 'poteaux', 'Expected Goals On Target': 'xG cadrés', 'Shots Inside The Box': 'tirs dans la surface', 'Shots Outside The Box': 'tirs hors surface', 'Big Chances Created': 'grosses occasions', 'Big Chances Missed': 'grosses occasions ratées', 'Expected Assists': 'passes décisives attendues', Corners: 'corners', 'Crosses Completed': 'centres réussis', Attacks: 'attaques', 'Key Passes': 'passes clés', 'Passes Into Final Third': 'passes vers le dernier tiers', 'Passes Completed': 'passes réussies', 'Total Passes': 'passes', 'Passes Own Half': 'passes dans son camp', 'Passes Opposition Half': 'passes camp adverse', 'Long Passes Completed': 'longs ballons réussis', 'Backward Passes': 'passes en arrière', 'Throw-Ins': 'touches', 'Goal Kicks': 'six mètres', 'Free Kicks': 'coups francs', Interceptions: 'interceptions', 'Tackles Won': 'tacles gagnés', Clearances: 'dégagements', 'Goalkeeper Saves': 'arrêts', 'Expected Goals Conceded': 'xG concédés', 'Error Led To Goal': 'erreurs menant à un but', 'Error Led To Shot': 'erreurs menant à un tir', 'Duels Won': 'duels gagnés', 'Aerial Duels Won': 'duels aériens gagnés', 'Ground Duels Won': 'duels au sol gagnés', 'Was Fouled': 'fautes subies', 'Successful Dribbles': 'dribbles réussis', 'Was Dribbled Past': 'dribblé', 'Final Third Possession Won': 'ballons gagnés haut', 'Possession Lost': 'ballons perdus', Fouls: 'fautes', Offsides: 'hors-jeu', 'Yellow Cards': 'jaunes', 'Red Cards': 'rouges', Substitutions: 'changements' };
export const JOUEUR = { b: 'buts', pd: 'passes décisives', t: 'tirs', tc: 'cadrés', tn: 'non cadrés', tb: 'tirs bloqués', po: 'poteaux', xg: 'xG', xgc: 'xG cadrés', xa: 'passes attendues', pc: 'passes clés', gc: 'occasions créées', gm: 'occasions marquées', gr: 'occasions ratées', to: 'touches', pa: 'passes', pt: 'passes dernier tiers', lg: 'longs ballons', ba: 'passes arrière', ce: 'centres', dr: 'dribbles', ds: 'duels sol', da: 'duels aériens', ta: 'tacles', in: 'interceptions', rb: 'récupérations', rh: 'ballons gagnés haut', dg: 'dégagements', bl: 'contres', dp: 'dribblé', pp: 'ballons perdus', f: 'fautes', fs: 'fautes subies', hj: 'hors-jeu', pg: 'penaltys obtenus', et: 'erreurs → tir', eb: 'erreurs → but', ar: 'arrêts', be: 'buts encaissés', xe: 'buts évités', xs: 'xG cadrés subis', sa: 'sorties aériennes', dp2: 'ballons boxés', so: 'sorties' };
const FAIT = { 1: 'BUT', 2: 'jaune', 3: 'ROUGE', 1000: 'changement' };

/** Tout ce que les fournisseurs gratuits donnent sur un grand match. `m` : fiche de lireMatch (joueurs.mjs). */
export function dossier(m, pas = 5) {
  if (!m) return ''; const noms = new Map(m.joueurs.map((j) => [j.id, j.nom])), nom = (id) => noms.get(id) ?? '?', fin = Math.max(1, m.minute, ...m.ev.map((v) => v.t), ...m.tirs.map((x) => x.t)), L = [];
  const infos = [m.formations?.some(Boolean) && `systèmes ${m.formations.map((f) => f ?? '?').join(' contre ')}`, m.arbitre && `arbitre ${m.arbitre}`, m.jeu && `temps de jeu réel ${m.jeu}`].filter(Boolean); if (infos.length) L.push(`Match : ${infos.join(', ')}`);
  const eq = dit(Object.entries(m.equipe ?? {}).map(([k, v]) => [EQUIPE[k] ?? k, v])); if (eq) L.push(`Équipes, 365Scores (domicile-extérieur) : ${eq}`);
  for (const [k, source] of [['espn', 'ESPN'], ['livescore', 'LiveScore']]) { const t = dit(Object.entries(m[k]?.equipe ?? {}).filter(([, v]) => v.every(Number.isFinite))); if (t) L.push(`Équipes, ${source} : ${t}`); }
  const T = []; for (let a = 0; a < fin; a += pas) {
    const b = Math.min(a + pas, fin), dedans = (x) => x > a && x <= b || (a === 0 && x === 0), tirs = m.tirs.filter((x) => dedans(x.t)), par = (f) => [0, 1].map((e) => f(tirs.filter((x) => x.e === e))), r = m.espn?.fil ? recent(m.espn.fil.filter((x) => dedans(x[1])), b, 1e3) : {}; delete r.tirs;
    T.push(`${a}-${b}e : ${[dit([['tirs', par((l) => l.length)], ['cadrés', par((l) => l.filter((x) => x.r === 'Goal' || x.r === 'Saved').length)], ['xG', par((l) => l.reduce((s, x) => s + x.xg, 0))]]), direRecent(r), m.ev.filter((v) => dedans(v.t) && [1, 3].includes(v.k)).map((v) => `${FAIT[v.k]} ${COTE[v.e]}`).join(', ')].filter(Boolean).join(', ') || 'calme'}`);
  } L.push(`Film par ${pas} minutes (domicile-extérieur) :\n${T.join('\n')}`);
  const faits = m.ev.map((v) => `${v.t}e ${FAIT[v.k] ?? v.n ?? '?'} ${COTE[v.e]} ${v.k === 1000 ? `${nom(v.j)} remplace ${nom(v.x[0])}` : `${nom(v.j)}${v.k === 1 && v.x?.length ? ` (passe ${nom(v.x[0])})` : ''}${v.s ? ` [${v.s}]` : ''}`}`); if (faits.length) L.push(`Faits : ${faits.join(' ; ')}`);
  if (m.tirs.length) L.push(`Chaque tir : ${m.tirs.map((x) => `${x.t}e ${nom(x.j)} (${x.e ? 'ext' : 'dom'}) xG ${x.xg.toFixed(2)} ${x.r ?? ''}${x.c ? ` ${x.c}` : ''}${x.s ? ', surface' : ''}`).join(' ; ')}`);
  const sortis = new Set(m.ev.filter((v) => v.k === 1000).map((v) => v.x[0])), entres = new Set(m.ev.filter((v) => v.k === 1000).map((v) => v.j)), ls = m.livescore?.notes ?? {};
  for (const e of [0, 1]) {
    const l = m.joueurs.filter((j) => j.e === e && (j.tit || entres.has(j.id) || j.min > 0)).map((j) => `- ${j.nom} (${j.poste || '?'}${j.tit ? '' : ', entré en jeu'}${sortis.has(j.id) ? ', SORTI' : ''}, ${j.min ?? 0} min${j.note ? `, note ${j.note}` : ''}${ls[j.nom] ? `, note LiveScore ${ls[j.nom]}` : ''}) : ${Object.entries(JOUEUR).filter(([k]) => j[k] || j[`${k}T`]).map(([k, n]) => `${n} ${j[k] ?? 0}${j[`${k}T`] != null ? `/${j[`${k}T`]}` : ''}`).join(', ') || 'rien'}`);
    if (l.length) L.push(`Joueurs ${COTE[e]} (${e ? m.ext : m.dom}) :\n${l.join('\n')}`);
    const banc = m.joueurs.filter((j) => j.e === e && !j.tit && !entres.has(j.id) && !(j.min > 0)).map((j) => j.nom); if (banc.length) L.push(`Banc ${COTE[e]} : ${banc.join(', ')}`);
  }
  return `TOUT LE MATCH\n${L.join('\n')}`;
}

const MARCHES = { buts: 'buts au total', mt: 'buts en 1re mi-temps', dom: 'buts domicile', ext: 'buts extérieur', corners: 'corners', cd: 'corners domicile', ce: 'corners extérieur', cartons: 'cartons' };
/** Toutes les cotes du moment (Radar + agent), en chances sans la marge du bookmaker. */
export function direCotes(c) {
  const l = Object.entries(c?.q ?? {}).map(([id, x]) => { const [k, n] = id.split('>'); return `${n ? `plus de ${n} ${MARCHES[k] ?? k}` : { dom: 'victoire domicile', ext: 'victoire extérieur', btts: 'les deux marquent' }[k] ?? k} ${Math.round(100 * x.p)} %`; });
  return l.length ? `Cotes du moment, en chances selon les bookmakers : ${l.join(', ')}` : '';
}

function test() {
  const s = (minute, home, away, t, c, at) => ({ minute, home, away, side: { h: [t[0], c, 0, 0], a: [t[1], 0, 0, 0] }, more: at ? { Attacks: at } : undefined });
  const f = film([s(3, 0, 0, [0, 0], 0), s(8, 0, 0, [1, 0], 0, [10, 5]), s(9, 0, 0, [1, 0], 0, [11, 5]), s(11, 1, 0, [4, 0], 2, [20, 6]), s(27, 1, 0, [4, 0], 2, [20, 6]), s(28, 1, 0, [4, 1], 2, [20, 6])]).split('\n');
  assert.deepEqual(f.slice(1), ['0-3e : calme', '3-8e : tirs 1-0', '8-11e : BUT domicile, tirs 3-0, cadrés 2-0, attaques 10-1', '11-27e : calme', '27-28e : tirs 0-1']); assert.equal(film([]), ''); assert.equal(film([{ minute: 5 }]), '');
  const J = (id, e, o = {}) => ({ id, nom: `J${id}`, e, tit: true, poste: 'Attacker', min: 12, ...o });
  const m = { minute: 12, dom: 'A', ext: 'B', formations: ['4-3-3', '4-4-2'], arbitre: 'R', equipe: { Corners: [2, 0], Inconnue: [1, 0] }, espn: { equipe: { saves: [1, null] }, fil: [[1, 7, 'foul', 1, 0.3, 0.5]] }, livescore: { equipe: { corners: [2, 0] }, notes: { J1: 7.2 } }, joueurs: [J(1, 0, { t: 2, pa: 5, paT: 9, note: 7 }), J(2, 1), J(3, 0, { tit: false, min: 2 }), J(4, 1, { tit: false, min: undefined })], ev: [{ t: 6, e: 0, j: 1, k: 1, x: [3] }, { t: 10, e: 0, j: 3, k: 1000, x: [1] }], tirs: [{ t: 6, e: 0, j: 1, xg: 0.4, r: 'Goal', s: 1 }] };
  const d = dossier(m); for (const t of ['corners 2-0, Inconnue 1-0', '5-10e : tirs 1-0, cadrés 1-0, xG 0.4-0, fautes 0-1, BUT domicile', '10-12e : calme', '6e BUT domicile J1 (passe J3)', '10e changement domicile J3 remplace J1', 'J1 (Attacker, SORTI, 12 min, note 7, note LiveScore 7.2) : tirs 2, passes 5/9', 'Banc extérieur : J4']) assert(d.includes(t), `${t}\n${d}`);
  assert(!/undefined|NaN|null/.test(d)); assert.equal(dossier(null), '');
  assert.equal(direCotes({ q: { 'buts>2.5': { p: 0.57 }, dom: { p: 0.3 } } }), 'Cotes du moment, en chances selon les bookmakers : plus de 2.5 buts au total 57 %, victoire domicile 30 %'); assert.equal(direCotes(null), '');
  console.log('dossier : tests bons');
}
if (path.basename(process.argv[1] ?? '') === 'dossier.mjs') { if (process.argv[2] === '--test') test(); else Promise.all([import('./joueurs.mjs'), import('./fil.mjs')]).then(([{ lireMatchs }, { lireFils }]) => { const F = lireFils(), m = lireMatchs().filter((x) => F.has(x.id)).sort((a, b) => a.date.localeCompare(b.date)).at(-1); console.log(dossier({ ...m, espn: F.get(m.id) })); }); }
