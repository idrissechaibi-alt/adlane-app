// LE TABLEAU DE CHAQUE MATCH (PC) : une ligne toutes les 30 secondes, pour les matchs réels et fictifs.
// Colonnes : toutes les statistiques de toutes les sources, les vraies cotes, et pour un grand match chaque joueur. Tout est gardé dans
// <adlane-server>/tableaux/<jour>/<match>.jsonl : { t, m, d } où d contient seulement ce qui a changé depuis la ligne précédente (rien n'est perdu).
// Programme à part, lancé par le serveur : ni les recalculs ni les réponses de Claude ne font sauter une ligne.
//   node tableau.mjs --test
//   node tableau.mjs --voir "Arsenal"    montre le tableau d'un match tel que Claude le lit
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { cotesDe, lireDernieres, memeNom, relier } from './cotes-agent.mjs';
import { EQUIPE, JOUEUR } from './dossier.mjs';
import { ranger } from './fiches.mjs';
import { VIVES } from './officiels.mjs';
import { lireRadar, nomCote, trouverRadar } from './radar.mjs';

const RACINE = process.env.ADLANE_SERVER_DIR || path.join(os.homedir(), 'adlane-server'), TAB = path.join(RACINE, 'tableaux'), FICHES = path.join(TAB, 'fiches');
const SUIVIS = path.join(process.env.ADLANE_DATA_DIR || path.join(RACINE, 'data'), 'app-adlane', 'kv', '_40server_5Ftracked');
export const nomFichier = (id) => path.join(id.slice(0, 10), `${sur(id)}.jsonl`);
const sur = (id) => id.slice(11).replace(/[^\p{L}\p{N}]+/gu, '_').slice(0, 120), fichier = (id) => path.join(TAB, nomFichier(id)), fiche = (id) => path.join(FICHES, `${id.slice(0, 10)}_${sur(id)}.json`);
export const GRAND = (m) => m.real && !/rfef|group|segunda|\b2\b|northern|gulf/i.test(m.league);

// ---------- Une ligne : { « source|colonne » : valeur }
const RADAR = { attacks: 'attaques', danger: 'attaques dangereuses', poss: 'possession', son: 'cadrés', soff: 'non cadrés', yellow: 'jaunes', corners: 'corners', red: 'rouges', pen: 'penaltys', subs: 'changements' };
const AGENT = { buts: 'but(s)', mt: 'but(s) (1re mi-temps)', dom: 'but(s) domicile', ext: 'but(s) extérieur', corners: 'corners', cd: 'corners domicile', ce: 'corners extérieur', cartons: 'cartons', fautes: 'fautes' };
const nomAgent = (id) => { const [k, n] = id.split('>'); return n ? `plus de ${n} ${AGENT[k] ?? k}` : { dom: 'victoire domicile', ext: 'victoire extérieur', btts: 'les deux marquent' }[k] ?? k; };
const paire = (v) => (Array.isArray(v) && v.length === 2 && v.every(Number.isFinite) ? v.map((x) => +x.toFixed(2)).join('-') : null);
/** `s` : relevé du match, `rd` : le match chez le Radar, `c` : cotes de l'agent, `m` : fiche complète d'un grand match. */
export function ligne({ s, rd = null, c = null, m = null }) {
  const d = {}, noter = (k, v) => { if (v != null && v !== '') d[k] = v; };
  noter('s|score', `${s.home}-${s.away}`);
  if (s.side) ['tirs', 'cadrés', 'corners', 'jaunes'].forEach((n, i) => noter(`s|${n}`, paire([s.side.h[i], s.side.a[i]])));
  if (s.possessionHome) noter('s|possession', `${s.possessionHome}-${100 - s.possessionHome}`);
  if (s.reds) noter('s|rouges (total)', s.reds); if (s.adv?.xg != null) noter('s|xG total', s.adv.xg);
  for (const [k, v] of Object.entries({ ...s.more, ...m?.equipe })) noter(`s|${EQUIPE[k] ?? k}`, paire(v));
  for (const [src, l] of [['e', m?.espn?.equipe], ['l', m?.livescore?.equipe], ['o', m?.officiel?.equipe]]) for (const [k, v] of Object.entries(l ?? {})) noter(`${src}|${k}`, paire(v));
  for (const [k, v] of Object.entries(rd?.stats ?? {})) if (v?.[0] + v?.[1] > 0) noter(`r|${RADAR[k] ?? k}`, paire(v));
  for (const [k, v] of Object.entries(c?.st ?? {})) if (!d[`r|${k}`]) noter(`r|${k}`, paire(v));
  for (const [k, v] of Object.entries(rd?.cotes ?? {})) if (v > 1) noter(`c|${nomCote(k)}`, v);
  for (const [k, x] of Object.entries(c?.q ?? {})) if (x.c?.[0] > 1 && !d[`c|${nomAgent(k)}`]) noter(`a|${nomAgent(k)}`, x.c[0]);
  for (const j of m?.joueurs ?? []) if (j.min > 0) for (const [k, n] of [['note', 'note'], ...Object.entries(JOUEUR)]) if (j[k] || j[`${k}T`]) noter(`j|${j.e ? 'ext' : 'dom'} ${j.nom}|${n}`, j[`${k}T`] != null ? `${j[k] ?? 0}/${j[`${k}T`]}` : j[k]);
  return d;
}
/** Ce qui a changé. Une cote que le site ne propose plus est notée null (suspendue) ; une source momentanément absente ne change rien. */
export function changes(avant, d, lues) { const r = {}; for (const [k, v] of Object.entries(d)) if (avant[k] !== v) r[k] = v; for (const k in avant) if (avant[k] != null && !(k in d) && lues.some((p) => k.startsWith(p))) r[k] = null; return r; }

