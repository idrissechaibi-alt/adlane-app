// Lecture et écriture SÛRES des fichiers de l'app (paris, apprentissage, réglages).
//
// Pourquoi : une lecture ratée était prise pour « fichier vide », et l'écriture suivante remplaçait tout l'historique
// (paris perdus début novembre puis début décembre). Règles, pour tous les fichiers :
//  - « absent » et « illisible » sont deux états différents ;
//  - un fichier dont la lecture a échoué n'est JAMAIS réécrit tant qu'une lecture n'a pas réussi ;
//  - un fichier au contenu cassé est mis de côté (.illisible-<date>), jamais effacé ; la version précédente prend sa place ;
//  - on écrit à côté (.tmp) puis on remplace ; la version précédente reste en .prec.

import { Directory, EncodingType, File } from 'expo-file-system';

const PREV = '.prec';
const TMP = '.tmp';

/** Fichiers dont la dernière lecture a échoué : écriture refusée. */
const unreadable = new Set<string>();

/** Fichier de travail de ce module (copie, brouillon, fichier mis de côté) : à ignorer dans les listes. */
export const isSideFile = (name: string) => /\.(prec|tmp|illisible-\d+)$/.test(name);

/** Texte du fichier ; null s'il est absent. Lève une erreur s'il existe mais ne peut pas être lu. */
export function readText(dir: Directory, name: string): string | null {
  const file = new File(dir, name);
  try {
    if (!file.exists) {
      // Arrêt entre les deux renommages d'une écriture : la version précédente est encore là.
      const prev = new File(dir, name + PREV);
      if (!prev.exists) {
        unreadable.delete(file.uri);
        return null;
      }
      prev.rename(name);
    }
    const text = new File(dir, name).textSync();
    unreadable.delete(file.uri);
    return text;
  } catch (error: any) {
    unreadable.add(file.uri);
    console.warn(`[Fichiers] ${name} illisible, il ne sera pas réécrit : ${error?.message ?? error}`);
    throw error;
  }
}

/** Contenu JSON ; `fallback` s'il est absent, illisible, ou cassé sans version précédente utilisable. */
export function readJson<T>(dir: Directory, name: string, fallback: T): T {
  let text: string | null;
  try {
    text = readText(dir, name);
  } catch {
    return fallback;
  }
  if (text == null) return fallback;
  const uri = new File(dir, name).uri;
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    // Mémoire insuffisante, par exemple : le fichier est peut-être bon, on n'y touche pas.
    unreadable.add(uri);
    if (!(error instanceof SyntaxError)) return fallback;
  }
  try {
    new File(dir, name).rename(`${name}.illisible-${Date.now()}`);
    unreadable.delete(uri);
    console.warn(`[Fichiers] ${name} : contenu cassé, mis de côté.`);
  } catch {
    return fallback; // pas pu le mettre de côté : il reste protégé contre l'écriture
  }
  // La version précédente, si elle existe, reprend sa place (voir readText).
  return new File(dir, name + PREV).exists ? readJson(dir, name, fallback) : fallback;
}

/** Remplace le fichier. `keepPrevious: false` pour les journaux (.jsonl), où l'on ne fait qu'ajouter des lignes. */
export function writeText(dir: Directory, name: string, content: string, keepPrevious = true): void {
  const file = new File(dir, name);
  if (unreadable.has(file.uri)) throw new Error(`${name} est illisible : écriture refusée pour ne pas effacer son contenu`);
  const tmp = new File(dir, name + TMP);
  if (!tmp.exists) tmp.create({ intermediates: true });
  tmp.write(content, { encoding: EncodingType.UTF8 });
  if (file.exists) {
    const old = new File(dir, name + PREV);
    if (old.exists) old.delete();
    file.rename(name + PREV);
  }
  tmp.rename(name);
  if (!keepPrevious) {
    const old = new File(dir, name + PREV);
    if (old.exists) old.delete();
  }
}

/** Suppression voulue : la version précédente part aussi (sinon elle reviendrait à la lecture suivante). */
export function removeFile(dir: Directory, name: string): void {
  for (const n of [name + PREV, name]) {
    const f = new File(dir, n);
    if (f.exists) f.delete();
  }
}
