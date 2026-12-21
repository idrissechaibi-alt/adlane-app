"""Ronde de sources pour les stats d'équipes et de joueurs.

FotMob (le plus riche) reste la 1re source de collect.py. S'il est bloqué (HTTP 403 depuis les serveurs GitHub),
la ronde passe à la source suivante : ESPN (stats complètes + joueurs + buts), puis 365Scores (score + stats totales).
Une source qui échoue 3 fois d'affilée est mise de côté pour le reste de l'exécution.
Aucune valeur n'est inventée : une stat que la source ne donne pas (xG, mi-temps) reste absente.
"""
import difflib
import json
import re
import sys
import time
import unicodedata
import urllib.request
from datetime import datetime, timedelta, timezone

UA = {'User-Agent': 'Mozilla/5.0 (adlane-team-stats)'}
ESPN = 'https://site.api.espn.com/apis/site/v2/sports/soccer'
S365 = 'https://webws.365scores.com/web'

# slug ESPN -> nom de compétition (même vocabulaire que les fiches FotMob existantes)
SLUGS = {
    'eng.1': 'Premier League', 'esp.1': 'LaLiga', 'ita.1': 'Serie A', 'ger.1': 'Bundesliga', 'fra.1': 'Ligue 1',
    'uefa.champions': 'Champions League', 'uefa.europa': 'Europa League', 'uefa.europa.conf': 'Conference League',
    'eng.league_cup': 'EFL Cup', 'eng.fa': 'FA Cup', 'esp.copa_del_rey': 'Copa del Rey', 'ger.dfb_pokal': 'DFB Pokal',
    'ita.coppa_italia': 'Coppa Italia', 'fra.coupe_de_france': 'Coupe de France',
    'ned.1': 'Eredivisie', 'por.1': 'Liga Portugal', 'tur.1': 'Super Lig', 'bel.1': 'Pro League', 'sco.1': 'Premiership',
    'nor.1': 'Eliteserien', 'gre.1': 'Super League', 'aut.1': 'Bundesliga (AUT)', 'sui.1': 'Super League (SUI)',
    'den.1': 'Superliga', 'cze.1': 'Czech Liga', 'pol.1': 'Ekstraklasa',
}
# 365Scores : id compétition -> nom
S365_COMP = {7: 'Premier League', 11: 'LaLiga', 17: 'Serie A', 25: 'Bundesliga', 35: 'Ligue 1', 572: 'Champions League',
             573: 'Europa League', 7685: 'Conference League'}

ALIASES = {
    'internazionale': 'inter', 'inter milan': 'inter', 'ac milan': 'milan', 'as roma': 'roma', 'stade rennais': 'rennes',
    'fc cologne': '1 fc koln', 'koln': '1 fc koln', 'cologne': '1 fc koln', 'hamburg sv': 'hamburger sv', 'mainz': 'mainz 05',
    'bayern munich': 'bayern munchen', 'as monaco': 'monaco', 'atletico madrid': 'atletico madrid', 'paris saint germain': 'psg',
    'paris saint-germain': 'psg', 'manchester city': 'manchester city', 'tottenham hotspur': 'tottenham', 'sporting cp': 'sporting cp',
    'bodo glimt': 'bodo glimt', 'alaves': 'deportivo alaves', 'la coruna': 'deportivo a coruna', 'deportivo la coruna': 'deportivo a coruna',
    'newcastle united': 'newcastle', 'wolverhampton wanderers': 'wolves', 'brighton hove albion': 'brighton',
    'brighton and hove albion': 'brighton', 'west ham united': 'west ham', 'leeds united': 'leeds', 'afc bournemouth': 'bournemouth',
    'borussia monchengladbach': 'monchengladbach', 'eintracht frankfurt': 'frankfurt',
    'bayer leverkusen': 'leverkusen', 'hamburg': 'hamburger', 'deportivo': 'deportivo a coruna', 'viking fk': 'viking', 'lask linz': 'lask', 'borussia dortmund': 'dortmund', 'olympique marseille': 'marseille',
    'olympique lyonnais': 'lyon', 'ogc nice': 'nice', 'rc lens': 'lens', 'lille osc': 'lille', 'real sociedad': 'real sociedad',
}


def norm(s):
    s = unicodedata.normalize('NFKD', s or '').encode('ascii', 'ignore').decode().lower()
    s = re.sub(r'[^a-z0-9 ]+', ' ', s.replace('&', ' and '))
    s = re.sub(r'\b(fc|cf|afc|sc|ac|as|ssc|us|sv|bsc|club|calcio|de)\b', ' ', s) if len(s.split()) > 1 else s
    return re.sub(r'\s+', ' ', s).strip()