// ---------- Ce que Claude lit
const SOURCES = { s: '', r: 'Radar', e: 'ESPN', l: 'LiveScore', o: 'site officiel', c: 'cotes', a: 'cotes (2e site)' };
const VOLUME = /^j\|.*\|(touches|passes|passes dernier tiers|passes arrière|longs ballons|ballons perdus|récupérations|passes attendues|buts évités|xG cadrés subis|duels sol|duels aériens|note)$/;
/** Hors grand match, Claude lit seulement ce qui compte chez les joueurs ; le fichier garde tout. */
const JOUEUR_COURT = /\|(buts|tirs|cadrés|xG|passes clés|occasions créées)$/;
function dire(d) {
  const G = new Map(); for (const [k, v] of Object.entries(d)) { const [src, a, b] = k.split('|'), g = src === 'j' ? a : SOURCES[src] ?? src; if (!G.has(g)) G.set(g, []); G.get(g).push(`${b ?? a} ${v ?? 'suspendu'}`); }
  return [...G].map(([g, l]) => `${g ? `[${g}] ` : ''}${l.join(', ')}`).join(' ');
}
/** Première ligne complète, puis seulement ce qui bouge. `serre` : les lignes de plus de `net` minutes sont regroupées par tranches de `serre` minutes. */
function rendre(L, serre, net, tout) {
  const fin = L.at(-1), paquets = []; let cle = null;
  for (const x of L) { const k = serre && fin.m - x.m > net ? `p${Math.floor(x.m / serre)}` : x.t; if (k === cle) { Object.assign(paquets.at(-1).d, x.d); paquets.at(-1).m = x.m; } else paquets.push({ m: x.m, d: { ...x.d } }); cle = k; }
  const vu = {}, attente = {}, T = []; let dernierVolume = -99;
  paquets.forEach((x, i) => {
    Object.assign(attente, x.d); const volume = x.m - dernierVolume >= 5 || i === paquets.length - 1, d = {}; if (volume) dernierVolume = x.m;
    for (const [k, v] of Object.entries(attente)) {
      if (!tout && /\|moins de /.test(k)) continue; // le contraire du « plus de », gardé dans le fichier seulement
      if (!tout && k.startsWith('j|') && !JOUEUR_COURT.test(k)) { delete attente[k]; continue; }
      if (k.startsWith('o|') && !volume && !VIVES.has(k.slice(2))) continue; // les centaines de détails du site officiel : un point toutes les 5 min
      if (!tout && VOLUME.test(k) && !volume) continue; // passes et touches des joueurs : un point toutes les 5 min
      if (!tout && /^[ca]\|/.test(k) && v && vu[k] && Math.abs(v / vu[k] - 1) < 0.02) continue; // comparé à la dernière valeur écrite : une lente dérive finit par apparaître
      delete attente[k]; if (vu[k] !== v) d[k] = vu[k] = v;
    }
    const t = dire(d); if (t) T.push(`${x.m}e | ${t}`);
  });
  return T.join('\n');
}
/** `max` infini (matchs réels) : absolument tout, chaque valeur de chaque relevé. */
export function raconterTableau(L, max = 12_000) {
  if (!L.length) return ''; let t = ''; for (const [p, net] of [[0, 0], [2, 15], [5, 15], [5, 8], [10, 5], [15, 3]]) { t = rendre(L, p, net, max === Infinity); if (t.length <= max) break; }
  return `TABLEAU DU MATCH (un relevé toutes les 30 s, ${L.length} relevés, domicile-extérieur ; première ligne complète, puis seulement ce qui change ; cotes décimales) :\n${t}`;
}

