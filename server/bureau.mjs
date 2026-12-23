// APP DESKTOP (première version) : page locale servie par le programme de pronos, ouverte dans sa propre fenêtre
// (raccourci « adlane »). Lecture seule, visible seulement depuis ce PC.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

export const PORT = Number(process.env.ADLANE_BUREAU_PORT || 4173);
const ROOT = process.env.ADLANE_SERVER_DIR || path.join(os.homedir(), 'adlane-server'), P = path.join(ROOT, 'pronos');
const json = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const lignes = (f, n) => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').slice(-n).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); } catch { return []; } };

export function etat() {
  const dir = path.join(P, 'paris'), jours = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f)).sort() : [];
  const st = json(path.join(ROOT, 'statut.json'), {});
  return {
    le: new Date().toISOString(),
    collecte: { le: st.lastCollectAt ?? null, matchs: st.liveMatches ?? null },
    paris: jours.flatMap((f) => json(path.join(dir, f), [])).map((b) => ({ id: b.id, match: b.match, ligue: b.ligue, reel: b.reel, minute: b.minute, score: b.score, marche: b.marche, texte: b.affirmation, sens: b.sens, prob: b.prob, raison: b.raison, at: b.at, gagne: b.gagne ?? null })),
    rapports: lignes(path.join(P, 'notes.jsonl'), 40).filter((n) => n.dom).reverse(),
    labo: lignes(path.join(P, 'labo.jsonl'), 30).reverse(),
  };
}

export function demarrerBureau(port = PORT) {
  const page = path.join(import.meta.dirname, 'bureau.html');
  const s = http.createServer((q, r) => {
    // Seule la page locale peut lire ces données (un site web ouvert dans le navigateur ne doit pas y accéder).
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(q.headers.host) || q.method !== 'GET') { r.writeHead(403).end(); return; }
    const h = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' };
    try {
      if (q.url === '/api/etat') r.writeHead(200, { ...h, 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(etat()));
      else if (q.url === '/') r.writeHead(200, { ...h, 'Content-Type': 'text/html; charset=utf-8' }).end(fs.readFileSync(page));
      else r.writeHead(404).end();
    } catch (e) { r.writeHead(500, h).end(String(e.message)); }
  });
  return new Promise((ok, ko) => { s.once('error', ko); s.listen(port, '127.0.0.1', () => ok(s)); });
}
if (path.basename(process.argv[1] ?? '') === 'bureau.mjs') await demarrerBureau();
