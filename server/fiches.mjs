// FICHES ÉQUIPES ET JOUEURS (PC) : à la fin de chaque match, le tableau relevé toutes les 30 s est résumé et rangé dans
//   <adlane-server>/fiches/equipes/<équipe>.json            ses derniers matchs : valeurs finales, quart d'heure par quart d'heure, et ses tendances
//   <adlane-server>/fiches/joueurs/<équipe>/<joueur>.json   pareil pour chaque joueur : match entier et 1re mi-temps
// Rangé par tableau.mjs, lu par pronos.mjs (direFiches) pour les matchs suivants. Toutes les statistiques sont gardées ; les cotes restent dans le tableau.
//   node fiches.mjs --test
//   node fiches.mjs --rattraper        range tous les tableaux déjà enregistrés
//   node fiches.mjs --voir "Arsenal"
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
/** Une statistique absente vaut zéro : le joueur a joué, il ne l'a pas faite. « réussis/tentés » est gardé en deux nombres. */
export function tendancesJoueur(ms) {
  const f = (quand) => { const K = new Set(ms.flatMap((m) => Object.keys(m[quand]))), v = (x) => String(x ?? 0).split('/').map(Number); return Object.fromEntries([...K].map((k) => { const l = ms.map((m) => v(m[quand][k])), t = l.some((p) => p.length > 1); if (k === 'note') { const n = l.map((p) => p[0]).filter(Boolean); return [k, n.length ? moy(n) : 0]; } return [k, t ? [moy(l.map((p) => p[0])), moy(l.map((p) => p[1] ?? 0))] : moy(l.map((p) => p[0]))]; })); };
  return { matchs: ms.length, parMatch: f('fin'), parMiTemps1: f('mt') };
}
/** Ajoute un match à une fiche : un seul par jour (le même match arrive parfois sous deux noms), le mieux suivi gagne. */
function ajouter(f, tete, x, tendances) {
  const v = lire(f), l = v?.matchs ?? [], deja = l.find((m) => m.jour === x.jour); if (deja && (deja.releves > x.releves || JSON.stringify(deja) === JSON.stringify(x))) return false;
  const matchs = [...l.filter((m) => m.jour !== x.jour), x].sort((a, b) => a.jour.localeCompare(b.jour)).slice(-GARDES);
  ecrire(f, { ...tete, tendances: tendances(matchs), matchs }); return true;
}
/** Range un match fini. `g` : { jour, home, away, league }. Renvoie le nombre de fiches écrites. */
export function ranger(g, L, D = DOSSIER) {
  const r = resumer(L); if (!r) return 0; let n = 0;
  for (const e of [0, 1]) {
    const nom = e ? g.away : g.home, base = { jour: g.jour, ligue: g.league, contre: e ? g.home : g.away, lieu: e ? 'ext' : 'dom', score: r.score && tourner(r.score, e), releves: r.releves };
    n += ajouter(path.join(D, 'equipes', `${cle(nom)}.json`), { nom }, { ...base, fin: retourner(r.fin, e), quarts: r.quarts.map((q) => ({ ...q, d: retourner(q.d, e) })) }, tendancesEquipe);
    for (const [k, j] of Object.entries(r.joueurs)) if (k.startsWith(e ? 'ext|' : 'dom|')) n += ajouter(path.join(D, 'joueurs', cle(nom), `${cle(k.slice(4))}.json`), { nom: k.slice(4), equipe: nom }, { ...base, ...j }, tendancesJoueur);
  } return n;
}

