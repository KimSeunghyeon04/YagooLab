"""Stream the verified 2024 release into the typed importer, one game per line."""
from collections import defaultdict
from itertools import groupby
from pathlib import Path
import csv
import hashlib
import io
import json
import sys
from zipfile import ZipFile

path = Path(sys.argv[1])
with path.open('rb') as source:
    digest = hashlib.file_digest(source, 'sha256').hexdigest()
    if digest != 'fd0a2b6bc16a2b8e54d45e854420467702bdefde92ef75a316be9364e2c2e832':
        raise ValueError('Unsupported release')
    source.seek(0)
    archive = ZipFile(source)
    files = archive.infolist()
    if (len(files) > 32 or len({f.filename for f in files}) != len(files)
            or sum(f.file_size for f in files) > 512 * 1024 ** 2
            or any('/' in f.filename or '\\' in f.filename or ':' in f.filename for f in files)):
        raise ValueError('Unexpected archive layout')

    def read(role, fields):
        with archive.open('2024' + role + '.csv') as raw:
            reader = csv.DictReader(io.TextIOWrapper(raw, encoding='utf-8-sig', newline=''), strict=True)
            names = fields.split()
            if (not reader.fieldnames or len(set(reader.fieldnames)) != len(reader.fieldnames)
                    or not set(names).issubset(reader.fieldnames)):
                raise ValueError('Invalid header: ' + role)
            for i, item in enumerate(reader, 2):
                if None in item or None in item.values():
                    raise ValueError(f'Invalid {role} row {i}')
                yield dict({k: item[k] for k in names}, row=str(i))

    games = {}
    for h in read('gameinfo', 'gid visteam hometeam season gametype date site number innings tiebreaker htbf suspend forfeit pbp vruns hruns'):
        if h['gametype'] == 'regular':
            if h['gid'] in games:
                raise ValueError('Duplicate game')
            games[h['gid']] = dict(gameinfo=[h],batting=[],pitching=[],teamstats=[],fielding=[])
    for role, fields in {
        'batting':'id b_pa b_ab b_h b_w b_k b_d b_t b_hr b_hbp b_sf b_lp b_seq pr b_r b_rbi b_sh b_iw dh b_sb b_cs',
        'pitching':'id p_bfp p_ipouts p_h p_hr p_r p_er p_w p_iw p_k p_hbp p_gs',
        'fielding':'id d_seq d_pos d_gs',
        'teamstats':'b_pa b_ab b_h b_w b_k b_r d_e'
    }.items():
        for r in read(role,'gid team stattype '+fields):
            if r['gid'] in games:
                games[r['gid']][role].append(r)
    names = defaultdict(list)
    for r in read('allplayers','team id first last'):
        names[r['team'],r['id']].append(r)
    fields = ('gid pn date site inning top_bot vis_home batteam pitteam batter pitcher event '
              'score_v score_h outs_pre outs_post br1_pre br2_pre br3_pre br1_post br2_post br3_post '
              'runs pa ab single double triple hr walk k hbp sf e1 e2 e3 e4 e5 e6 e7 e8 e9 pbp '
              'pitches nump pr2_pre lob_id1 lob_id2 lob_id3')
    for gid, rows in groupby(read('plays', fields),lambda x:x['gid']):
        if gid not in games:
            continue
        game=games.pop(gid)
        people=sorted({(r['team'],r['id']) for r in game['batting']+game['pitching']})
        game['allplayers']=[item for person in people for item in names[person]]
        game['plays']=list(rows)
        print(json.dumps(game, separators=(',',':')))
    if games:
        raise ValueError('Missing plays')
