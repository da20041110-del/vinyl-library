"""Bounded, non-publishing feasibility experiment. No credentials or live API."""
import collections
import gzip
import hashlib
import io
import json
import re
import sys
import time
import unicodedata
import urllib.request
import xml.etree.ElementTree as ET
import zlib

MAX_COMPRESSED = 8 * 1024 * 1024
MAX_XML = 128 * 1024 * 1024
MAX_RELEASES = 10000
SHARDS = 4096
SOURCE = "https://data.discogs.com/?download=data%2F2026%2Fdiscogs_20261201_releases.xml.gz"

def norm(value):
    return " ".join("".join(c if c.isalnum() else " " for c in unicodedata.normalize("NFKC", value).casefold()).split())

def artist_names(el):
    if el is None:
        return []
    return list(dict.fromkeys(x for a in el.findall("artists/artist") for x in [a.findtext("name", ""), a.findtext("anv", "")] if x))

def extract(release):
    formats = release.findall("formats/format")
    # Mixed media: omit for now rather than infer from ambiguous positions.
    if not formats or any(f.get("name", "").casefold() != "vinyl" for f in formats):
        return []
    rid = release.get("id", "")
    if not rid.isdigit():
        return []
    names = artist_names(release)
    title = release.findtext("title", "")
    descriptors = list(dict.fromkeys(x.text for f in formats for x in f.findall("descriptions/description") if x.text))
    labels = [[x.get("name", ""), x.get("catno", "")] for x in release.findall("labels/label")]
    rows = []
    for t in release.findall("tracklist/track"):
        song = t.findtext("title", "")
        pos = t.findtext("position", "")
        # Do not treat headings as playable tracks.
        if not pos or not song or t.findtext("type_", "track") != "track":
            continue
        credits = artist_names(t) or names
        if not credits or all(norm(n) in {"various", "unknown artist", "no artist"} for n in credits):
            continue
        row = [int(rid), song, credits, title, names, release.findtext("released", ""), release.findtext("country", ""), descriptors, labels, pos]
        rows.append(row)
    return rows

def key(song):
    return int(hashlib.sha256(norm(song).encode()).hexdigest()[:3], 16)

def measure(chunks):
    parser = ET.XMLPullParser(events=("start", "end"))
    root = None
    buckets = collections.defaultdict(list)
    releases = vinyl = track_rows = xml_bytes = 0
    started = time.monotonic()
    truncated = False
    for chunk in chunks:
        xml_bytes += len(chunk)
        if xml_bytes > MAX_XML:
            truncated = True
            break
        parser.feed(chunk)
        for event, el in parser.read_events():
            if root is None and event == "start":
                root = el
                if root.tag != "releases":
                    raise ValueError("Unexpected root")
            if event == "end" and el.tag == "release" and root is not None:
                releases += 1
                rows = extract(el)
                vinyl += bool(rows)
                track_rows += len(rows)
                for row in rows:
                    buckets[key(row[1])].append(row)
                root.remove(el)
                if releases >= MAX_RELEASES:
                    truncated = True
                    break
        if truncated:
            break
    raw = compressed = largest = 0
    hits = 0
    # Measure actual encoded JSON and gzip size, not an estimate of raw XML.
    for shard, rows in buckets.items():
        payload = json.dumps(rows, ensure_ascii=False, separators=(",", ":")).encode()
        packed = gzip.compress(payload, compresslevel=6, mtime=0)
        raw += len(payload)
        compressed += len(packed)
        largest = max(largest, len(packed))
        decoded = json.loads(gzip.decompress(packed))
        for row in decoded[:1]:
            assert key(row[1]) == shard
            hits += 1
    return {"releases_examined": releases, "vinyl_releases_with_tracks": vinyl, "track_rows": track_rows,
            "xml_bytes_read": xml_bytes, "json_bytes": raw, "gzip_shard_bytes": compressed,
            "largest_sample_shard_bytes": largest, "occupied_shards": len(buckets), "roundtrip_shards": hits,
            "elapsed_seconds": round(time.monotonic()-started,3),
            "bounded_prefix_not_representative": True, "published_real_data": False}

def live_chunks():
    # Strict compressed byte and decompressed byte ceilings, even if Range ignored.
    request = urllib.request.Request(SOURCE, headers={"Range": "bytes=0-"+str(MAX_COMPRESSED-1), "Accept-Encoding":"identity", "User-Agent":"VINYL-LIBRARY feasibility sample (8 MiB maximum)"})
    decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
    remaining = MAX_COMPRESSED
    with urllib.request.urlopen(request, timeout=20) as response:
        if not response.geturl().startswith("https://"):
            raise ValueError("Insecure redirect")
        if response.status not in (200, 206):
            raise ValueError("Unexpected status")
        while remaining:
            data = response.read(min(32768, remaining))
            if not data:
                break
            remaining -= len(data)
            while data:
                out = decoder.decompress(data, 65536)
                data = decoder.unconsumed_tail
                if out:
                    yield out
                if decoder.eof:
                    return

def fixture():
    return b"""<releases>
    <release id="1"><title>Example single</title><artists><artist><name>Example Artist</name></artist></artists><formats><format name="Vinyl"><descriptions><description>12&quot;</description><description>Promo</description><description>White Label</description></descriptions></format></formats><labels><label name="Not On Label" catno="EX-1"/></labels><tracklist><track><position>A1</position><title>Example Song</title></track></tracklist></release>
    <release id="2"><title>Example unofficial</title><artists><artist><name>Various</name></artist></artists><formats><format name="Vinyl"><descriptions><description>Unofficial Release</description></descriptions></format></formats><tracklist><track><position>B1</position><title>Example Song (Remix)</title><artists><artist><name>Example Artist</name><anv>Example A.</anv></artist></artists></track></tracklist></release>
    <release id="3"><formats><format name="CD"/></formats><tracklist><track><position>1</position><title>Example Song</title></track></tracklist></release>
    <release id="4"><formats><format name="Vinyl"/><format name="CD"/></formats><tracklist><track><position>A1</position><title>Example Song</title></track></tracklist></release>
    <release id="5"><artists><artist><name>Various</name></artist></artists><formats><format name="Vinyl"/></formats><tracklist><track><position>A1</position><title>Uncredited</title></track></tracklist></release>
    </releases>"""

if __name__ == "__main__":
    synthetic = measure([fixture()])
    assert synthetic["releases_examined"] == 5
    assert synthetic["vinyl_releases_with_tracks"] == 2
    assert synthetic["track_rows"] == 2
    root = ET.fromstring(fixture())
    assert "White Label" in extract(root[0])[0][7]
    assert "Unofficial Release" in extract(root[1])[0][7]
    assert extract(root[1])[0][2] == ["Example Artist","Example A."]
    assert key("ＥＸＡＭＰＬＥ Song") == key("example song")
    print("FIXTURE PASS",json.dumps(synthetic),flush=True)
    if "--live" in sys.argv:
        result = measure(live_chunks())
        print("LIVE SAMPLE",json.dumps(result),flush=True)
        assert result["releases_examined"] > 0, "No complete releases received"
        assert result["track_rows"] > 0, "No indexed vinyl tracks in sample"
