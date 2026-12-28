"""Offline, deterministic one-game subset of the pinned official season archive."""
import csv, hashlib, io, json, pathlib, sys, zipfile
source = pathlib.Path(sys.argv[1])
target = pathlib.Path('examples/seoul')
target.mkdir(parents=True,exist_ok=True)
archive = hashlib.sha256(source.read_bytes()).hexdigest()
if archive != 'fd0a2b6bc16a2b8e54d45e854420467702bdefde92ef75a316be9364e2c2e832':
    raise ValueError("Unexpected release")
gid='SDN202403200'
files={}
people=set()
columns = {
 'gameinfo':'gid season date site number visteam hometeam innings gametype vruns hruns suspend forfeit htbf pbp',
 'batting':'gid id team stattype b_pa b_ab b_h b_w b_k b_d b_t b_hr b_sf b_hbp',
 'pitching':'gid id team stattype p_bfp p_ipouts',
 'teamstats':'gid team stattype b_r b_h d_e b_pa b_ab b_w b_k',
 'plays':'gid pn date site inning top_bot vis_home batteam pitteam batter pitcher event score_v score_h outs_pre outs_post br1_pre br2_pre br3_pre br1_post br2_post br3_post runs pa ab single double triple hr walk k hbp sf e1 e2 e3 e4 e5 e6 e7 e8 e9 pbp',
 'allplayers':'id team first last'
}
with zipfile.ZipFile(source) as z:
    for role,keys in columns.items():
        name='2024'+role+'.csv'
        dest=target/(role+'.csv')
        count=0
        with z.open(name) as raw, dest.open('w',newline='',encoding='utf8') as out:
            w=csv.DictWriter(out,['row']+keys.split(),extrasaction='ignore',lineterminator='\n')
            w.writeheader()
            for index,r in enumerate(csv.DictReader(io.TextIOWrapper(raw,encoding='utf-8-sig')),2):
                if role=='allplayers':
                    if (r['team'],r['id']) not in people: continue
                elif r['gid']!=gid: continue
                if role in ('batting','pitching'): people.add((r['team'],r['id']))
                w.writerow(dict(r,row=index))
                count+=1

        files[role]=dict(source=name,rows=count,sha256=hashlib.sha256(dest.read_bytes()).hexdigest())
manifest=dict(version=1,gid=gid,archive=archive,source='https://www.retrosheet.org/downloads/2024/2024csvs.zip',retrieved='2026-12-25',files=files)
(target/'manifest.json').write_bytes((json.dumps(manifest,indent=2)+'\n').encode())
