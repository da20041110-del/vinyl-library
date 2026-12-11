"""Disk-backed index builder prototype. Synthetic data only by default.

No downloads, uploads, production deployment, or credential use.
The local XML reader can be used with an authorized dump only after
its license and intended use have been confirmed independently.
"""
import argparse
import gzip
import hashlib
import json
import pathlib
import sqlite3
import tempfile
import xml.etree.ElementTree as ET
from collections import defaultdict
import benchmark as v2
import measure as v1
import pack_benchmark as v3

MAX_PACK_BYTES = 2 * 1024**3 - 1
MAX_SHARD_BYTES = 4 * 1024**2

def local_rows(source):
    """Iterate complete release records from a local gzip file, not a URL."""
    with gzip.open(source, "rb") as stream:
        root = None
        for event, elem in ET.iterparse(stream, events=("start","end")):
            if root is None:
                root = elem
                if root.tag != "releases":
                    raise ValueError("Unexpected dump root")
            if event == "end" and elem.tag == "release":
                yield from v1.extract(elem)
                root.remove(elem)

def encode(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",",":"))

def build_disk(rows, directory):
    directory = pathlib.Path(directory)
    directory.mkdir(exist_ok=False)
    db_path = directory / "staging.sqlite"
    db = sqlite3.connect(db_path)
    total = 0
    try:
        db.execute("CREATE TABLE postings (shard INTEGER, term TEXT, rid INTEGER, song TEXT, credits TEXT, pos TEXT, metadata TEXT)")
        batch = []
        for row in rows:
            rid,song,credits,title,artists,date,country,formats,labels,pos = row
            meta = encode([title,artists,date,country,formats,labels])
            for term in v2.track_keys(song):
                batch.append((v1.key(term),term,rid,song,encode(credits),pos,meta))
            total += 1
            if len(batch) >= 5000:
                db.executemany("INSERT INTO postings VALUES (?,?,?,?,?,?,?)",batch)
                db.commit()
                batch.clear()
        if batch:
            db.executemany("INSERT INTO postings VALUES (?,?,?,?,?,?,?)",batch)
            db.commit()
        db.execute("CREATE INDEX shard_order ON postings(shard,term,rid)")
        db.commit()
        manifest = {}
        pack_sizes = {}
        handle = None
        active_pack = None
        try:
            # Only one logical shard is assembled in memory at a time.
            for (shard,) in db.execute("SELECT DISTINCT shard FROM postings ORDER BY shard"):
                part = {"r":{},"t":defaultdict(list)}
                # Oversized postings are a hard failure, not a silently
                # truncated index. Future schema may split hot title shards.
                raw_budget = 0
                for term,rid,song,credits,pos,meta in db.execute(
                    "SELECT term,rid,song,credits,pos,metadata FROM postings WHERE shard=? ORDER BY term,rid",(shard,)):
                    raw_budget += len(term.encode())+len(song.encode())+len(credits.encode())+len(pos.encode())+len(meta.encode())+64
                    if raw_budget > 64*1024**2:
                        raise ValueError("Hot shard exceeds 64 MiB assembly budget")
                    part["r"][str(rid)] = json.loads(meta)
                    part["t"][term].append([rid,song,json.loads(credits),pos])
                blob = v2.pack(part)
                if len(blob) > MAX_SHARD_BYTES:
                    raise ValueError("Hot shard requires finer partitioning")
                pack = shard // 64
                if active_pack != pack:
                    if handle:
                        handle.close()
                    handle = (directory / f"pack-{pack:02d}.bin").open("xb")
                    active_pack = pack
                offset = handle.tell()
                if offset+len(blob)>MAX_PACK_BYTES:
                    raise ValueError("Pack exceeds release asset size limit")
                handle.write(blob)
                manifest[str(shard)] = [pack,offset,len(blob),hashlib.sha256(blob).hexdigest()]
                pack_sizes[pack] = offset+len(blob)
        finally:
            if handle:
                handle.close()
        # Publish a completion marker locally only after all packs are written.
        (directory/"manifest.json").write_text(encode(manifest),encoding="utf-8")
        return {"rows":total,"shards":len(manifest),"packs":len(pack_sizes),"pack_bytes":sum(pack_sizes.values()),"max_pack_bytes":max(pack_sizes.values(),default=0),"manifest":manifest}
    finally:
        db.close()

def test():
    with tempfile.TemporaryDirectory() as tmp:
        root=pathlib.Path(tmp)
        # Exercise the actual gzip/XML input path with synthetic records.
        source=root/"fixture.xml.gz"
        source.write_bytes(gzip.compress(v1.fixture()))
        fixture_dir=root/"fixture"
        first=build_disk(local_rows(source),fixture_dir)
        def read(directory,pack,start,end):
            with (directory/f"pack-{pack:02d}.bin").open("rb") as file:
                file.seek(start)
                return file.read(end-start+1)
        hits=v3.lookup(lambda p,a,b:read(fixture_dir,p,a,b),first["manifest"],"Example Song","Example Artist")
        assert first["rows"]==2 and len(hits)==2
        assert not v3.lookup(lambda p,a,b:read(fixture_dir,p,a,b),first["manifest"],"Example Song","Wrong Artist")
        assert "White Label" in hits[0][7]
        # Stream a larger synthetic iterable directly into disk staging.
        directory=root/"larger"
        result=build_disk(v3.rows(25000),directory)
        assert result["rows"]==100000
        for row in list(v3.rows(50)):
            actual=v3.lookup(lambda p,a,b:read(directory,p,a,b),result["manifest"],row[1],row[2][0])
            assert any(r[0]==row[0] and r[1]==row[1] and r[-1]==row[-1] for r in actual)
        result.pop("manifest")
        print("DISK BUILD PASS",json.dumps({**result,"synthetic":True,"lookup_checks":200,"fixture_gzip_xml_pass":True,"published":False}),flush=True)

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--local-authorized-dump",type=pathlib.Path)
    parser.add_argument("--output",type=pathlib.Path)
    parser.add_argument("--license-confirmed",action="store_true")
    args=parser.parse_args()
    if args.local_authorized_dump:
        if not args.license_confirmed or not args.output:
            parser.error("Authorized local dump, confirmed license and new output directory required")
        result=build_disk(local_rows(args.local_authorized_dump),args.output)
        result.pop("manifest")
        print(json.dumps(result),flush=True)
    else:
        test()
