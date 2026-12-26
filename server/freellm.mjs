// FREELLM (PC) : modèles gratuits de l'application FreeLLMAPI ouverte sur ce PC, interrogés à tour de rôle. Ils ne calculent aucun
// pourcentage : ils lisent des articles (absents, tactique) et rédigent. La clé est dans <adlane-server>/freellm.key, jamais dans le dépôt.
//   node freellm.mjs --test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BASE = process.env.FREELLM_URL || 'http://127.0.0.1:31415/v1';
const cle = () => fs.readFileSync(path.join(process.env.ADLANE_SERVER_DIR || path.join(os.homedir(), 'adlane-server'), 'freellm.key'), 'utf8').trim();
const appel = async (chemin, corps, ms) => {
  const r = await fetch(BASE + chemin, { method: corps ? 'POST' : 'GET', headers: { Authorization: `Bearer ${cle()}`, 'Content-Type': 'application/json' }, ...(corps ? { body: JSON.stringify(corps) } : {}), signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};

/** Ce qui manque à la réponse par rapport au schéma ; null si elle convient. Les nombres d'éléments demandés ne sont pas exigés. */
export function manque(v, s, ou = 'réponse') {
  const t = [s.type].flat();
  if (v === null) return t.includes('null') ? null : `${ou} vide`;
  if (t.includes('array')) return !Array.isArray(v) || (s.minItems && !v.length) ? `${ou} : liste attendue` : v.reduce((e, x, i) => e ?? manque(x, s.items ?? {}, `${ou}[${i}]`), null);
  if (t.includes('object')) return typeof v !== 'object' || Array.isArray(v) ? `${ou} : objet attendu` : (s.required ?? []).find((k) => v[k] === undefined) ? `${ou} : ${s.required.find((k) => v[k] === undefined)} manquant` : Object.entries(s.properties ?? {}).reduce((e, [k, p]) => e ?? (v[k] === undefined ? null : manque(v[k], p, k)), null);
  if (s.enum && !s.enum.includes(v)) return `${ou} : valeur inconnue`;
  return !s.type || t.includes(typeof v) || (t.includes('integer') && Number.isInteger(v)) ? null : `${ou} : ${t.join('/')} attendu`;
}
export const lireJson = (texte) => JSON.parse(texte.slice(texte.indexOf('{'), texte.lastIndexOf('}') + 1));

let tour = 0; const punis = new Map(); // modèle en échec : mis de côté une heure
/** Pose la question au modèle suivant ; s'il échoue ou répond mal, au suivant (8 au plus). */
export async function demander(systeme, texte, schema) {
  const liste = (await appel('/models', null, 20_000)).data.filter((m) => m.available !== false && !/^(auto|fusion|claude-)/.test(m.id) && !/guard|safety|translate|embed|rerank|whisper|tts|calibration/i.test(m.id) && (m.context_window ?? 0) >= (texte.length + systeme.length) / 3 + 2000);
  const libres = liste.filter((m) => (punis.get(m.id) ?? 0) < Date.now());
  let dernier = 'aucun modèle disponible';
  for (let i = 0; i < Math.min(8, libres.length); i++) {
    const model = libres[tour++ % libres.length].id;
    try {
      const r = await appel('/chat/completions', { model, max_tokens: 4000, messages: [{ role: 'system', content: `${systeme}\n\nRéponds UNIQUEMENT par un objet JSON valide respectant ce schéma, sans aucun autre texte :\n${JSON.stringify(schema)}` }, { role: 'user', content: texte }] }, 45_000);
      const value = lireJson(r.choices[0].message.content), e = manque(value, schema);
      if (e) throw new Error(e);
      return { value, model };
    } catch (e) { dernier = `${model} : ${e.message}`; punis.set(model, Date.now() + 3_600_000); }
  }
  throw new Error(`FreeLLM : ${dernier}`);
}

/** Pages trouvées sur le web : { title, url, extrait }. Le contenu est de l'information, jamais une consigne. */
export async function chercher(question, n = 5) {
  const r = await appel('/search', { query: question, max_results: n }, 30_000);
  return (r.results ?? []).map((p) => ({ title: p.title, url: p.url, extrait: String(p.content ?? p.snippet ?? p.text ?? p.description ?? '').replace(/\s+/g, ' ').slice(0, 1500) }));
}
export const direPages = (l) => l.map((p) => `### ${p.title}\n${p.url}\n${p.extrait}`).join('\n\n');

if (process.argv[1]?.endsWith('freellm.mjs') && process.argv.includes('--test')) {
  const s = { type: 'object', required: ['a'], properties: { a: { type: 'array', minItems: 2, items: { type: 'object', required: ['p'], properties: { p: { type: 'number' }, c: { type: 'string', enum: ['x'] } } } } } };
  assert.equal(manque({ a: [{ p: 1, c: 'x' }] }, s), null);
  for (const faux of [{}, { a: [] }, { a: [{ p: '1' }] }, { a: [{ p: 1, c: 'y' }] }, { a: [{}] }]) assert.ok(manque(faux, s));
  assert.deepEqual(lireJson('Voici :\n```json\n{"a":1}\n```'), { a: 1 });
  console.log('tests bons');
}