// ---------- Archives : les derniers matchs de chaque équipe, toujours d'un jour ANTÉRIEUR
const norm = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
/** Équipe → ses matchs finis, préparé une fois par heure. `ms` : matchs de chargerMatchs (pronos.mjs). */
export function indexer(ms) { const I = new Map(); for (const m of ms) if (m.f && (m.s.at(-1)?.minute ?? 0) >= 80) for (const e of [0, 1]) { const k = norm(e ? m.away : m.home); if (!I.has(k)) I.set(k, []); I.get(k).push({ m, e }); } for (const l of I.values()) l.sort((a, b) => a.m.day.localeCompare(b.m.day)); return I; }
export function archives(I, m) {
  const nb = (x) => +x.toFixed(1), moy = (l) => (l.length ? nb(l.reduce((a, b) => a + b, 0) / l.length) : null);
  const de = (nom) => {
    const l = (I.get(norm(nom)) ?? []).filter((x) => x.m.day < m.day).slice(-10); if (!l.length) return null;
    const but = (x) => (x.e ? [x.m.f.goalsAway, x.m.f.goalsHome] : [x.m.f.goalsHome, x.m.f.goalsAway]), B = l.map(but), a = (x, t) => { const s = x.m.s.findLast((y) => y.minute <= t && (t > 45 || y.status === '1H')); return s && [s.home, s.away]; };
    const mt = l.map((x) => a(x, 45)).filter(Boolean), tard = l.map((x) => [x, a(x, 70)]).filter(([, s]) => s).map(([x, s]) => x.m.f.goalsHome + x.m.f.goalsAway - s[0] - s[1]), cotes = l.map((x) => x.m.s.at(-1).side).map((s, i) => s && (l[i].e ? [s.a, s.h] : [s.h, s.a])).filter(Boolean);
    return `${nom}, ${l.length} dernier(s) match(s) archivé(s) : ${l.slice(-5).map((x) => { const [p, c] = but(x); return `${p > c ? 'V' : p < c ? 'D' : 'N'} ${p}-${c} contre ${x.e ? x.m.home : x.m.away}`; }).join(', ')} ; buts ${moy(B.map((b) => b[0]))} pour ${moy(B.map((b) => b[1]))} contre, plus de 2,5 buts ${B.filter((b) => b[0] + b[1] > 2).length}/${l.length}, les deux marquent ${B.filter((b) => b[0] && b[1]).length}/${l.length}${mt.length ? `, but en 1re mi-temps ${mt.filter((s) => s[0] + s[1]).length}/${mt.length}` : ''}${tard.length ? `, but après la 70e ${tard.filter((n) => n > 0).length}/${tard.length}` : ''}${cotes.length ? `, tirs ${moy(cotes.map((s) => s[0][0]))}-${moy(cotes.map((s) => s[1][0]))}, cadrés ${moy(cotes.map((s) => s[0][1]))}-${moy(cotes.map((s) => s[1][1]))}, corners ${moy(cotes.map((s) => s[0][2]))}-${moy(cotes.map((s) => s[1][2]))}, jaunes ${moy(cotes.map((s) => s[0][3]))}-${moy(cotes.map((s) => s[1][3]))}` : ''}`;
  };
  const duels = (I.get(norm(m.home)) ?? []).filter((x) => x.m.day < m.day && norm(x.e ? x.m.home : x.m.away) === norm(m.away)).slice(-3).map(({ m: k }) => `${k.day} ${k.home} ${k.f.goalsHome}-${k.f.goalsAway} ${k.away}`);
  return [de(m.home), de(m.away), duels.length && `Déjà joué entre elles : ${duels.join(', ')}`].filter(Boolean);
}
/** Habitudes des joueurs d'un grand match (matchs précédents, par 90 min). `V` : valeurs apprises par joueurs.mjs. */
export function habitudes(m, V) {
  if (!m || !V) return ''; const l = [0, 1].map((e) => m.joueurs.filter((j) => j.e === e && j.poste !== 'Goalkeeper' && (j.tit || j.min > 0)).map((j) => [j, V.joueur(j)]).filter(([, v]) => v.min >= 450).sort((a, b) => b[1].xg90 - a[1].xg90).map(([j, v]) => `${j.nom} xG ${v.xg90.toFixed(2)}, cadrés ${v.tc90.toFixed(1)}, passes déc. attendues ${v.xa90.toFixed(2)}`));
  return l.flat().length ? `Habitudes des joueurs par 90 min, domicile : ${l[0].join(' ; ')}\nextérieur : ${l[1].join(' ; ')}` : '';
}

