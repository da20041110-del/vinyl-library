"""Synthetic-only pack/range experiment; no external network, no publishing."""
import collections
import hashlib
import io
import json
import random
import time
import benchmark as v2
import measure as v1

PACKS = 64
MAX_SHARD_BYTES = 4 * 1024 * 1024

def make_packs(blobs):
    packs = {}
    entries = {}
    for shard, blob in sorted(blobs.items()):
        pack = shard // 64
        out = packs.setdefault(pack, io.BytesIO())
        entries[str(shard)] = [pack, out.tell(), len(blob), hashlib.sha256(blob).hexdigest()]
        out.write(blob)
    return {p:b.getvalue() for p,b in packs.items()}, entries

def lookup(read_range, entries, title, artist=""):
    shard = v1.key(title)
    entry = entries.get(str(shard))
    if not entry:
        return []
    pack, offset, length, digest = entry
    if not (0 < length <= MAX_SHARD_BYTES):
        raise ValueError("Shard too large; no unbounded download")
    blob = read_range(pack, offset, offset+length-1)
    if len(blob) != length or hashlib.sha256(blob).hexdigest() != digest:
        raise ValueError("Range integrity failure")
    return v2.search({shard:blob},title,artist)

def rows(n=100000):
    # Intentionally repeated popular titles, aliases, and versions.
    for rid in range(1,n+1):
        artist="Synthetic Artist "+str(rid%20000)
        names=[artist,"Alias "+str(rid%20000)]
        for j in range(4):
            title="Synthetic Song "+str((rid*11+j*71)%150000)
            if j==0 and rid%5==0:
                title="Common Song"
            if j==1 and rid%4==0:
                title+=" (Club Remix)"
            yield [rid,title,names,"Synthetic Release "+str(rid),[artist],
                   str(1980+rid%40),"JP",
                   ["12 inch",["Promo","White Label","Unofficial Release","Test Pressing"][rid%4]],
                   [["Synthetic Label","CAT-"+str(rid)]],"A"+str(j+1)]

def run():
    started=time.monotonic()
    source=list(rows())
    baseline,blobs=v2.build(source)
    packs,entries=make_packs(blobs)
    assert len(packs)<=PACKS
    assert sum(map(len,packs.values()))==sum(map(len,blobs.values()))
    transferred=[]
    def read_range(pack,start,end):
        result=packs[pack][start:end+1]
        transferred.append(len(result))
        return result
    sample=random.Random(1312).sample(source,300)
    elapsed=[]
    for row in sample:
        t=time.perf_counter()
        hits=lookup(read_range,entries,row[1],row[2][1])
        assert any(x[0]==row[0] and x[1]==row[1] and x[-1]==row[-1] for x in hits)
        elapsed.append((time.perf_counter()-t)*1000)
    remix=next(r for r in source if r[1].endswith("(Club Remix)"))
    assert any(x[0]==remix[0] for x in lookup(read_range,entries,remix[1].split(" (")[0],remix[2][0]))
    assert not lookup(read_range,entries,"Common Song","Nonexistent Artist")
    assert not lookup(read_range,entries,"No Such Synthetic Track")
    try:
        lookup(lambda p,a,b: packs[p],entries,sample[0][1])
        raise AssertionError("Full-file response must not be accepted")
    except ValueError:
        pass
    try:
        lookup(lambda p,a,b: b"x"*(b-a+1),entries,sample[0][1])
        raise AssertionError("Corruption must not be accepted")
    except ValueError:
        pass
    def p95(values):
        return round(sorted(values)[int(.95*(len(values)-1))],3)
    print("PACK V3 RESULT",json.dumps({
        "synthetic":True,"releases":100000,"track_rows":len(source),
        "logical_shards":len(blobs),"physical_packs":len(packs),
        "v1_gzip_bytes":baseline,"v2_v3_gzip_bytes":sum(map(len,packs.values())),
        "manifest_bytes":len(json.dumps(entries,separators=(",",":")).encode()),
        "largest_pack_bytes":max(map(len,packs.values())),
        "largest_shard_bytes":max(map(len,blobs.values())),
        "p95_local_query_ms":p95(elapsed),
        "p95_range_bytes":p95(transferred[:300]),"known_track_roundtrips":300,
        "wrong_artist_rejected":True,"base_remix_lookup":True,
        "full_response_rejected":True,"corruption_rejected":True,
        "elapsed_seconds":round(time.monotonic()-started,2),
        "network_measured":False,"real_data_published":False}),flush=True)

if __name__=="__main__":
    run()
