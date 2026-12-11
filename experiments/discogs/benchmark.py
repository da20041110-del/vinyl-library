"""Bounded comparison of searchable layouts. Aggregate results only; no real data published."""
import collections
import gzip
import json
import random
import re
import time
import xml.etree.ElementTree as ET
import measure as v1

v1.MAX_COMPRESSED = 32 * 1024 * 1024
v1.MAX_XML = 256 * 1024 * 1024
v1.MAX_RELEASES = 50000
SHARDS = 4096

def track_keys(title):
    keys = [v1.norm(title)]
    # Only strip a clearly labelled parenthesized version suffix, not arbitrary
    # subtitles. The original full title is always preserved.
    base = re.sub(r"\s*[\(\[][^)\]]*\b(?:remix|mix|edit|version|instrumental|radio|dub|acapella|a cappella)\b[^)\]]*[\)\]]\s*$", "", title, flags=re.I)
    if base != title and v1.norm(base):
        keys.append(v1.norm(base))
    return list(dict.fromkeys(keys))

def collect(chunks):
    parser = ET.XMLPullParser(events=("start","end"))
    root = None
    rows = []
    releases = vinyl = nbytes = 0
    for chunk in chunks:
        nbytes += len(chunk)
        if nbytes > v1.MAX_XML:
            break
        parser.feed(chunk)
        for event, el in parser.read_events():
            if root is None and event == "start":
                root = el
                if root.tag != "releases":
                    raise ValueError("unexpected XML root")
            if event == "end" and el.tag == "release":
                releases += 1
                found = v1.extract(el)
                vinyl += bool(found)
                rows.extend(found)
                root.remove(el)
                if releases >= v1.MAX_RELEASES:
                    return rows, releases, vinyl, nbytes
    return rows, releases, vinyl, nbytes

def pack(obj):
    return gzip.compress(json.dumps(obj,ensure_ascii=False,separators=(",",":")).encode(),compresslevel=6,mtime=0)

def build(rows):
    original = collections.defaultdict(list)
    indexed = collections.defaultdict(lambda: {"r":{},"t":collections.defaultdict(list)})
    for row in rows:
        rid,song,credits,title,artists,date,country,formats,labels,pos = row
        original[v1.key(song)].append(row)
        for key in track_keys(song):
            part = indexed[v1.key(key)]
            # One copy of each release's metadata per shard.
            part["r"][str(rid)] = [title,artists,date,country,formats,labels]
            part["t"][key].append([rid,song,credits,pos])
    baseline = sum(len(pack(v)) for v in original.values())
    blobs = {k:pack(v) for k,v in indexed.items()}
    return baseline, blobs

def search(blobs, title, artist=""):
    name = v1.norm(title)
    blob = blobs.get(v1.key(name))
    if not blob:
        return []
    data = json.loads(gzip.decompress(blob))
    target = v1.norm(artist)
    matches = []
    for rid,song,credits,pos in data["t"].get(name,[]):
        # Exact credited name, not an arbitrary substring; preserve ANV.
        if target and target not in {v1.norm(x) for x in credits}:
            continue
        matches.append([rid,song,credits,*data["r"][str(rid)],pos])
    return matches

def benchmark(rows,releases,vinyl,nbytes):
    started = time.monotonic()
    baseline, blobs = build(rows)
    build_seconds = time.monotonic()-started
    sample = random.Random(271828).sample(rows,min(300,len(rows)))
    durations = []
    recovered = 0
    sample_bytes = []
    for row in sample:
        before = time.perf_counter()
        hits = search(blobs,row[1],row[2][0])
        durations.append((time.perf_counter()-before)*1000)
        sample_bytes.append(len(blobs[v1.key(row[1])]))
        recovered += any(x[0] == row[0] and x[1] == row[1] and x[-1] == row[-1] for x in hits)
    assert recovered == len(sample)
    sizes = sorted(map(len,blobs.values()))
    def p95(values):
        return round(sorted(values)[int((len(values)-1)*.95)],3) if values else 0
    flags = collections.Counter()
    for row in rows:
        for flag in row[7]:
            if flag in {"Promo","White Label","Unofficial Release","Test Pressing"}:
                flags[flag] += 1
    return {"releases_examined":releases,"vinyl_releases_with_tracks":vinyl,"track_rows":len(rows),
            "xml_bytes_read":nbytes,"v1_gzip_bytes":baseline,"v2_gzip_bytes":sum(sizes),
            "v2_largest_shard_bytes":max(sizes,default=0),"v2_p95_shard_bytes":p95(sizes),
            "occupied_shards":len(blobs),"known_track_roundtrips":recovered,
            "roundtrip_tests":len(sample),"p95_local_query_ms":p95(durations),
            "p95_query_download_bytes":p95(sample_bytes),"build_seconds":round(build_seconds,3),
            "special_format_track_rows":dict(flags),
            "target_track_rows":len(search(blobs,"Every Little Thing I Do","Soul For Real")),
            "bounded_prefix_not_representative":True,"network_latency_measured":False,"published_real_data":False}

if __name__ == "__main__":
    rows,n,v,nb = collect([v1.fixture()])
    assert n == 5 and v == 2 and len(rows) == 2
    _, blobs = build(rows)
    assert len(search(blobs,"Example Song","Example Artist")) == 2
    assert len(search(blobs,"Example Song (Remix)","Example A.")) == 1
    assert not search(blobs,"Example Song","Wrong Artist")
    assert not search(blobs,"Example Song (Wrong Remix)","Example Artist")
    assert "White Label" in search(blobs,"Example Song","Example Artist")[0][7]
    assert "Unofficial Release" in search(blobs,"Example Song (Remix)","Example Artist")[0][7]
    print("V2 FIXTURE PASS",json.dumps(benchmark(rows,n,v,nb)),flush=True)
    rows,n,v,nb = collect(v1.live_chunks())
    assert n > 0 and rows
    print("V2 LIVE SAMPLE",json.dumps(benchmark(rows,n,v,nb)),flush=True)
