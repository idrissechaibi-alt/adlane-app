// AGENT DES COTES (PC) : programme autonome, sans Claude. Lit les cotes affichées publiquement pour les matchs suivis et les transmet
// aux pronos (<adlane-server>/cotes/agent/dernieres.json). LECTURE SEULE : aucun compte, aucun pari, jamais de connexion.
// Les sites sont dans <adlane-server>/cotes-agent.json : { "sites": [{ "nom": "...", "type": "zip" | "echange", "base": "https://..." }] }.
// Un site qui refuse les robots (robots.txt, 403, 429) est laissé tranquille : ni miroir, ni relais, ni déguisement.
//   node cotes-agent.mjs            tourne sans fin (lancé par le serveur)
//   node cotes-agent.mjs --une-fois un seul tour, affiché, rien d'écrit
//   node cotes-agent.mjs --test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { etatCote, garder } from './signaux-cotes.mjs';

const RACINE = process.env.ADLANE_SERVER_DIR || path.join(os.homedir(), 'adlane-server');
const SITES = path.join(RACINE, 'cotes-agent.json'), DOSSIER = path.join(RACINE, 'cotes', 'agent');
export const DERNIERES = path.join(DOSSIER, 'dernieres.json');
const SUIVIS = path.join(process.env.ADLANE_DATA_DIR || path.join(RACINE, 'data'), 'app-adlane', 'kv', '_40server_5Ftracked');
const PAR_TOUR = 24; // matchs relus par tour de 30 s et par site : grands matchs d'abord, puis le plus ancien
const GRAND = /premier league|laliga|la liga|serie a|bundesliga|ligue 1|champions league/i;
const dire = (t) => console.log(`${new Date().toISOString().slice(0, 19)} ${t}`);
const lgt = (p) => Math.log(p / (1 - p)), sig = (z) => 1 / (1 + Math.exp(-z));

// ---------- Noms
const mots = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((m) => m.length > 2 && !/^(fc|afc|the|club|united|city|town|real|sporting|athletic|atletico|deportivo)$/.test(m));
const genreEquipe = (s) => { const t = s.toLowerCase(), a = /\bu ?-?(1[5-9]|2[0-3])\b/.exec(t); return `${a ? a[1] : ''}${/femmes|women|feminin|\(w\)|\(f\)/.test(t) ? 'f' : ''}${/\b(ii|b|2)$|reserve|réserve/.test(t) ? 'b' : ''}`; };
/** Même équipe sous deux écritures (« Benfica B » / « S.L. Benfica II »), jamais une équipe de jeunes ou réserve prise pour la première. */
export function memeNom(a, b) {
  if (genreEquipe(a) !== genreEquipe(b)) return false; if (a.trim().toLowerCase() === b.trim().toLowerCase()) return true;
  const x = mots(a), y = mots(b); return x.some((u) => y.some((v) => (u.length >= 4 && v.length >= 4 ? u.startsWith(v.slice(0, 6)) || v.startsWith(u.slice(0, 6)) : u === v)));
}

