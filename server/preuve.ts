// Calendrier du rattrapage des résultats et contrôle de ce que FreeLLM affirme (testable seul).
/** Minutes après la fin du match : sources vérifiées à 5 min, puis toutes les 10 min pendant 40 min. */
export const DELAIS = [5, 15, 25, 35, 45];
/** Ensuite FreeLLM cherche sur le web : 10 min après la dernière vérification, puis toutes les 2 h, 4 fois au plus. */
export const RELAIS = [55, 175, 295, 415];
export const dus = (delais: number[], age: number): number => delais.filter((d) => age >= d).length;

export interface Trouve { butsDom?: number | null; butsExt?: number | null; cornersDom?: number | null; cornersExt?: number | null; cartons?: number | null; preuve?: string; arrete?: boolean; }
export interface Page { title: string; url: string; extrait: string; }

const simple = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
/** La page dit que le match n'est pas allé au bout (« suspended players » ne compte pas). */
const ARRET = /match (was )?(abandoned|suspended|postponed|called off)|(abandoned|called off|postponed)\b|suspended \d+ ?\\?- ?\d+|match (arrete|interrompu)/;
export const arretee = (p: Page, home: string, away: string): boolean => {
  const texte = simple(`${p.title} ${p.extrait}`);
  return ARRET.test(texte) && [home, away].every((e) => mots(e).some((m) => texte.includes(m)));
};
const mots = (equipe: string) => simple(equipe).split(/[^a-z0-9]+/).filter((m) => m.length > 3);

/**
 * Un modèle de langage peut inventer : rien n'est accepté sans une phrase recopiée d'une page trouvée, qui parle des
 * deux équipes et contient chaque nombre annoncé. Renvoie la page qui prouve, ou null.
 */
export function prouve(t: Trouve, pages: Page[], home: string, away: string): Page | null {
  const phrase = simple(t.preuve ?? '');
  const nombres = [t.butsDom, t.butsExt, t.cornersDom, t.cornersExt, t.cartons].filter((n): n is number => typeof n === 'number');
  if (phrase.length < 10 || !nombres.length || nombres.some((n) => !Number.isInteger(n) || n < 0 || n > 40)) return null;
  const dits: string[] = phrase.match(/\d+/g) ?? [];
  for (const n of nombres) {
    const i = dits.indexOf(String(n));
    if (i < 0) return null;
    dits.splice(i, 1); // chaque nombre doit être écrit, autant de fois qu'annoncé
  }
  return pages.find((p) => {
    const texte = simple(`${p.title} ${p.extrait}`);
    return texte.includes(phrase) && [home, away].every((e) => mots(e).some((m) => texte.includes(m)));
  }) ?? null;
}