class Resolver:
    """Nom de source (ESPN, 365Scores) -> id FotMob de l'équipe suivie (ou None)."""

    def __init__(self, tracked):
        self.by = {}
        for tid, t in tracked.items():
            for n in (t['name'], t.get('shortName')):
                if n:
                    self.by.setdefault(norm(n), tid)
        self.names = list(self.by)
        self.cache = {}

    def __call__(self, *names):
        for n in names:
            if not n:
                continue
            if n in self.cache:
                if self.cache[n] is not None:
                    return self.cache[n]
                continue
            k0 = norm(n)
            hit = None
            for k in (k0, norm(ALIASES.get(k0, k0))):   # d'abord tel quel, puis l'alias
                hit = self.by.get(k)
                if hit is None:
                    m = difflib.get_close_matches(k, self.names, n=1, cutoff=0.88)
                    hit = self.by[m[0]] if m else None
                if hit is not None:
                    break
            self.cache[n] = hit
            if hit is not None:
                return hit
        return None


class Source:
    def __init__(self, name):
        self.name, self.fails, self.benched, self.served = name, 0, False, 0
        self.last = 0.0

    def get(self, url, tries=3):
        if self.benched:
            return None
        for i in range(tries):
            wait = 0.3 - (time.time() - self.last)
            if wait > 0:
                time.sleep(wait)
            self.last = time.time()
            try:
                with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30) as r:
                    self.fails = 0
                    return json.load(r)
            except Exception as e:  # noqa: BLE001
                if i == tries - 1:
                    self.fails += 1
                    print(f'  ! {self.name}: {url.split("?")[0][-60:]} — {e}', file=sys.stderr)
                    if self.fails >= 3:
                        self.benched = True
                        print(f'  >> {self.name} mis de côté pour la suite de la ronde', file=sys.stderr)
                    return None
                time.sleep(1.5 * (i + 1))


# ---------------------------------------------------------------------------
# ESPN
ESPN_STATS = {  # clé ESPN -> clé FotMob (celles qu'utilise build_analysis)
    'possessionPct': 'ball_possession', 'wonCorners': 'corners', 'foulsCommitted': 'fouls_committed', 'yellowCards': 'yellow_cards',
    'redCards': 'red_cards', 'offsides': 'offsides', 'totalShots': 'total_shots', 'shotsOnTarget': 'shots_on_target',
    'blockedShots': 'blocked_shots', 'saves': 'keeper_saves', 'accuratePasses': 'accurate_passes', 'totalPasses': 'passes',
    'accurateCrosses': 'accurate_crosses', 'accurateLongBalls': 'accurate_long_balls', 'totalTackles': 'tackles',
    'interceptions': 'interceptions', 'totalClearance': 'clearances',
}


def _num(v):
    try:
        return float(str(v).replace('%', ''))
    except (TypeError, ValueError):
        return None


