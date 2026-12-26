// @ts-nocheck
// Panne du 26/12 : app passée en arrière-plan en plein téléchargement → paris « En cours » jusqu'au redémarrage de l'app.
jest.mock('expo-file-system', () => jest.requireActual('../server/shims/expo-file-system'));
jest.mock('expo-secure-store', () => ({ getItemAsync: async () => 'jeton-de-test' }));
jest.mock('expo-notifications', () => ({ setNotificationHandler: () => {} }));
jest.mock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: { getItem: async () => null, removeItem: async () => {} } }));
jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('../src/database/storage', () => ({}));

import { fetchRepoText } from '../src/core/gitAutoSync';
import { withDeadline } from '../src/core/httpTimeout';
import { checkLegStatus } from '../src/core/liveBetStatus';

afterEach(() => { jest.useRealTimers(); });

test('lecture jamais finie : abandonnée après 60 s, la suivante passe', async () => {
  jest.useFakeTimers();
  global.fetch = jest.fn()
    .mockResolvedValueOnce({ ok: true, text: () => new Promise(() => {}) })
    .mockResolvedValueOnce({ ok: true, text: async () => '[1]' });
  const bloquee = fetchRepoText('x.json');
  await jest.advanceTimersByTimeAsync(61_000);
  expect(await bloquee).toBeNull();
  expect(global.fetch).toHaveBeenCalledTimes(1);
  expect(await fetchRepoText('x.json')).toBe('[1]');
});

test('withDeadline laisse passer un travail normal', async () => {
  expect(await withDeadline(Promise.resolve(3))).toBe(3);
  await expect(withDeadline(new Promise(() => {}), 5)).rejects.toThrow('délai');
});

test('pari réglé par le PC : affiché tout de suite, même « En cours » une seconde avant', async () => {
  global.fetch = jest.fn().mockRejectedValue(new Error('hors ligne'));
  const l = { pc: true, fixtureId: 0, market: 'corners_equipe', selection: 'Moins de 5.5 corners — B (extérieur)', homeTeam: 'A', awayTeam: 'B', prob: 0.6 };
  expect(await checkLegStatus(l, '2026-12-26')).toBe('pending');
  expect(await checkLegStatus({ ...l, settled: true, won: true }, '2026-12-26')).toBe('won');
  expect(await checkLegStatus({ ...l, settled: true, won: false }, '2026-12-26')).toBe('lost');
}, 60_000);
