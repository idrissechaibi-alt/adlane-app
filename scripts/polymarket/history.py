"""Polymarket (football) : le prix juste avant le coup d'envoi est-il bien calibré, et le volume d'argent change-t-il quelque chose ?

Lecture seule, API publique (gamma-api + clob), sans clé. Pour chaque match terminé des grands championnats et coupes d'Europe :
1X2 (3 marchés), plus/moins 2,5 buts et les deux marquent. Prix = celui d'environ 22 h avant le coup d'envoi (voir price_before).
Sortie : data/polymarket/calibration.json (+ résumé imprimé).
"""
import json, math, os, sys, time, urllib.request
from datetime import datetime, timezone

SERIES = {'epl': 10188, 'lal': 10193, 'sea': 10203, 'bun': 10194, 'fl1': 10195, 'ucl': 10204, 'uel': 10209}
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'data', 'polymarket', 'calibration.json')
_last = [0.0]


def get(url):
    for i in range(3):
        w = 0.2 - (time.time() - _last[0])
        if w > 0:
            time.sleep(w)
        _last[0] = time.time()
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'}), timeout=30) as r:
                return json.load(r)
        except Exception as e:  # noqa: BLE001
            if i == 2:
                print('  !', url[:90], e, file=sys.stderr)
                return None
            time.sleep(2)


def events(sid):
    out, off = [], 0
    while True:
        r = get(f'https://gamma-api.polymarket.com/events?series_id={sid}&closed=true&limit=50&offset={off}&order=endDate&ascending=false')
        if not r:
            break
        out += r
        if len(r) < 50 or off > 1500:
            break
        off += 50
    return out


def resolved(m):
    try:
        p = [float(x) for x in json.loads(m['outcomePrices'])]
    except Exception:  # noqa: BLE001
        return None
    return 1 if p[0] > 0.97 else 0 if p[0] < 0.03 else None


def kickoff(ev):
    for m in ev['markets']:
        if m.get('gameStartTime'):
            return datetime.fromisoformat(m['gameStartTime'].replace('Z', '+00:00').replace(' ', 'T').replace('+00', '+00:00') if m['gameStartTime'].endswith('+00') else m['gameStartTime'].replace('Z', '+00:00'))
    return datetime.fromisoformat((ev.get('startTime') or ev['endDate']).replace('Z', '+00:00'))


def price_before(m, ko):
    """Prix ~24 h avant la clôture (≈ 22 h avant le coup d'envoi) : valeur finale (0 ou 1) moins la variation sur 24 h publiée par Gamma.
    L'historique de prix du CLOB répond 410 pour ces marchés : c'est le seul prix d'avant-match encore lisible."""
    try:
        final = 1.0 if resolved(m) == 1 else 0.0
        p = final - float(m['oneDayPriceChange'])
    except (KeyError, TypeError, ValueError):
        return None
    return p if 0.005 < p < 0.995 else None


def main():
    rows = []
    for name, sid in SERIES.items():
        evs = events(sid)
        base = {e['title']: e for e in evs if ' vs. ' in e['title'] and ' - ' not in e['title']}
        more = {e['title'][:-len(' - More Markets')]: e for e in evs if e['title'].endswith(' - More Markets')}
        print(name, len(base), 'matchs')
        for title, e in base.items():
            ko = kickoff(e)
            cands = [('1x2', m) for m in e['markets'] if m.get('sportsMarketType') == 'moneyline']
            for m in (more.get(title) or {}).get('markets', []):
                if m.get('sportsMarketType') == 'totals' and m.get('line') == 2.5:
                    cands.append(('over25', m))
                if m.get('sportsMarketType') == 'both_teams_to_score' and 'first' not in m['question'].lower():
                    cands.append(('btts', m))
            for kind, m in cands:
                y = resolved(m)
                if y is None:
                    continue
                p = price_before(m, ko)
                if p is None:
                    continue
                rows.append({'league': name, 'match': title, 'kind': kind, 'p': round(p, 4), 'y': y, 'vol': round(float(m.get('volume') or 0)), 'evVol': round(float(e.get('volume') or 0))})
    summarize(rows)


def brier(rs):
    return sum((r['p'] - r['y']) ** 2 for r in rs) / len(rs) if rs else None


def bucket(rs, key, edges):
    out = []
    for lo, hi in zip(edges, edges[1:]):
        g = [r for r in rs if lo <= r[key] < hi]
        if g:
            out.append({'range': f'{lo}-{hi}', 'gap': round(sum(r['y'] - r['p'] for r in g) / len(g), 3), 'n': len(g), 'predicted': round(sum(r['p'] for r in g) / len(g), 3), 'hit': round(sum(r['y'] for r in g) / len(g), 3),
                        'brier': round(brier(g), 4)})
    return out


def summarize(rows):
    rep = {'updatedAt': datetime.now(timezone.utc).isoformat(), 'n': len(rows), 'brier': round(brier(rows), 4) if rows else None,
           'byVolume': bucket(rows, 'vol', [0, 1000, 5000, 20000, 100000, 10**9]),
           'byVolume1x2': bucket([r for r in rows if r['kind'] == '1x2'], 'vol', [0, 5000, 20000, 100000, 500000, 10**9]),
           'byProb': bucket(rows, 'p', [0, 0.1, 0.2, 0.35, 0.5, 0.65, 0.8, 0.9, 1.01]),
           'byKind': {k: {'n': len([r for r in rows if r['kind'] == k]), 'brier': round(brier([r for r in rows if r['kind'] == k]) or 0, 4)} for k in ('1x2', 'over25', 'btts')},
           'byLeague': {l: {'n': len([r for r in rows if r['league'] == l]), 'brier': round(brier([r for r in rows if r['league'] == l]) or 0, 4)} for l in SERIES if any(r['league'] == l for r in rows)}}
    # corrélation volume (log) ↔ erreur absolue du prix
    xs = [math.log10(1 + r['vol']) for r in rows]
    es = [abs(r['p'] - r['y']) for r in rows]
    if len(rows) > 5:
        mx, me = sum(xs) / len(xs), sum(es) / len(es)
        sx = math.sqrt(sum((x - mx) ** 2 for x in xs)); se = math.sqrt(sum((e - me) ** 2 for e in es))
        rep['corrLogVolumeVsError'] = round(sum((x - mx) * (e - me) for x, e in zip(xs, es)) / (sx * se), 3) if sx and se else None
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT.replace('calibration.json', 'summary.json'), 'w') as f:
        json.dump(rep, f, separators=(',', ':'), ensure_ascii=False)
    with open(OUT, 'w') as f:
        json.dump({**rep, 'rows': rows}, f, separators=(',', ':'))
    print(json.dumps(rep, indent=1, ensure_ascii=False))


if __name__ == '__main__':
    if '--resummarize' in sys.argv:
        summarize(json.load(open(OUT))['rows'])
    else:
        main()
