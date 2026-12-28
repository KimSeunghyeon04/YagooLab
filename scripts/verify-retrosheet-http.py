"""Compare the running local workbench with the pinned Retrosheet CSVs, independently of the adapter."""
import argparse
from collections import Counter, defaultdict
import csv
import hashlib
import io
import json
from urllib.request import urlopen
from zipfile import ZipFile

parser = argparse.ArgumentParser()
parser.add_argument("archive")
parser.add_argument("--port", type=int, default=5183)
parser.add_argument("--league", default="mlb")
args = parser.parse_args()
if not args.league.isascii() or not args.league.replace("-", "").isalnum():
    parser.error("Invalid league key")
if not __debug__:
    parser.error("Run with assertions enabled")
excluded = {"CHA202404010", "KCA202404250", "MIN202407040", "NYA202405050"}
columns = {
    "batting": ("pa:plateAppearances ab:atBats h:hits d:doubles t:triples hr:homeRuns r:runs "
                "w:walks iw:intentionalWalks hbp:hitByPitch k:strikeouts sf:sacrificeFlies sh:sacrificeBunts"),
    "pitching": ("ipouts:outsRecorded bfp:battersFaced h:hits r:runs er:knownEarnedRuns "
                 "w:walks iw:intentionalWalks k:strikeouts hbp:hitByPitch"),
}


def check(kind, group, expected):
    url = f"http://127.0.0.1:{args.port}/api/leagues/{args.league}/v2/analysis/statistics/{kind}"
    checked = 0
    seen = set()
    page = 1
    while True:
        with urlopen(f"{url}?season=2024&limit=200&group={group}&page={page}", timeout=60) as response:
            result = json.load(response)
        assert result["total"] == len(expected) and result["rows"]
        for row in result["rows"]:
            key = row["teamId"], row["playerId"]
            assert key in expected and key not in seen, key
            seen.add(key)
            for field, value in expected[key].items():
                assert row[field] == value, (key, field, value, row[field])
                checked += 1
        if len(seen) == result["total"]:
            break
        page += 1
    assert seen == set(expected)
    print(kind, group, len(seen), checked)


with open(args.archive, "rb") as source:
    digest = hashlib.file_digest(source, "sha256").hexdigest()
    assert digest == "fd0a2b6bc16a2b8e54d45e854420467702bdefde92ef75a316be9364e2c2e832"
    source.seek(0)
    with ZipFile(source) as archive:
        for kind, spec in columns.items():
            fields = {kind[0] + "_" + k: v for k, v in (pair.split(":") for pair in spec.split())}
            team_games = defaultdict(set)
            players = defaultdict(Counter)
            teams = defaultdict(Counter)
            with archive.open("2024" + kind + ".csv") as raw:
                for row in csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8-sig", newline="")):
                    if row["gametype"] != "regular" or row["gid"] in excluded:
                        continue
                    if kind == "batting" and not row["b_lp"]:
                        assert not any(int(row[k]) for k in fields)
                        continue
                    team, player = row["team"], row["id"]
                    values = {v: int(row[k]) for k, v in fields.items()}
                    players[team, player].update(values)
                    players[team, player]["games"] += 1
                    teams[team, None].update(values)
                    team_games[team].add(row["gid"])
            for team, games in team_games.items():
                teams[team, None]["games"] = len(games)
            assert len(teams) == 30 and sum(map(len, team_games.values())) == 4850
            check(kind, "team", teams)
            check(kind, "player", players)