// ---------- Ce que Claude lit : jamais le jour même, et deux matchs au moins (un seul match n'est pas une tendance)
const PAR_MATCH = ['r|attaques dangereuses', 's|xG', 's|grosses occasions', 's|tirs dans la surface', 's|passes vers le dernier tiers', 's|possession', 's|ballons gagnés haut', 's|fautes', 's|hors-jeu'], PAR_QUART = ['buts', 's|tirs', 's|corners', 'r|attaques dangereuses', 's|xG', 's|fautes', 's|jaunes'], DU_JOUEUR = ['buts', 'tirs', 'cadrés', 'xG', 'passes clés', 'fautes'];
export function direFiches(m, D = DOSSIER) {
  const nb = (x) => +x.toFixed(1), dit = (K, o) => K.filter((k) => o[k] && o[k][0] + o[k][1] > 0).map((k) => `${k.replace(/^.\|/, '')} ${o[k].map((x) => (k === 's|xG' ? x : nb(x))).join('-')}`).join(', ');
  return [m.home, m.away].map((nom) => {
    const avant = (l) => (l ?? []).filter((x) => x.jour < m.day).slice(-10), ms = avant(lire(path.join(D, 'equipes', `${cle(nom)}.json`))?.matchs); if (ms.length < 2) return null; const T = tendancesEquipe(ms), d = path.join(D, 'joueurs', cle(nom));
    const J = (fs.existsSync(d) ? fs.readdirSync(d) : []).filter((f) => f.endsWith('.json')).map((f) => lire(path.join(d, f))).filter(Boolean).map((j) => ({ nom: j.nom, l: avant(j.matchs) })).filter((j) => j.l.length >= 2).map((j) => ({ ...j, t: tendancesJoueur(j.l).parMatch })).sort((a, b) => (b.t.tirs ?? 0) - (a.t.tirs ?? 0)).slice(0, 5).filter((j) => j.t.tirs > 0);
    return [`${nom}, fiche sur ${ms.length} matchs suivis (pour-contre, par match) : ${dit(PAR_MATCH, T.parMatch)}`, `par quart d'heure : ${T.parQuart.map((q) => [q, dit(PAR_QUART, q.d)]).filter(([, t]) => t).map(([q, t]) => `${q.de}-${q.a === 90 ? 'fin' : `${q.a}e`} ${t}`).join(' ; ')}`, J.length && `joueurs (par match) : ${J.map((j) => `${j.nom} (${j.l.length} matchs) ${DU_JOUEUR.filter((k) => j.t[k]).map((k) => `${k} ${[j.t[k]].flat().map(nb).join('/')}`).join(', ')}`).join(' ; ')}`].filter(Boolean).join('\n');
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
  ranger(g('2026-01-01', 'Arsenal', 'Spurs FC'), L.slice(1), D); assert.equal(lire(path.join(D, 'equipes', 'arsenal.json')).matchs.length, 1); // même jour, moins bien suivi
  ranger(g('2026-01-08', 'Chelsea', 'Arsenal'), L, D); const a = lire(path.join(D, 'equipes', 'arsenal.json')); assert.deepEqual([a.matchs.length, a.matchs[1].lieu, a.matchs[1].fin['s|tirs'], a.tendances.parMatch['s|tirs']], [2, 'ext', [3, 9], [6, 6]]);
  const s = lire(path.join(D, 'joueurs', 'arsenal', 'saka.json')); assert.deepEqual([s.equipe, s.matchs[0].fin.passes, s.matchs[0].mt.passes, s.tendances.parMatch.passes], ['Arsenal', '95/100', '45/50', [95, 100]]);
  const t = direFiches({ home: 'Arsenal', away: 'Chelsea', day: '2026-01-15' }, D); assert.equal(t.length, 1); assert(t[0].startsWith('Arsenal, fiche sur 2 matchs') && t[0].includes('possession 50-50') && t[0].includes('75-fin buts 0.5-0.5')); // Chelsea : un seul match, rien
  assert.deepEqual(direFiches({ home: 'Arsenal', away: 'Chelsea', day: '2026-01-08' }, D), []); // jamais le jour même
  fs.rmSync(D, { recursive: true }); console.log('fiches : tests bons');
}
if (path.basename(process.argv[1] ?? '') === 'fiches.mjs') {
  if (process.argv[2] === '--test') test();
  else if (process.argv[2] === '--rattraper') void (async () => { // pas d'attente au premier niveau : tableau.mjs importe ce fichier
    const { ligne, lireTableau } = await import('./tableau.mjs'), { chargerMatchs } = await import('./pronos.mjs'), { lireMatchs } = await import('./joueurs.mjs'), { relier } = await import('./cotes-agent.mjs');
    const G = new Map(); for (const c of lireMatchs()) { const d = c.date.slice(0, 10); if (!G.has(d)) G.set(d, []); G.get(d).push({ home: c.dom, away: c.ext, c }); }
    const jours = Map.groupBy(chargerMatchs().filter((m) => m.f && (m.s.at(-1)?.minute ?? 0) >= 85 && m.home?.trim() && m.away?.trim()), (m) => m.day); let k = 0, avec = 0, riches = 0; attente = new Map();
    for (const jour of [...jours.keys()].sort()) {
      const ms = jours.get(jour), grands = new Map(relier(ms.map((m) => ({ id: m.id, home: m.home, away: m.away })), G.get(jour) ?? []).map((x) => [x.m.id, x.v.c]));
      for (const m of ms) {
        const T = lireTableau(m.id), c = grands.get(m.id), L = m.s.map((s) => ({ t: s.ts, m: s.minute, d: ligne({ s }) })), g = { jour, home: m.home, away: m.away, league: m.league };
        if (T.length > L.length / 2 && resumer(T)) { riches++; k += ranger(g, T) > 0; continue; } // tableau complet
        if (c) { avec++; const f = L.at(-1); L.push({ t: f.t, m: Math.max(90, f.m), d: ligne({ s: { ...m.s.at(-1), minute: 90 }, m: { equipe: c.equipe, joueurs: c.joueurs } }) }); } // grand match : les joueurs, archivés à la fin
        k += ranger(g, L) > 0;
      }
    } const F = attente; attente = null; for (const [f, x] of F) ecrire(f, x); console.log(`${k} match(s) rangé(s) (${riches} avec le tableau complet, ${avec} avec les joueurs archivés), ${F.size} fiche(s)`); process.exit();
  })(); else for (const e of ['equipes']) for (const f of fs.readdirSync(path.join(DOSSIER, e)).filter((x) => x.includes(cle(process.argv[3] ?? '')))) console.log(direFiches({ home: lire(path.join(DOSSIER, e, f)).nom, away: '', day: '9' }).join('\n') || `${f} : un seul match`);
}