def _minute(clock):
    v = (clock or {}).get('value')
    return int(-(-float(v) // 60)) if isinstance(v, (int, float)) else None


def _pos(abbr):
    a = (abbr or '').upper()
    if a.startswith('G'):
        return 'G'
    if a in ('CD', 'CD-L', 'CD-R', 'CB', 'LB', 'RB', 'SW', 'D', 'LWB', 'RWB', 'WB'):
        return 'D'
    if a in ('F', 'ST', 'CF', 'LF', 'RF', 'FW', 'SS'):
        return 'F'
    if a in ('LW', 'RW', 'W'):
        return 'F'
    return 'M'


def espn_stubs(src, day, tracked_ids, resolve):
    """Matchs terminés d'un jour, toutes compétitions suivies, dont au moins une équipe est suivie."""
    out, ymd = [], day.strftime('%Y%m%d')
    for slug, comp in SLUGS.items():
        d = src.get(f'{ESPN}/{slug}/scoreboard?dates={ymd}')
        if src.benched:
            return None
        for e in (d or {}).get('events', []):
            c = (e.get('competitions') or [{}])[0]
            if not (c.get('status') or {}).get('type', {}).get('completed'):
                continue
            cs = {x['homeAway']: x for x in c.get('competitors', [])}
            if 'home' not in cs or 'away' not in cs:
                continue
            ids = [resolve(cs[s]['team'].get('displayName'), cs[s]['team'].get('shortDisplayName'), cs[s]['team'].get('location'))
                   for s in ('home', 'away')]
            if not any(i in tracked_ids for i in ids if i is not None):
                continue
            out.append({'src': 'espn', 'id': e['id'], 'slug': slug, 'comp': comp, 'date': e['date'], 'ids': ids,
                        'names': [cs[s]['team'].get('displayName') for s in ('home', 'away')]})
    return out


def espn_records(src, stub, resolve):
    """Résumé ESPN d'un match -> {team_key: record} (une fiche par équipe, format collect.match_record)."""
    s = src.get(f'{ESPN}/{stub["slug"]}/summary?event={stub["id"]}')
    if not s:
        return None
    comp = s['header']['competitions'][0]
    cs = {x['homeAway']: x for x in comp['competitors']}
    teams = {x['team']['id']: x for x in s['boxscore']['teams']}
    rosters = {r['team']['id']: r for r in s.get('rosters') or []}
    ev = s.get('keyEvents') or []
    out = {}
    for side, other in (('home', 'away'), ('away', 'home')):
        me, op = cs[side], cs[other]
        tid_e, oid_e = me['team']['id'], op['team']['id']
        gf, ga = int(float(me.get('score') or 0)), int(float(op.get('score') or 0))
        ls = lambda c: (c.get('linescores') or [{}])[0].get('displayValue')
        hf, ha = int(float(ls(me) or 0)), int(float(ls(op) or 0))
        gm_for, gm_ag = [], []
        for k in ev:
            if not k.get('scoringPlay') or k.get('shootout'):
                continue
            m = _minute(k.get('clock'))
            if m is None:
                continue
            by = (k.get('team') or {}).get('id')
            if 'own goal' in (k.get('type', {}).get('text', '') + k.get('text', '')).lower():
                by = oid_e if by == tid_e else tid_e
            (gm_for if by == tid_e else gm_ag).append(m)
        mine = {x['name']: x for x in teams.get(tid_e, {}).get('statistics', [])}
        theirs = {x['name']: x for x in teams.get(oid_e, {}).get('statistics', [])}
        ft = {}
        for ek, fk in ESPN_STATS.items():
            a, b = _num((mine.get(ek) or {}).get('displayValue')), _num((theirs.get(ek) or {}).get('displayValue'))
            if a is not None and b is not None:
                ft[fk] = [a, b]
        # joueurs
        subs_in, subs_out = {}, {}
        for k in ev:
            if k.get('type', {}).get('type') == 'substitution' and (k.get('team') or {}).get('id') == tid_e:
                ps = k.get('participants') or []
                m = _minute(k.get('clock'))
                if len(ps) >= 2 and m is not None:
                    subs_in[ps[0]['athlete']['id']], subs_out[ps[1]['athlete']['id']] = m, m
        cards = {}
        for k in ev:
            t = k.get('type', {}).get('text', '')
            if 'Card' in t and (k.get('team') or {}).get('id') == tid_e and k.get('participants'):
                pid = k['participants'][0]['athlete']['id']
                y, r = cards.get(pid, (0, 0))
                cards[pid] = (y + ('Yellow' in t), r + ('Red' in t))
        players, starters = [], []
        ro = rosters.get(tid_e) or {}
        end = max([90] + [m for m in (_minute(k.get('clock')) for k in ev) if m])
        for p in ro.get('roster', []):
            a = p.get('athlete') or {}
            pid = a.get('id')
            starter = bool(p.get('starter'))
            if not starter and pid not in subs_in and not p.get('subbedIn'):
                continue
            st = {x['name']: _num(x.get('displayValue')) or 0 for x in p.get('stats', [])}
            mins = (subs_out.get(pid, end) if starter else end - subs_in.get(pid, end))
            y, r = cards.get(pid, (int(st.get('yellowCards', 0)), int(st.get('redCards', 0))))
            players.append([('E', pid), a.get('displayName') or a.get('fullName'), _pos((p.get('position') or {}).get('abbreviation')),
                            1 if starter else 0, max(int(mins), 0), int(st.get('totalGoals', 0)), int(st.get('goalAssists', 0)),
                            int(st.get('totalShots', 0)), int(st.get('shotsOnTarget', 0)), 0, int(st.get('foulsCommitted', 0)), y, r])
            if starter:
                starters.append(('E', pid))
        off = ((s.get('gameInfo') or {}).get('officials') or [{}])[0]
        rec = {
            'matchId': int(stub['id']), 'date': stub['date'], 'competition': stub['comp'], 'round': None, 'home': side == 'home',
            'opponent': {'id': stub['ids'][1 if side == 'home' else 0], 'name': op['team'].get('displayName')},
            'goals': {'for': gf, 'against': ga}, 'halftime': {'for': hf, 'against': ha},
            'goalMinutes': {'for': sorted(gm_for), 'against': sorted(gm_ag)},
            'redCards': [int((mine.get('redCards') or {}).get('displayValue') or 0), int((theirs.get('redCards') or {}).get('displayValue') or 0)],
            'stats': {'ft': ft} if ft else {}, 'players': players,
            'lineup': {'formation': ro.get('formation'), 'starters': starters} if ro else None,
            'referee': {'id': None, 'name': off.get('displayName') or off.get('fullName')} if off.get('displayName') or off.get('fullName') else None,
            'source': 'ESPN',
        }
        out['home' if side == 'home' else 'away'] = rec
    return out


# ---------------------------------------------------------------------------
# 365Scores (score + stats totales du match, sans joueurs ni minutes de but)
S365_STATS = {'Possession': 'ball_possession', 'Total Shots': 'total_shots', 'Shots On Target': 'shots_on_target', 'Corners': 'corners',
              'Fouls': 'fouls_committed', 'Yellow Cards': 'yellow_cards', 'Red Cards': 'red_cards', 'Offsides': 'offsides',
              'Saves': 'keeper_saves', 'Goalkeeper Saves': 'keeper_saves'}


def s365_stubs(src, day, tracked_ids, resolve):
    ds = day.strftime('%d/%m/%Y')
    d = src.get(f'{S365}/games/allscores/?appTypeId=5&langId=1&timezoneName=UTC&userCountryId=-1&sports=1&startDate={ds}&endDate={ds}'
                '&onlyMajorGames=false&showOdds=false')
    if d is None:
        return None
    out = []
    for g in d.get('games', []):
        if g.get('statusGroup') != 4 or g.get('competitionId') not in S365_COMP:
            continue
        h, a = g['homeCompetitor'], g['awayCompetitor']
        ids = [resolve(h.get('name')), resolve(a.get('name'))]
        if not any(i in tracked_ids for i in ids if i is not None):
            continue
        out.append({'src': '365', 'id': g['id'], 'comp': S365_COMP[g['competitionId']], 'date': g['startTime'], 'ids': ids,
                    'names': [h['name'], a['name']], 'score': [int(h.get('score') or 0), int(a.get('score') or 0)],
                    'cid': [h['id'], a['id']]})
    return out


def s365_records(src, stub, resolve):
    d = src.get(f'{S365}/game/stats/?appTypeId=5&langId=1&timezoneName=UTC&userCountryId=-1&games={stub["id"]}')
    if d is None:
        return None
    by = {}
    for x in d.get('statistics', []):
        k = S365_STATS.get(x.get('name'))
        v = _num(x.get('value'))
        if k and v is not None:
            by.setdefault(k, {})[x['competitorId']] = v
    out = {}
    for i, side in enumerate(('home', 'away')):
        j = 1 - i
        ft = {k: [v[stub['cid'][i]], v[stub['cid'][j]]] for k, v in by.items() if stub['cid'][i] in v and stub['cid'][j] in v}
        out[side] = {
            'matchId': int(stub['id']) + 900_000_000, 'date': stub['date'], 'competition': stub['comp'], 'round': None, 'home': i == 0,
            'opponent': {'id': stub['ids'][j], 'name': stub['names'][j]},
            'goals': {'for': stub['score'][i], 'against': stub['score'][j]}, 'halftime': {'for': 0, 'against': 0},
            'goalMinutes': {'for': [], 'against': []}, 'redCards': [int(ft.get('red_cards', [0, 0])[0]), int(ft.get('red_cards', [0, 0])[1])],
            'stats': {'ft': ft} if ft else {}, 'players': [], 'lineup': None, 'referee': None, 'source': '365Scores',
            'noHalftime': True,
        }
    return out


# ---------------------------------------------------------------------------
# football-data.co.uk : xG par match des 5 grands championnats (≈ 1 semaine de retard), pour compléter les fiches ESPN/365Scores.
FD_CSV = ['E0', 'SP1', 'I1', 'D1', 'F1']


def enrich_xg(store, resolve, src):
    import csv
    import io
    done = 0
    for code in FD_CSV:
        try:
            with urllib.request.urlopen(urllib.request.Request(f'https://www.football-data.co.uk/mmz4281/2627/{code}.csv', headers=UA), timeout=30) as r:
                text = r.read().decode('utf-8', 'ignore').lstrip('\ufeff')
        except Exception as e:  # noqa: BLE001
            print(f'  ! xG {code}: {e}', file=sys.stderr)
            continue
        for row in csv.DictReader(io.StringIO(text)):
            try:
                d = datetime.strptime(row['Date'], '%d/%m/%Y').date()
                hx, ax = float(row['HxG']), float(row['AxG'])
            except (KeyError, ValueError):
                continue
            ids = [resolve(row['HomeTeam']), resolve(row['AwayTeam'])]
            for i, tid in enumerate(ids):
                if tid not in store or ids[1 - i] is None:
                    continue
                for m in store[tid]['matches']:
                    ft = (m.get('stats') or {}).get('ft')
                    if ft is None or 'expected_goals_xg' in ft or m['opponent']['id'] != ids[1 - i]:
                        continue
                    try:
                        md = datetime.fromisoformat(m['date'].replace('Z', '+00:00')).date()
                    except Exception:  # noqa: BLE001
                        continue
                    if abs((md - d).days) <= 1:
                        ft['expected_goals_xg'] = [hx, ax] if i == 0 else [ax, hx]
                        m['xgSource'] = 'football-data.co.uk'
                        done += 1
    return done


def run(store, tracked, since, log=print):
    """Ajoute à `store` ({tid: {'matches': [...]}}) les matchs terminés depuis `since` (date). Retourne le nombre de fiches ajoutées."""
    resolve = Resolver(tracked)
    ids = set(tracked)
    espn, s365 = Source('ESPN'), Source('365Scores')
    chain = [(espn, espn_stubs, espn_records), (s365, s365_stubs, s365_records)]
    # joueurs déjà connus (FotMob) : nom normalisé -> id, par équipe
    known = {tid: {norm(p[1]): p[0] for m in store[tid]['matches'] for p in m.get('players', []) if p[0] > 0} for tid in ids}

    def seen(tid, rec):
        d0 = datetime.fromisoformat(rec['date'].replace('Z', '+00:00')).date()
        ok = rec['opponent']['id'] if rec['opponent']['id'] in ids else norm(rec['opponent']['name'])
        for m in store[tid]['matches']:
            mo = m['opponent']
            mk = mo['id'] if mo['id'] in ids else norm(mo['name'])
            try:
                md = datetime.fromisoformat(m['date'].replace('Z', '+00:00')).date()
            except Exception:  # noqa: BLE001
                continue
            if mk == ok and abs((md - d0).days) <= 1:
                return True
        return False

    added = 0
    day, today = since, datetime.now(timezone.utc).date()
    while day <= today:
        stubs, used = None, None
        for src, lister, _ in chain:       # la ronde : 1re source qui répond
            if src.benched:
                continue
            stubs = lister(src, day, ids, resolve)
            if stubs is not None:
                used = src
                break
        if stubs is None:
            log(f'{day} : aucune source n\'a répondu')
        for st in stubs or []:
            recs = None
            order = [c for c in chain if c[0].name == ('ESPN' if st['src'] == 'espn' else '365Scores')]
            order += [c for c in chain if c not in order and st['src'] == 'espn']   # ESPN en panne -> 365Scores, si le match est connu des deux
            for src, _, rec_fn in order:
                if src.benched:
                    continue
                if src.name == '365Scores' and st['src'] == 'espn':
                    break  # pas d'identifiant 365Scores pour ce match : rien à tenter
                recs = rec_fn(src, st, resolve)
                if recs:
                    src.served += 1
                    break
            if not recs:
                continue
            for k, side in (('home', 0), ('away', 1)):
                tid = st['ids'][side]
                if tid not in ids:
                    continue
                rec = recs[k]
                if seen(tid, rec):
                    continue
                for p in rec['players']:
                    if isinstance(p[0], tuple):   # id ESPN -> id FotMob connu par le nom, sinon id négatif
                        p[0] = known[tid].get(norm(p[1])) or -int(p[0][1])
                if rec.get('lineup'):
                    rec['lineup']['starters'] = [p[0] for p in rec['players'] if p[3]]
                store[tid]['matches'].append(rec)
                added += 1
        day += timedelta(days=1)
    xg = enrich_xg(store, resolve, None)
    log(f'xG ajouté à {xg} fiches (football-data.co.uk)')
    log(f'ronde : {added} fiches ajoutées — ' + ', '.join(f'{s.name}: {s.served} matchs' + (' (hors service)' if s.benched else '') for s in (espn, s365)))
    return added
