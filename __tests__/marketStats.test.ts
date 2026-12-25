// @ts-nocheck
import { marketStats, pcCounter } from '../src/core/calibration';
const now = Date.parse('2027-01-20T12:00:00Z'), avant = (jours) => new Date(now - jours * 86_400_000).toISOString();
let i = 0;
const pari = (jours, real, market, won, prob = 0.6, x = {}, p = {}) => ({ id: 'pc-1', createdAt: avant(jours), real, kind: 'minute20', legs: [{ market, won, prob, settled: true, fixtureId: ++i, selection: 'x', ...x }], ...p });
test('stats par marché : paris du PC depuis le départ, fictif et réel séparés, mêmes marchés des deux côtés', () => {
  const double = pari(1, false, 'corners', true);
  const r = marketStats([
    double, double, pari(1, false, 'corners', false, 0.8), pari(1, true, 'btts', true, 0.7),
    pari(1, false, 'btts', true, 0.7, { settled: false }), pari(1, false, 'btts', false, 0.7, { voided: true }),
    pari(1, false, 'cartons', true, 0.7, {}, { id: 'live-2' }), pari(1, false, 'cartons', true, 0.7, {}, { createdAt: '2026-12-24T16:50:59Z' }),
  ], now);
  expect(r.fictif.map((x) => [x.market, x.n, x.won, x.actual])).toEqual([['corners', 2, 1, 0.5], ['btts', 0, 0, 0]]);
  expect(r.fictif[0].predicted).toBeCloseTo(0.7);
  expect(r.reel.map((x) => [x.market, x.n, x.won])).toEqual([['btts', 1, 1], ['corners', 0, 0]]);
});
test('évolution : 24 h contre les 24 h d’avant, 10 jours contre les 10 d’avant ; stable à 0, rien sans période d’avant', () => {
  const un = (...l) => { const s = marketStats(l.map(([j, won]) => pari(j, false, 'corners', won)), now).fictif[0]; return [s.d1, s.d10]; };
  expect(un([0.5, true], [1.5, false], [1.6, true])).toEqual([50, null]);
  expect(un([0.5, false], [1.5, true])).toEqual([-100, null]);
  expect(un([0.5, true], [1.5, true], [12, true], [13, false])).toEqual([0, 50]);
  expect(un([5, true], [12, true])).toEqual([null, 0]);
  expect(un([0.5, true], [0.6, false], [0.7, false], [1.5, true], [1.6, false])).toEqual([-16.67, null]);
});
test('compteur du PC : seulement ses paris, depuis le départ, et la réussite des paris réglés', () => {
  const p = (id, at, real, l) => ({ id, createdAt: at, real, legs: [l] }), ok = { settled: true, won: true }, ko = { settled: true, won: false }, T = '2026-12-24T18:00:00Z';
  expect(pcCounter([
    p('pc-1', '2026-12-24T16:50:59Z', false, ok), p('x-2', T, false, ok), p('pc-3', T, false, ok), p('pc-4', T, false, ko), p('pc-5', T, false, {}), p('pc-6', T, true, {}), p('pc-7', T, false, { voided: true }),
  ])).toEqual({ fictif: { placed: 3, settled: 2, won: 1, rate: 0.5 }, reel: { placed: 1, settled: 0, won: 0, rate: null } });
});
