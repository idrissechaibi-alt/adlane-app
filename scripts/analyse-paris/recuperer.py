#!/usr/bin/env python3
"""Reconstruit tous les paris (inplay-proposals) à partir des sauvegardes complètes présentes dans l'historique git,
puis mesure annoncé / obtenu. Lecture seule sur le dépôt : n'écrit que le fichier --out (hors dépôt de préférence).

  git fetch --unshallow          (si le clone est superficiel)
  python3 scripts/analyse-paris/recuperer.py --out ../paris-recuperes.json
  python3 scripts/analyse-paris/recuperer.py --tout ../adlane-recuperation.zip     (paris + tous les autres fichiers)
"""
import argparse, collections, hashlib, json, random, subprocess, zipfile

F = 'data/full-backup/'
PARIS = 'files/inplay-proposals'  # fichier unique (.json) jusqu'au 23/12/2026, puis un fichier par jour (-AAAA-MM-JJ.json)


def git(*a):
    return subprocess.run(['git', *a], capture_output=True, check=True).stdout


class Blobs:
    """Un seul `git cat-file` pour tous les morceaux (des milliers de `git show` seraient bien plus lents)."""

    def __init__(self):
        self.p = subprocess.Popen(['git', 'cat-file', '--batch'], stdin=subprocess.PIPE, stdout=subprocess.PIPE)

    def get(self, spec):
        self.p.stdin.write(spec.encode() + b'\n')
        self.p.stdin.flush()
        head = self.p.stdout.readline().split()
        if head[-1] == b'missing':
            return None
        data = self.p.stdout.read(int(head[2]))
        self.p.stdout.read(1)
        return data


def settled(p):
    return sum(bool(l.get('settled')) for l in p['legs'])


def merge(into, props):
    """Même identifiant = même pari : on garde la version la mieux réglée (la plus récente à égalité)."""
    for p in props:
        old = into.get(p['id'])
        if old is None or settled(p) >= settled(old):
            into[p['id']] = p


def recover():
    blobs, out, seen = Blobs(), {}, set()
    commits = git('log', '--reverse', '--format=%H %cI', '--', F + 'manifest.json').decode().splitlines()
    for sha, date in (c.split() for c in commits):
        raw = blobs.get(f'{sha}:{F}manifest.json')
        for name, n in (json.loads(raw)['parts'] if raw else {}).items():
            if not name.startswith(PARIS):
                continue
            parts = [blobs.get(f'{sha}:{F}{name}.part{i}.txt') for i in range(1, n + 1)]
            if None not in parts and (h := hashlib.sha1(b''.join(parts)).digest()) in seen:
                continue  # jour inchangé depuis la sauvegarde précédente
            try:
                merge(out, json.loads(b''.join(parts).decode()))
                seen.add(h)
            except (TypeError, ValueError) as e:
                print(f'  {date[:16]} {name} illisible, ignorée : {str(e)[:60]}')
    # Dernier envoi, manifeste absent (envoi interrompu) : le premier tableau JSON complet en tête de fichier est lisible.
    text, i = b'', 1
    while (c := blobs.get(f'HEAD:{F}files/inplay-proposals.json.part{i}.txt')) is not None:
        text, i = text + c, i + 1
    try:
        merge(out, json.JSONDecoder().raw_decode(text.decode())[0])
    except ValueError as e:
        print('  dernier envoi illisible :', e)
    return sorted(out.values(), key=lambda p: p['createdAt'])


