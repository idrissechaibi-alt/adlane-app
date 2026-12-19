jest.mock('../src/core/kvStore', () => ({ __esModule: true, default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} } }));
jest.mock('../src/core/learnStore', () => ({ readInPlayProposals: () => [] }));
import { RECIPES, isValidated, pickCombos, MIN_COMBOS, MIN_RATE } from '../src/core/comboTrainer';

const st = (n: number, won: number, recent = '1'.repeat(100)) => ({ n, won, recent, postN: 0, postWon: 0 });

describe('combinés de 3 : 65 % sur 500', () => {
  it('seulement des recettes à 3 jambes', () => {
    expect(RECIPES.length).toBeGreaterThan(0);
    expect(RECIPES.every((r) => r.size === 3)).toBe(true);
  });
  it('validation : 500 combinés et plus de 65 %', () => {
    expect(MIN_COMBOS).toBe(500);
    expect(MIN_RATE).toBe(0.65);
    expect(isValidated(st(499, 400))).toBe(false); // trop peu de combinés
    expect(isValidated(st(500, 325))).toBe(false); // 65 % pile : pas « plus de »
    expect(isValidated(st(500, 340))).toBe(true);
    expect(isValidated(st(500, 340, '0'.repeat(100)))).toBe(false); // effondrement récent
  });
  it('cote minimale 1,4 : jamais de combiné au-dessus de 71 % de probabilité', () => {
    const legs = [1, 2, 3, 4].map((f) => ({ fixtureId: f, market: 'total_buts', selection: 'Moins de 3.5 buts (total match)', prob: 0.9 }));
    expect(pickCombos(RECIPES[0], legs)).toEqual([]);
    const ok = [1, 2, 3].map((f) => ({ fixtureId: f, market: 'total_buts', selection: 'Moins de 3.5 buts (total match)', prob: 0.88 }));
    expect(pickCombos(RECIPES[0], ok)).toHaveLength(1); // 0.88³ = 0.68 ≤ 0.714 : jouable
  });
});
