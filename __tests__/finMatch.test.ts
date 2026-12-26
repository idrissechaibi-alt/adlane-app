import { ESSAIS, etapeFinale } from '../server/finMatch';

describe('recherche du résultat final', () => {
  it('commence 2 minutes après la fin et réessaie vite', () => {
    expect(etapeFinale(94, 0, 1)).toBe('attendre');
    expect(etapeFinale(94, 0, 2)).toBe('chercher');
    expect(etapeFinale(94, 1, 3)).toBe('attendre');
    expect(etapeFinale(94, 1, 4)).toBe('chercher');
  });
  it("un match perdu en cours de route n'est plus oublié : cherché après sa fin", () => {
    expect(etapeFinale(70, 0, 30)).toBe('attendre');
    expect(etapeFinale(70, 0, 37)).toBe('chercher');
    expect(etapeFinale(45, 0, 70)).toBe('attendre');
    expect(etapeFinale(45, 0, 77)).toBe('chercher');
  });
  it('abandonne après le dernier essai', () => expect(etapeFinale(94, ESSAIS.length, 999)).toBe('abandonner'));
});