def other_files():
    """Meilleure version de chaque autre fichier : la plus longue pour les relevés journaliers (.jsonl, on n'y fait
    qu'ajouter), la plus récente pour le reste. Une version incomplète ou illisible est ignorée."""
    blobs, best = Blobs(), {}
    for c in git('log', '--format=%H %cI', '--', F + 'manifest.json').decode().splitlines():  # du plus récent au plus ancien
        sha, date = c.split()
        for name, n in json.loads(blobs.get(f'{sha}:{F}manifest.json'))['parts'].items():
            log = name.endswith('.jsonl')
            if name.startswith(PARIS) or (name in best and not log):
                continue
            parts = [blobs.get(f'{sha}:{F}{name}.part{i}.txt') for i in range(1, n + 1)]
            if None in parts:
                continue
            data = b''.join(parts)
            try:
                for piece in data.splitlines() if log else [data] if name.endswith('.json') or data[:1] in (b'[', b'{') else []:
                    if piece.strip():
                        json.loads(piece)
            except ValueError:
                continue
            if name not in best or len(data) > len(best[name][1]):
                best[name] = (date, data)
    return best


def write_all(path, props):
    files = other_files()
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        z.writestr('files/inplay-proposals.json', json.dumps(props, ensure_ascii=False))
        for name, (_, data) in sorted(files.items()):
            z.writestr(name, data)
        z.writestr('app-adlane-data.json', git('show', 'HEAD:data/app-adlane-data.json'))
        z.writestr('dates.json', json.dumps({n: d for n, (d, _) in sorted(files.items())}, indent=1))
    seen = {n for c in git('log', '--format=%H', '--', F + 'manifest.json').decode().split() for n in json.loads(git('show', f'{c}:{F}manifest.json'))['parts']}
    lost = sorted(n for n in seen - set(files) if not n.startswith(PARIS))
    print(f'écrit : {path} ({len(files) + 2} fichiers) ; jamais lisibles : {lost or "aucun"}')


def interval(rows, f, n=500):
    """IC 95 % en tirant des MATCHS entiers (les paris d'un même match ne sont pas indépendants)."""
    g = collections.defaultdict(list)
    for r in rows:
        g[r['fixtureId']].append(r)
    groups, rnd = list(g.values()), random.Random(1)
    v = sorted(f([x for s in rnd.choices(groups, k=len(groups)) for x in s]) for _ in range(n))
    return v[int(n * .025)], v[int(n * .975)]


def report(props):
    legs = [{**l, 'real': p.get('real') is not False} for p in props for l in p['legs'] if l.get('settled') and not l.get('voided')]
    real = [l for l in legs if l['real']]
    gap = lambda s: sum(bool(l.get('won')) - l['prob'] for l in s) / len(s)

    def line(name, s, ci=True):
        if not s:
            return
        c = '  IC95 [%+.3f ; %+.3f]' % interval(s, gap) if ci else ''
        print(f"{name:24} n={len(s):6} annoncé={sum(l['prob'] for l in s) / len(s):.3f} obtenu={sum(bool(l.get('won')) for l in s) / len(s):.3f} écart={gap(s):+.3f}{c}")

    line('RÉEL', real)
    line('FICTIF', [l for l in legs if not l['real']], ci=False)
    for m, _ in collections.Counter(l['market'] for l in real).most_common():
        line('  réel ' + m, [l for l in real if l['market'] == m])
    book = [l for l in real if l.get('bookOdds')]
    if book:
        roi = lambda s: sum(l['bookOdds'] * bool(l.get('won')) - 1 for l in s) / len(s)
        print('Rendement aux cotes saisies : n=%d %+.3f  IC95 [%+.3f ; %+.3f]' % (len(book), roi(book), *interval(book, roi)))


if __name__ == '__main__':
    a = argparse.ArgumentParser()
    a.add_argument('--out')
    a.add_argument('--tout', help='archive .zip de toutes les données de l\'app retrouvées')
    args = a.parse_args()
    out = args.out
    props = recover()
    print(f"{len(props)} paris, du {props[0]['createdAt'][:10]} au {props[-1]['createdAt'][:10]} ; avant le 05/12 : {sum(p['createdAt'] < '2026-12-05' for p in props)}")
    if out:
        json.dump(props, open(out, 'w'), ensure_ascii=False)
        print('écrit :', out)
    if args.tout:
        write_all(args.tout, props)
    report(props)
