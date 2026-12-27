/** Quand chercher le résultat d'un match sorti du direct (minutes après la fin attendue). Le score n'est pris que s'il est annoncé « terminé ». */
export const ESSAIS = [2, 4, 7, 10, 15, 25, 35, 45, 60, 75, 90, 120, 180, 300];

/** Minutes à attendre avant le premier essai : un match perdu en cours de route par nos sources n'est cherché qu'une fois sa fin passée. */
export const minutesRestantes = (minute: number): number => (minute >= 80 ? 0 : (minute <= 45 ? 120 : 105) - minute);

/** 'attendre' | 'chercher' | 'abandonner', `absent` : minutes depuis le dernier relevé. */
export function etapeFinale(minute: number, essais: number, absent: number): 'attendre' | 'chercher' | 'abandonner' {
  if (essais >= ESSAIS.length) return 'abandonner';
  return absent < minutesRestantes(minute) + ESSAIS[essais] ? 'attendre' : 'chercher';
}
