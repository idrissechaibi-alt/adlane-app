// Garde-fou réseau partagé : un fetch() sans timeout qui reste bloqué (DNS
// lent, serveur qui ne répond jamais) gèle tout ce qui l'attend. Sur un
// écran, ça fige juste cet écran (déjà vu avec SofaScore). Sur la tâche de
// fond, ça bloque TOUT le tour suivant pour toujours — paris fictifs, bilan
// de minuit, tout s'arrête silencieusement. D'où ce wrapper générique,
// utilisé partout où un fetch() a été ajouté depuis (Gemini, Omniroute,
// football-data.org, Football-Data.co.uk).

const DEFAULT_TIMEOUT_MS = 10000;

export async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Délai maximal sur une promesse. fetchWithTimeout s'arrête dès les en-têtes reçus : la LECTURE du contenu n'avait aucune
 * limite. App mise en arrière-plan en plein téléchargement → lecture jamais finie → plus aucun résultat affiché (26/12).
 */
export function withDeadline<T>(work: Promise<T>, ms = 60_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`délai de ${ms / 1000} s dépassé`)), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}