// ---------- Lecture d'un tableau de cotes
/** Probabilités sans la marge du site ; null si le tableau est incomplet ou absurde. */
export function sansMarge(cotes) { if (cotes.some((c) => !(c > 1 && c < 60))) return null; const s = cotes.reduce((a, c) => a + 1 / c, 0); return s > 1 && s < 1.25 ? cotes.map((c) => 1 / c / s) : null; }
/** Marchés de type « zip » → { question du calcul : { p, c: [cote oui, cote non] } }. `quoi` : but, corners, cartons ou fautes. */
export function lireZip(GE, quoi = 'buts') {
  const C = {}, r = {}; for (const g of GE ?? []) for (const col of g.E ?? []) for (const e of col) if (!e.B) C[`${g.G}:${e.T}:${e.P ?? ''}`] = e.C;
  const duo = (q, a, b) => { const p = sansMarge([C[a], C[b]].map((c) => c ?? 0)); if (p && p[0] > 0.03 && p[0] < 0.97) r[q] = { p: p[0], c: [C[a], C[b]] }; };
  const [tot, d, e] = { buts: ['buts', 'dom', 'ext'], corners: ['corners', 'cd', 'ce'], cartons: ['cartons'], fautes: ['fautes'] }[quoi];
  for (const k in C) { const [g, t, l] = k.split(':'); if (!/\.5$/.test(l)) continue; if (g === '17' && t === '9') duo(`${tot}>${l}`, k, `17:10:${l}`); if (d && g === '15' && t === '11') duo(`${d}>${l}`, k, `15:12:${l}`); if (e && g === '62' && t === '13') duo(`${e}>${l}`, k, `62:14:${l}`); }
  if (quoi === 'buts') { duo('btts', '19:180:', '19:181:'); const t = [1, 2, 3].map((i) => C[`1:${i}:`] ?? 0), p = sansMarge(t); if (p) for (const [q, i] of [['dom', 0], ['nul', 1], ['ext', 2]]) if (p[i] > 0.03 && p[i] < 0.97) r[q] = { p: p[i], c: [t[i], null] }; }
  return r;
}
/** Bourse de paris : milieu entre le prix d'achat et de vente ; ignoré quand l'écart est trop large pour vouloir dire quelque chose. */
export function lireEchange(marches, contrats, prix) {
  const r = {}; for (const m of marches) {
    const l = m.market_type.param, q = { WINNER_3_WAY: { HOME: 'dom', DRAW: 'nul', AWAY: 'ext' }, OVER_UNDER: { OVER: `buts>${l}` }, HOME_TEAM_OVER_UNDER: { OVER: `dom>${l}` }, AWAY_TEAM_OVER_UNDER: { OVER: `ext>${l}` }, BOTH_TEAMS_TO_SCORE: { YES: 'btts' } }[m.market_type.name]; if (!q || (l && !/\.5$/.test(l))) continue;
    for (const c of contrats) { const k = c.market_id === m.id && q[c.contract_type?.name]; if (!k) continue; const a = prix[c.id]?.bids?.[0]?.price, v = prix[c.id]?.offers?.[0]?.price; if (a > 0 && v > a && v - a <= 600) { const p = (a + v) / 20_000; if (p > 0.03 && p < 0.97) r[k] = { p }; } }
  } return r;
}
/** Accord entre les sites : moyenne ; un marché où ils se contredisent (plus de 12 points) est écarté, l'un des deux est en retard. */
export function accord(sources) {
  const r = {}; for (const q of new Set(sources.flatMap((s) => Object.keys(s)))) { const l = sources.map((s) => s[q]).filter(Boolean), P = l.map((x) => x.p); if (Math.max(...P) - Math.min(...P) > 0.12) continue; const c = l.find((x) => x.c)?.c; r[q] = { p: +sig(P.reduce((a, p) => a + lgt(p), 0) / P.length).toFixed(4), n: P.length, ...(c ? { c } : {}) }; } return r;
}

