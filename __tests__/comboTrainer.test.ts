jest.mock('../src/core/kvStore', () => ({ __esModule: true, default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} } }));
jest.mock('../src/core/learnStore', () => ({ readInPlayProposals: () => [] }));
import { RECIPES, isValidated, pickCombos, MIN_COMBOS, MIN_RATE } from '../src/core/comboTrainer';

const R3 = RECIPES.find((r) => r.size === 3)!;
const st = (n: number, won: number, recent = '1'.repeat(100)) => ({ n, won, recent, postN: 0, postWon: 0 });

describe('combinés de 3 : 65 % sur 500', () => {
  it('recettes à 2 et à 3 jambes', () => {
    expect(new Set(RECIPES.map((r) => r.size))).toEqual(new Set([2, 3]));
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
    expect(pickCombos(R3, legs)).toEqual([]);
    const ok = [1, 2, 3].map((f) => ({ fixtureId: f, market: 'total_buts', selection: 'Moins de 3.5 buts (total match)', prob: 0.88 }));
    expect(pickCombos(R3, ok)).toHaveLength(1); // 0.88³ = 0.68 ≤ 0.714 : jouable
  });
});

describe('combinés de 2', () => {
  it('une recette à 2 jambes compose des paires, même seuil', () => {
    const R2 = RECIPES.find((r) => r.size === 2)!;
    const legs = [1, 2, 3].map((f) => ({ fixtureId: f, market: 'total_buts', selection: 'Moins de 3.5 buts (total match)', prob: 0.82 }));
    const c = pickCombos(R2, legs);
    expect(c[0]).toHaveLength(2); // 0.82² = 0.67 ≤ 0.714
  });
});
