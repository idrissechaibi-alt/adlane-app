// @ts-nocheck : modules Node, absents des types de l'application.
// Phase 0 : un fichier illisible n'est jamais écrasé, et une sauvegarde complète aboutit avec un manifeste du jour.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adlane-test-'));
process.env.ADLANE_DATA_DIR = root;
process.env.ADLANE_SERVER_DIR = root;

jest.mock('expo-file-system', () => jest.requireActual('../server/shims/expo-file-system'));
jest.mock('expo-secure-store', () => ({ getItemAsync: async () => 'jeton-de-test' }));
jest.mock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: jest.requireActual('../server/shims/async-storage').default }));
jest.mock('../src/database/storage', () => ({}));

import { File } from 'expo-file-system';
import kvStore from '../src/core/kvStore';
import { appendPredictionOutcomes, readInPlayProposals, readPaperBets, writeInPlayProposals, writePaperBets } from '../src/core/learnStore';
import { syncFullBackupToGitHub } from '../src/core/gitAutoSync';

const dir = path.join(root, 'app-adlane', 'learning');
const at = (name: string) => path.join(dir, name);
const names = () => fs.readdirSync(dir);
const bet = (id: string, day: string, extra: object = {}): any => ({ id, kind: 'minute20', createdAt: `${day}T12:00:00.000Z`, minute: 20, window: '', combinedProb: 0.6, real: false, legs: [{ market: 'btts', selection: 's', prob: 0.6, evidence: 'e', fixtureId: 1, league: '', homeTeam: 'A', awayTeam: 'B', scoreLabel: '' }], ...extra });
const bets = (n: number, day: string, extra = {}) => Array.from({ length: n }, (_, i) => bet(`${day}-${i}`, day, extra));