// ---------- Côté pronos
export function lireDernieres() { try { return JSON.parse(fs.readFileSync(DERNIERES, 'utf8')); } catch { return {}; } }
/** Cotes valables pour ce relevé (moins de 2 min, même score). `decale` : le site a déjà vu un but que notre relevé n'a pas. */
export function cotesDe(D, id, s, maintenant = Date.now()) {
  const c = D[id]; if (!c || maintenant - Date.parse(c.at) > 120_000) return null; const [h, a] = c.score.split('-').map(Number);
  if (h === s.home && a === s.away) return c; return h + a > s.home + s.away ? { decale: true } : null;
}
// Choix de l'utilisateur (26/12) : les cotes ne pèsent plus que 20 % (90 % avant). Rejoué sur 151 matchs réglés : erreur 0,2129 au lieu de 0,2096, réussite des
// paris inchangée (62 %). Sur 408 matchs de novembre les cotes seules étaient plus justes que l'ancien calcul (z 4,8) : à revoir si la réussite baisse.
const POIDS_COTES = 0.2;
export const fondre = (nous, cotes) => sig((1 - POIDS_COTES) * lgt(Math.min(0.98, Math.max(0.02, nous))) + POIDS_COTES * lgt(cotes));
/** Ajoute à chaque question la probabilité des cotes (`pc`), la cote réellement proposée [oui, non] et son mouvement (`mv`, noté pour le test fictif). */
export const avecCotes = (q, c, x = null) => (c?.q ? q.map((k) => { const mv = x && etatCote(c.h, k, x); return { ...k, ...(c.q[k.id] ? { pc: c.q[k.id].p, ...(c.q[k.id].c ? { cote: c.q[k.id].c } : {}) } : {}), ...(mv ? { mv } : {}) }; }) : q);