// ---------- Fichiers
/** Lignes d'un match jusqu'au relevé pronostiqué (`jusque`, heure ISO) : rien de ce qui suit. */
export function lireTableau(id, jusque = '9') { try { return fs.readFileSync(fichier(id), 'utf8').split('\n').flatMap((l) => { try { const x = JSON.parse(l); return x.t <= jusque ? [x] : []; } catch { return []; } }); } catch { return []; } }
/** Fiche complète d'un grand match, relue toutes les 30 s par le tableau : { at, id365, m } ou null. */
export function lireFiche(id) { try { return JSON.parse(fs.readFileSync(fiche(id), 'utf8')); } catch { return null; } }

async function tourner() {
  process.on('disconnect', () => process.exit(0)); // lancé par le serveur : s'arrête avec lui
  const parler = (x) => console.log(new Date().toISOString().slice(0, 19), x);
  await new Promise((ok) => net.createServer().once('error', () => { parler('tableau déjà lancé'); process.exit(0); }).listen(4175, '127.0.0.1', ok)); // verrou : un seul programme écrit
  const { enCours, lireMatch } = await import('./joueurs.mjs'), etats = new Map(), ranges = new Set(); let pause = 0, dit = '', heure = '', occupe = false; fs.mkdirSync(FICHES, { recursive: true }); parler('Tableau des matchs démarré');
  for (;;) {
    const debut = Date.now(); let n = 0, avecFiche = 0; try {
      const tousSuivis = JSON.parse(fs.readFileSync(SUIVIS, 'utf8')), suivis = tousSuivis.filter(([, t]) => !t.done && t.lastSample && t.match.home.trim() && t.match.away.trim() && debut - Date.parse(t.lastSample.ts) < 6 * 60_000).map(([k, t]) => ({ id: `${t.day}|${k}`, ...t.match, s: t.lastSample }));
      const grands = suivis.filter(GRAND), fiches = new Map();
      if (suivis.length && debut >= pause) try {
        const tous = await enCours(), vifs = tous.filter((k) => k.grand); await Promise.all(grands.map(async (g) => { const v = vifs.find((k) => memeNom(k.dom, g.home) && memeNom(k.ext, g.away)) ?? vifs.find((k) => memeNom(k.dom, g.home) || memeNom(k.ext, g.away)); if (!v) return; const m = await lireMatch(v.id); fiches.set(g.id, m); fs.writeFileSync(fiche(g.id) + '.tmp', JSON.stringify({ at: Date.now(), id365: v.id, m })); fs.renameSync(fiche(g.id) + '.tmp', fiche(g.id)); }));
        if (!occupe) { // tous les autres matchs : 6 à la fois, 15 secondes au plus, sans jamais retarder le relevé
          const file = relier(suivis.filter((g) => !GRAND(g)).map((g) => ({ ...g, minute: g.s.minute })), tous.map((k) => ({ ...k, home: k.dom, away: k.ext }))); occupe = true;
          const lire = async () => { for (let x; (x = file.shift());) try { fiches.set(x.m.id, await lireMatch(x.v.id)); } catch (e) { if (/HTTP (403|429)/.test(e.message)) { file.length = 0; pause = Date.now() + 1_800_000; parler(`fiches : ${e.message}, pause de 30 minutes`); } } };
          await Promise.race([Promise.all(Array.from({ length: 6 }, lire)).finally(() => { occupe = false; }), new Promise((ok) => setTimeout(ok, 15_000))]);
        }
        dit = '';
      } catch (e) { pause = Date.now() + (/HTTP (403|429)/.test(e.message) ? 1_800_000 : 60_000); if (dit !== e.message) parler(`joueurs : ${dit = e.message}`); }
      const radar = lireRadar(), D = lireDernieres(), t = new Date().toISOString();
      for (const g of suivis) {
        if (!etats.has(g.id)) { const e = {}; for (const x of lireTableau(g.id)) Object.assign(e, x.d); etats.set(g.id, e); fs.mkdirSync(path.dirname(fichier(g.id)), { recursive: true }); } // reprise après un redémarrage
        const f = fiches.get(g.id), m = f?.score.join('-') === `${g.s.home}-${g.s.away}` ? f : null, rd = trouverRadar(radar, g, g.s), a = cotesDe(D, g.id, g.s), c = a?.q ? a : null, e = etats.get(g.id);
        if (m) avecFiche++;
        const d = changes(e, ligne({ s: g.s, rd, c, m }), [rd?.cotes && 'c|', c && 'a|'].filter(Boolean)); Object.assign(e, d);
        fs.appendFileSync(fichier(g.id), JSON.stringify({ t, m: g.s.minute, d }) + '\n'); n++;
      }
      for (const id of etats.keys()) if (!suivis.some((g) => g.id === id)) etats.delete(id);
      // Match fini : ses tendances vont dans les fiches des deux équipes et de leurs joueurs ; trois par tour, pour ne jamais retarder un relevé.
      for (const [k, x] of tousSuivis.filter(([k, x]) => x.done && x.match.home.trim() && x.match.away.trim() && !ranges.has(`${x.day}|${k}`)).slice(0, 3)) { const id = `${x.day}|${k}`; ranges.add(id); try { const f = GRAND(x.match) && lireFiche(id)?.m, w = ranger({ jour: x.day, ...x.match, reel: GRAND(x.match), ...(f?.dom && f.ext ? { noms: [f.dom, f.ext] } : {}) }, lireTableau(id)); if (w) parler(`${k} : ${w} fiche(s) équipe et joueurs mises à jour`); } catch (e) { parler(`fiches de ${k} : ${e.message.slice(0, 150)}`); } }
    } catch (e) { parler(`erreur : ${e.message.slice(0, 200)}`); }
    if (heure !== (heure = new Date().toISOString().slice(0, 13))) parler(`${n} match(s) relevé(s), ${avecFiche} avec fiche complète, en ${Date.now() - debut} ms`);
    await new Promise((ok) => setTimeout(ok, Math.max(1000, 30_000 - (Date.now() - debut))));
  }
}