beforeEach(() => {
  fs.rmSync(path.join(root, 'app-adlane', 'learning'), { recursive: true, force: true });
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('fichier illisible', () => {
  it('lecture impossible : écriture refusée, contenu intact, puis tout remarche', () => {
    writeInPlayProposals([...bets(30, '2026-12-01'), ...bets(5, '2026-12-02')]);
    const file = at('inplay-proposals-2026-12-01.json');
    const saved = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(at('inplay-proposals-version.txt'), 'changé'); // force une relecture
    const real = File.prototype.textSync;
    const spy = jest.spyOn(File.prototype, 'textSync').mockImplementation(function (this: File) {
      if (this.name === 'inplay-proposals-2026-12-01.json') throw new Error('mémoire insuffisante');
      return real.call(this);
    });
    expect(readInPlayProposals()).toHaveLength(5);
    // Un pari de plus ce jour-là : refusé, mais le pari d'un autre jour est enregistré.
    expect(() => writeInPlayProposals([...readInPlayProposals(), bet('x', '2026-12-01'), bet('y', '2026-12-02')])).toThrow(/illisible/);
    expect(fs.readFileSync(file, 'utf8')).toBe(saved);
    spy.mockRestore();
    expect(readInPlayProposals()).toHaveLength(36);
  });

  it('contenu cassé : la version précédente revient, le fichier cassé est gardé', () => {
    writePaperBets([{ id: 'a' } as any]);
    writePaperBets([{ id: 'a' }, { id: 'b' }] as any);
    fs.writeFileSync(at('paper-bets.json'), '[{"id":"a"},{"i');
    expect(readPaperBets().map((b) => b.id)).toEqual(['a']);
    writePaperBets([...readPaperBets(), { id: 'c' } as any]);
    const aside = names().find((n) => n.startsWith('paper-bets.json.illisible-'))!;
    expect(fs.readFileSync(at(aside), 'utf8')).toBe('[{"id":"a"},{"i');
    expect(readPaperBets()).toHaveLength(2);
  });

  it('arrêt entre les deux renommages : rien de perdu', () => {
    writePaperBets([{ id: 'a' } as any]);
    fs.renameSync(at('paper-bets.json'), at('paper-bets.json.prec'));
    expect(readPaperBets()).toHaveLength(1);
  });

  it('journal du jour illisible : aucune ligne effacée', () => {
    const o: any = { ts: '', fixtureId: 1, league: '', market: 'btts', selection: 's', predictedProb: 0.5, won: true, kind: 'minute20', minute: 20, real: true };
    appendPredictionOutcomes([o]);
    const file = at(names().find((n) => n.startsWith('outcomes-'))!);
    const saved = fs.readFileSync(file, 'utf8');
    jest.spyOn(File.prototype, 'textSync').mockImplementation(() => { throw new Error('lecture'); });
    expect(() => appendPredictionOutcomes([{ ...o, fixtureId: 2 }])).toThrow(/illisible/);
    expect(fs.readFileSync(file, 'utf8')).toBe(saved);
  });

  it('réglage illisible : non remplacé ; réglage supprimé : ne revient pas', async () => {
    await kvStore.setItem('@essai', '1');
    const spy = jest.spyOn(File.prototype, 'textSync').mockImplementation(() => { throw new Error('lecture'); });
    expect(await kvStore.getItem('@essai')).toBeNull();
    await expect(kvStore.setItem('@essai', '2')).rejects.toThrow(/illisible/);
    spy.mockRestore();
    expect(await kvStore.getItem('@essai')).toBe('1');
    await kvStore.setItem('@essai', '3');
    await kvStore.removeItem('@essai');
    expect(await kvStore.getItem('@essai')).toBeNull();
    expect(await kvStore.getAllKeys()).not.toContain('@essai');
  });
});

describe('paris par jour', () => {
  it("l'ancien fichier unique est découpé sans perte et gardé", () => {
    fs.mkdirSync(dir, { recursive: true });
    const all = [...bets(3, '2026-12-01'), ...bets(4, '2026-12-02')];
    fs.writeFileSync(at('inplay-proposals.json'), JSON.stringify(all));
    expect(readInPlayProposals()).toEqual(all);
    const kept = names().find((n) => n.startsWith('inplay-proposals.json.decoupe-'))!;
    expect(JSON.parse(fs.readFileSync(at(kept), 'utf8'))).toEqual(all);
    expect(fs.existsSync(at('inplay-proposals.json'))).toBe(false);
  });

  it('une liste incomplète ne vide pas une journée ; retirer un seul pari marche', () => {
    writeInPlayProposals([...bets(30, '2026-12-01'), ...bets(5, '2026-12-02')]);
    expect(() => writeInPlayProposals(bets(6, '2026-12-02'))).toThrow(/refusée/);
    expect(readInPlayProposals()).toHaveLength(35);
    writeInPlayProposals(readInPlayProposals().filter((p) => p.id !== '2026-12-01-3'));
    expect(readInPlayProposals()).toHaveLength(34);
  });
});

describe('sauvegarde complète', () => {
  // Faux GitHub : mêmes appels que l'API « contents », gardés en mémoire.
  const repo = new Map<string, string>();
  let puts: string[] = [];
  let latency = 0;
  let offline = false;
  beforeEach(() => {
    repo.clear();
    puts = [];
    latency = 0;
    offline = false;
    fs.rmSync(path.join(root, 'app-adlane', 'kv'), { recursive: true, force: true });
    fs.mkdirSync(path.join(root, 'app-adlane', 'kv'), { recursive: true });
    let now = Date.now();
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    (global as any).fetch = async (url: string, init: any = {}) => {
      const p = decodeURIComponent(url.split('/contents/')[1].split('?')[0]);
      now += latency;
      if (offline) throw new Error('réseau');
      if (init.method === 'PUT') {
        puts.push(p);
        repo.set(p, Buffer.from(JSON.parse(init.body).content, 'base64').toString('utf8'));
        return { ok: true, status: 200, json: async () => ({}) };
      }
      const text = repo.get(p);
      if (text == null) return { ok: false, status: 404, json: async () => ({}) };
      const raw = String(init.headers?.Accept).includes('raw');
      return { ok: true, status: 200, json: async () => (raw ? JSON.parse(text) : { sha: 'x' }), text: async () => text };
    };
  });
  const manifest = () => JSON.parse(repo.get('data/full-backup/manifest.json')!);
  const restored = () => Object.entries<number>(manifest().parts).filter(([n]) => n.startsWith('files/inplay-proposals')).sort()
    .flatMap(([n, parts]) => JSON.parse(Array.from({ length: parts }, (_, i) => repo.get(`data/full-backup/${n}.part${i + 1}.txt`)).join('')));

  it('aboutit, se relit à l’identique, et ne renvoie ensuite que le jour modifié', async () => {
    writeInPlayProposals([...bets(2000, '2026-12-01'), ...bets(50, '2026-12-02'), ...bets(50, '2026-12-03')]);
    expect((await syncFullBackupToGitHub(true)).failed).toBe(0);
    expect(manifest().updatedAt.slice(0, 10)).toBe(new Date().toISOString().slice(0, 10));
    expect(manifest().pending).toBeUndefined();
    expect(restored()).toEqual(readInPlayProposals());
    puts = [];
    const list = readInPlayProposals();
    list.find((p) => p.id === '2026-12-02-0')!.legs[0].settled = true;
    writeInPlayProposals(list);
    await syncFullBackupToGitHub(true);
    expect(puts.filter((p) => p.includes('inplay'))).toEqual(['data/full-backup/files/inplay-proposals-2026-12-02.json.part1.txt']);
    expect(restored()).toEqual(readInPlayProposals());
  });

  it('trop lent pour tout envoyer : manifeste du jour cohérent, et la suite reprend', async () => {
    writeInPlayProposals(['01', '02', '03', '04', '05', '06'].flatMap((d) => bets(20, `2026-12-${d}`)));
    latency = 15_000;
    const first = await syncFullBackupToGitHub(true);
    expect(first.failed).toBeGreaterThan(0);
    expect(manifest().pending.length).toBe(first.failed);
    expect(restored().length).toBeGreaterThan(0);
    for (let i = 0; i < 5 && manifest().pending; i++) await syncFullBackupToGitHub(true);
    expect(manifest().pending).toBeUndefined();
    expect(restored()).toEqual(readInPlayProposals());
  });

  it("un jour disparu du téléphone reste dans la sauvegarde ; l'ancien fichier unique n'est pas supprimé du dépôt", async () => {
    repo.set('data/full-backup/files/inplay-proposals.json.part1.txt', '[]');
    repo.set('data/full-backup/manifest.json', JSON.stringify({ updatedAt: '', parts: { 'files/inplay-proposals.json': 1 } }));
    writeInPlayProposals([...bets(5, '2026-12-01'), ...bets(5, '2026-12-02')]);
    await syncFullBackupToGitHub(true);
    fs.rmSync(at('inplay-proposals-2026-12-01.json'));
    fs.writeFileSync(at('inplay-proposals-version.txt'), 'changé');
    await syncFullBackupToGitHub(true);
    expect(restored()).toHaveLength(10);
    expect(manifest().parts['files/inplay-proposals.json']).toBeUndefined();
    expect(repo.has('data/full-backup/files/inplay-proposals.json.part1.txt')).toBe(true);
  });

  it('réseau coupé : ni manifeste remplacé, ni sauvegarde comptée comme faite', async () => {
    writeInPlayProposals(bets(5, '2026-12-01'));
    await syncFullBackupToGitHub(true);
    const old = repo.get('data/full-backup/manifest.json');
    offline = true;
    expect((await syncFullBackupToGitHub(true)).failed).toBeGreaterThan(0);
    expect(repo.get('data/full-backup/manifest.json')).toBe(old);
  });
});