// ---------- Réseau
const etats = new Map(); // site → { regles, reglesLe, pause }
async function prendre(site, chemin) {
  const r = await fetch(site.base + chemin, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (compatible; lecteur-de-cotes/1.0)' }, signal: AbortSignal.timeout(12_000) });
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { refus: [401, 403, 429, 451].includes(r.status) }); return r.json();
}
/** robots.txt : le chemin est-il permis à tous les robots ? */
export function permis(robots, chemin) {
  const regles = []; let nous = false, groupe = false; for (const l of robots.split(/\r?\n/)) { const m = /^\s*(user-agent|allow|disallow)\s*:\s*(.*?)\s*(#.*)?$/i.exec(l); if (!m) continue; if (/^user/i.test(m[1])) { if (!groupe) nous = false; groupe = true; if (m[2] === '*') nous = true; } else { groupe = false; if (nous && m[2]) regles.push([/^a/i.test(m[1]), m[2]]); } }
  let ok = true, long = -1; for (const [a, r] of regles) if (new RegExp('^' + r.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\$$/, '$')).test(chemin) && r.length >= long) { ok = a || (ok && r.length === long); long = r.length; } return ok;
}
const CHEMIN = { zip: '/service-api/LiveFeed/Get1x2_VZip?sports=1&count=300&lng=en&mode=4&getEmpty=true', echange: '/v3/events/?type_domain=football&type_scope=single_event&state=live&limit=100' };
async function autorise(site, e) {
  if (Date.now() - (e.reglesLe ?? 0) < 24 * 3_600_000) return e.regles; e.reglesLe = Date.now();
  const r = await fetch(site.base + '/robots.txt', { signal: AbortSignal.timeout(12_000) }).catch(() => null);
  if (!r) { e.reglesLe = 0; throw new Error('site injoignable'); }
  e.regles = r.status === 404 || (r.ok && permis(await r.text(), CHEMIN[site.type])); if (!e.regles) dire(`${site.nom} : robots refusés, site laissé tranquille (revérifié demain)`); return e.regles;
}
/** Exécute f sur la liste, trois à la fois. */
async function parTrois(l, f) { const file = [...l]; await Promise.all([0, 1, 2].map(async () => { while (file.length) await f(file.shift()); })); }
const luLe = new Map(); // `site|match` → dernière lecture
const choisir = (site, l) => l.sort((a, b) => GRAND.test(b.m.league) - GRAND.test(a.m.league) || (luLe.get(`${site.nom}|${a.m.id}`) ?? 0) - (luLe.get(`${site.nom}|${b.m.id}`) ?? 0)).slice(0, PAR_TOUR);
/** Rattache les matchs du site aux nôtres : les deux équipes, et un seul candidat. */
export function relier(matchs, siens) { const r = [], pris = new Map(); for (const v of siens) { const l = matchs.filter((m) => memeNom(m.home, v.home) && memeNom(m.away, v.away) && (v.minute == null || Math.abs(v.minute - m.minute) <= 8)); if (l.length === 1) { r.push({ m: l[0], v }); pris.set(l[0].id, (pris.get(l[0].id) ?? 0) + 1); } } return r.filter((x) => pris.get(x.m.id) === 1); }
const STATS = { 45: 'attaques', 58: 'attaques dangereuses' };
const marchesEchange = new Map(); // évènement → { at, marches, contrats }
const LIRE = {
  async zip(site, matchs) {
    const l = (await prendre(site, CHEMIN.zip)).Value ?? [], R = new Map();
    const siens = l.filter((v) => v.SC && [1, 2].includes(v.SC.CP)).map((v) => ({ home: v.O1 ?? '', away: v.O2 ?? '', minute: (v.SC.TS ?? 0) / 60, v }));
    await parTrois(choisir(site, relier(matchs, siens)), async ({ m, v: { v } }) => {
      const jeu = async (id) => (await prendre(site, `/service-api/LiveFeed/GetGameZip?id=${id}&lng=en&isSubGames=true&GroupEvents=true&countevents=250&grMode=4`)).Value;
      const g = await jeu(v.I); if (!g?.SC) return; luLe.set(`${site.nom}|${m.id}`, Date.now()); const q = lireZip(g.GE), at = Date.now(), fs1 = g.SC.FS ?? {};
      for (const [nom, quoi] of [['Corners', 'corners'], ['Yellow Cards', 'cartons'], ['Fouls', 'fautes']]) { const s = (g.SG ?? []).find((x) => x.TG === nom && !x.PN); if (s) Object.assign(q, lireZip((await jeu(s.I))?.GE, quoi)); }
      const st = {}; for (const s of g.SC.ST?.[0]?.Value ?? []) if (STATS[s.ID]) st[STATS[s.ID]] = [Number(s.S1), Number(s.S2)];
      R.set(m.id, { at, q, score: `${fs1.S1 ?? 0}-${fs1.S2 ?? 0}`, sec: g.SC.TS, st });
    }); return R;
  },
  async echange(site, matchs) {
    const l = (await prendre(site, CHEMIN.echange)).events ?? [], R = new Map();
    const siens = l.flatMap((v) => { const i = v.name.indexOf(' vs '); return i > 0 ? [{ home: v.name.slice(0, i), away: v.name.slice(i + 4), v }] : []; });
    await parTrois(choisir(site, relier(matchs, siens)), async ({ m, v: { v } }) => {
      let k = marchesEchange.get(v.id); if (!k || Date.now() - k.at > 10 * 60_000) {
        const marches = (await prendre(site, `/v3/events/${v.id}/markets/`)).markets.filter((x) => /^(WINNER_3_WAY|OVER_UNDER|HOME_TEAM_OVER_UNDER|AWAY_TEAM_OVER_UNDER|BOTH_TEAMS_TO_SCORE)$/.test(x.market_type?.name)); if (!marches.length) return;
        k = { at: Date.now(), marches, contrats: (await prendre(site, `/v3/markets/${marches.map((x) => x.id).join(',')}/contracts/`)).contracts }; marchesEchange.set(v.id, k);
      }
      R.set(m.id, { at: Date.now(), q: lireEchange(k.marches, k.contrats, await prendre(site, `/v3/markets/${k.marches.map((x) => x.id).join(',')}/quotes/`)) }); luLe.set(`${site.nom}|${m.id}`, Date.now());
    }); return R;
  },
};
function suivis() {
  return JSON.parse(fs.readFileSync(SUIVIS, 'utf8')).flatMap(([k, t]) => (t.done || !t.lastSample || !t.match.home.trim() || !t.match.away.trim() || Date.now() - Date.parse(t.lastSample.ts) > 6 * 60_000 ? [] : [{ id: `${t.day}|${k}`, home: t.match.home, away: t.match.away, league: `${t.match.league}`, minute: t.lastSample.minute }]));
}
/** Un tour : chaque site à part, une panne de l'un n'arrête pas l'autre. Le score vient d'un site « zip » : sans lui, les cotes ne sont pas utilisées. */
async function tour(sites, avant) {
  const matchs = suivis(), lus = await Promise.all(!matchs.length ? [] : sites.map(async (site) => {
    const e = etats.get(site.nom) ?? { pause: 0, dit: '' }; etats.set(site.nom, e); if (Date.now() < e.pause) return null;
    try { if (!(await autorise(site, e))) return null; const r = await LIRE[site.type](site, matchs); if (e.dit) { dire(`${site.nom} : de nouveau lu`); e.dit = ''; } return r; }
    catch (x) { e.pause = Date.now() + (x.refus ? 30 : 5) * 60_000; if (e.dit !== x.message) { e.dit = x.message; dire(`${site.nom} : ${x.message}, nouvel essai dans ${x.refus ? 30 : 5} min`); } return null; }
  }));
  const D = Object.fromEntries(Object.entries(avant).filter(([, c]) => Date.now() - Date.parse(c.at) < 10 * 60_000));
  for (const m of matchs) { const l = lus.map((R) => R?.get(m.id)).filter(Boolean), z = l.find((x) => x.score); if (!z) continue; const c = { at: new Date(z.at).toISOString(), score: z.score, sec: z.sec, st: z.st, sites: l.length, q: accord(l.map((x) => x.q)) }; D[m.id] = { ...c, h: garder(avant[m.id]?.h, c) }; }
  return { D, matchs: matchs.length };
}
async function tourner() {
  process.on('disconnect', () => process.exit(0)); // lancé par le serveur : s'arrête avec lui
  await new Promise((ok) => net.createServer().once('error', () => { dire('agent déjà lancé'); process.exit(0); }).listen(4174, '127.0.0.1', ok)); // verrou : un seul agent
  fs.mkdirSync(DOSSIER, { recursive: true }); let D = lireDernieres(), dernier = '', heure = ''; dire('Agent des cotes démarré (lecture seule)');
  for (;;) {
    const debut = Date.now(); try {
      const sites = fs.existsSync(SITES) ? JSON.parse(fs.readFileSync(SITES, 'utf8')).sites.filter((s) => LIRE[s.type] && /^https:\/\//.test(s.base)) : [], r = await tour(sites, D);
      const neuves = Object.entries(r.D).filter(([id, c]) => D[id]?.at !== c.at); D = r.D; fs.writeFileSync(DERNIERES + '.tmp', JSON.stringify(D)); fs.renameSync(DERNIERES + '.tmp', DERNIERES);
      if (neuves.length) fs.appendFileSync(path.join(DOSSIER, `${new Date().toISOString().slice(0, 10)}.jsonl`), neuves.map(([id, { h, ...c }]) => JSON.stringify({ id, ...c }) + '\n').join(''));
      const h = new Date().toISOString().slice(0, 13); if (neuves.length && h !== heure) { heure = h; dire(`${neuves.length} match(s) coté(s) sur ${r.matchs} suivi(s)`); } dernier = '';
    } catch (e) { if (e.message !== dernier) { dernier = e.message; dire(`erreur : ${e.message.slice(0, 200)}`); } }
    await new Promise((ok) => setTimeout(ok, Math.max(5_000, 30_000 - (Date.now() - debut))));
  }
}
function test() {
  assert(memeNom('Benfica B', 'S.L. Benfica II')); assert(!memeNom('Benfica', 'S.L. Benfica II')); assert(!memeNom('Lyon', 'Lyon U19')); assert(memeNom('Atlético Madrid', 'Atletico Madrid')); assert(!memeNom('Manchester United', 'Newcastle United')); assert(!memeNom('Real Madrid', 'Real Betis'));
  const ge = [{ G: 17, E: [[{ T: 9, P: 2.5, C: 1.9 }, { T: 9, P: 3, C: 2.4 }], [{ T: 10, P: 2.5, C: 1.9 }]] }, { G: 1, E: [[{ T: 1, C: 2 }], [{ T: 2, C: 3.6 }], [{ T: 3, C: 4 }]] }, { G: 15, E: [[{ T: 11, P: 0.5, C: 1.5 }], [{ T: 12, P: 0.5, C: 2.4, B: true }]] }], z = lireZip(ge);
  assert.deepEqual(Object.keys(z).sort(), ['buts>2.5', 'dom', 'ext', 'nul']); assert.equal(z['buts>2.5'].p, 0.5); assert(Math.abs(z.dom.p - 0.4865) < 1e-3); // ligne entière et cote suspendue ignorées
  assert.deepEqual(Object.keys(lireZip([ge[0]], 'corners')), ['corners>2.5']); assert.deepEqual(Object.keys(lireZip(ge, 'fautes')), ['fautes>2.5']); assert.equal(sansMarge([5, 5]), null);
  const M = [{ id: '1', market_type: { name: 'OVER_UNDER', param: '2.5' } }], k = [{ id: 'o', market_id: '1', contract_type: { name: 'OVER' } }]; assert.equal(lireEchange(M, k, { o: { bids: [{ price: 5000 }], offers: [{ price: 5200 }] } })['buts>2.5'].p, 0.51); assert.deepEqual(lireEchange(M, k, { o: { bids: [{ price: 3000 }], offers: [{ price: 5200 }] } }), {});
  assert.deepEqual(accord([{ a: { p: 0.5, c: [1.9, 1.9] }, b: { p: 0.3 } }, { a: { p: 0.5 }, b: { p: 0.6 } }]), { a: { p: 0.5, n: 2, c: [1.9, 1.9] } });
  const at = '2026-01-01T00:00:00Z', t = Date.parse(at) + 60_000, D = { M: { at, score: '1-0', q: {} } }; assert.equal(cotesDe(D, 'M', { home: 1, away: 0 }, t), D.M); assert.deepEqual(cotesDe(D, 'M', { home: 0, away: 0 }, t), { decale: true }); assert.equal(cotesDe(D, 'M', { home: 1, away: 1 }, t), null); assert.equal(cotesDe(D, 'M', { home: 1, away: 0 }, t + 90_000), null);
  assert(!permis('User-agent: *\nDisallow: /', '/a')); assert(permis('User-agent: X\nDisallow: /\n\nUser-agent: *\nDisallow: /*game=*', '/service-api/a?id=3')); assert(!permis('User-agent: *\nDisallow: /*game=*', '/a?game=3')); assert(permis('User-agent: *\nDisallow: /\nAllow: /a', '/a'));
  assert.equal(relier([{ id: 1, home: 'Ayr', away: 'Morton', minute: 70 }], [{ home: 'Ayr United', away: 'Greenock Morton', minute: 72 }, { home: 'Ayr', away: 'Morton', minute: 5 }]).length, 1);
  assert(Math.abs(fondre(0.5, 0.7) - 0.542) < 0.005); assert.equal(avecCotes([{ id: 'x' }, { id: 'a' }], { q: { a: { p: 0.6, c: [1.6, 2.3] } } })[1].cote[0], 1.6);
  console.log('agent des cotes : tests bons');
}
if (path.basename(process.argv[1] ?? '') === 'cotes-agent.mjs') {
  if (process.argv[2] === '--test') test();
  else if (process.argv[2] === '--une-fois') { const { D, matchs } = await tour(JSON.parse(fs.readFileSync(SITES, 'utf8')).sites, {}); console.log(matchs, 'matchs suivis'); for (const [id, c] of Object.entries(D)) console.log(id, c.score, `${c.sites} site(s)`, JSON.stringify(c.st), Object.entries(c.q).map(([q, x]) => `${q} ${(100 * x.p).toFixed(0)}%${x.c ? ` (${x.c[0]})` : ''}`).join(', ')); for (const [n, e] of etats) console.log(n, JSON.stringify(e)); }
  else await tourner();
}