function test() {
  const s = { minute: 10, home: 1, away: 0, possessionHome: 55, side: { h: [3, 1, 2, 0], a: [1, 0, 0, 1] }, more: { Attacks: [20, 11], Nouvelle: [1, 0] } }, rd = { stats: { danger: [12, 5], pen: [0, 0] }, cotes: { 'M|O|2.5': 1.9 } }, c = { st: { attaques: [21, 11] }, q: { 'buts>2.5': { c: [1.88, 1.9] }, 'corners>8.5': { c: [1.7, 2] } } };
  const m = { equipe: { Attacks: [22, 11] }, espn: { equipe: { saves: [1, null], wonCorners: [2, 0] } }, joueurs: [{ nom: 'Saka', e: 0, min: 10, t: 2, pa: 5, paT: 7, note: 7.1 }, { nom: 'Banc', e: 1, min: 0, t: 1 }] }, d = ligne({ s, rd, c, m });
  assert.deepEqual([d['s|score'], d['s|tirs'], d['s|possession'], d['s|attaques'], d['s|Nouvelle'], d['r|attaques dangereuses'], d['r|penaltys'], d['r|attaques'], d['c|plus de 2.5 but(s)'], d['a|plus de 2.5 but(s)'], d['a|plus de 8.5 corners'], d['e|wonCorners'], d['e|saves'], d['j|dom Saka|passes'], d['j|ext Banc|tirs']], ['1-0', '3-1', '55-45', '22-11', '1-0', '12-5', undefined, '21-11', 1.9, undefined, 1.7, '2-0', undefined, '5/7', undefined]);
  assert.deepEqual(changes({ a: 1, 'c|x': 2, 'a|y': 3 }, { a: 1, b: 2 }, ['c|']), { b: 2, 'c|x': null }); assert.deepEqual(changes({ 'c|x': null }, {}, ['c|']), {});
  const L = [{ t: '1', m: 10, d }, { t: '2', m: 10, d: {} }, { t: '3', m: 11, d: { 's|tirs': '4-1', 'c|plus de 2.5 but(s)': 1.88, 'j|dom Saka|passes': '6/8' } }, { t: '4', m: 12, d: { 'c|plus de 2.5 but(s)': 1.8, 'j|dom Saka|tirs': 3 } }, { t: '5', m: 40, d: { 'c|plus de 2.5 but(s)': null } }], r = raconterTableau(L).split('\n');
  assert.equal(r[2], '11e | tirs 4-1'); assert.equal(r[3], '12e | [cotes] plus de 2.5 but(s) 1.8 [dom Saka] tirs 3'); assert.equal(r[4], '40e | [cotes] plus de 2.5 but(s) suspendu'); assert.equal(r.length, 5); assert.equal(raconterTableau(L, Infinity).split('\n')[2], '11e | tirs 4-1 [cotes] plus de 2.5 but(s) 1.88 [dom Saka] passes 6/8'); assert.equal(raconterTableau([]), '');
  const F = [{ t: '1', m: 10, d: ligne({ s, m: { ...m, officiel: { equipe: { xG: [0.4, 0.1], attLfTotal: [2, 0] } } } }) }, { t: '2', m: 11, d: { 'o|xG': '0.5-0.1', 'o|attLfTotal': '3-0' } }, { t: '3', m: 12, d: {} }, { t: '4', m: 13, d: { 's|tirs': '5-1' } }], tf = raconterTableau(F, Infinity).split('\n');
  assert(tf[1].includes('[site officiel] xG 0.4-0.1, attLfTotal 2-0')); assert(tf[2].includes('xG 0.5-0.1') && !tf[2].includes('attLfTotal')); assert(tf[3].includes('attLfTotal 3-0')); // le détail attend le point suivant, il n'est pas perdu
  assert(!raconterTableau(F).includes('passes 5/7') && raconterTableau(F).includes('[dom Saka] tirs 2'));
  assert(raconterTableau(Array.from({ length: 180 }, (_, i) => ({ t: String(i).padStart(3, '0'), m: Math.floor(i / 2), d: { 's|attaques': `${i}-0`, 's|passes': `${i * 4}-0` } })), 3500).length < 3700);
  const k = (day, home, away, h, a, m70) => ({ day, home, away, f: { goalsHome: h, goalsAway: a }, s: [{ minute: 45, status: '1H', home: 0, away: 0 }, { minute: 70, status: '2H', home: m70[0], away: m70[1] }, { minute: 90, status: '2H', home: h, away: a, side: { h: [10, 4, 6, 1], a: [8, 2, 3, 2] } }] });
  const A = archives(indexer([k('2026-01-01', 'A', 'B', 2, 1, [1, 1]), k('2026-01-05', 'C', 'A', 3, 0, [3, 0]), k('2026-01-09', 'A', 'B', 9, 9, [9, 9])]), { home: 'A', away: 'B', day: '2026-01-09' });
  assert.equal(A.length, 3); assert(A[0].startsWith('A, 2 dernier(s) match(s) archivé(s) : V 2-1 contre B, D 0-3 contre C ; buts 1 pour 2 contre')); assert(A[0].includes('but après la 70e 1/2') && A[0].includes('corners 4.5-4.5')); assert(!A.join().includes('9-9 contre')); assert.deepEqual(archives(new Map(), { home: 'A', away: 'B', day: '2026-01-09' }), []);
  assert.equal(habitudes(null, null), ''); console.log('tableau : tests bons');
}
if (path.basename(process.argv[1] ?? '') === 'tableau.mjs') {
  if (process.argv[2] === '--test') test();
  else if (process.argv[2] === '--voir') { const j = fs.readdirSync(TAB).filter((x) => /^\d{4}/.test(x)).sort().at(-1); for (const f of fs.readdirSync(path.join(TAB, j)).filter((x) => x.toLowerCase().includes((process.argv[3] ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_')))) console.log(`\n== ${f}\n${raconterTableau(fs.readFileSync(path.join(TAB, j, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)))}`); }
  else tourner(); // sans « await » : joueurs.mjs dépend indirectement de ce fichier, les deux s'attendraient
}
