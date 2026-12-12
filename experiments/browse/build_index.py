"""Prototype for paged, disk-backed discovery indexes. Synthetic CI only."""
import hashlib
import json
import pathlib
import re
import sqlite3
import tempfile
import unicodedata
from collections import Counter

PAGE_SIZE = 50
MAX_PAGE_BYTES = 128 * 1024
ROWS = ("あいうえお","かきくけこ","さしすせそ","たちつてと","なにぬねの","はひふへほ","まみむめも","やゆよ","らりるれろ","わをん")
SMALL = str.maketrans("ぁぃぅぇぉっゃゅょゎ","あいうえおつやゆよわ")

def normalized(s):
    return unicodedata.normalize("NFKC",s).strip().casefold()

def kana(s):
    return "".join(chr(ord(c)-96) if "ァ"<=c<="ヶ" else c for c in normalized(s)).translate(SMALL)

def classify(name, reading=""):
    # Reading must be supplied from a trusted catalog source, never guessed.
    value = kana(reading or name)
    plain = "".join(c for c in unicodedata.normalize("NFD",value) if not unicodedata.combining(c))
    first = plain[:1]
    if first and "a"<=first<="z":
        return first.upper(),plain
    for i,row in enumerate(ROWS):
        if first and first in row:
            return "kana-"+str(i),plain
    if first and first.isdecimal():
        return "number",plain
    if first and unicodedata.name(first,"").startswith(("CJK","IDEOGRAPH")):
        return "reading-unknown",plain
    return "other",plain

def artist_token(aid):
    return hashlib.sha256(aid.encode("utf-8")).hexdigest()

def field(value, limit=300):
    if not isinstance(value,str) or not value.strip() or len(value)>limit:
        raise ValueError("Invalid field")
    return value.strip()

def build(rows, directory):
    """Rows contain verified vinyl track credits, stable artist IDs and known readings.
    No audio, image, network, source downloading or publishing here.
    Input is an iterable; SQLite stores sortable records on disk.
    """
    directory=pathlib.Path(directory)
    directory.mkdir(exist_ok=False)
    db=sqlite3.connect(directory/"staging.sqlite")
    try:
        db.executescript("""
        CREATE TABLE artists(id TEXT PRIMARY KEY, name TEXT, reading TEXT, bucket TEXT, sort TEXT);
        CREATE TABLE songs(artist_id TEXT, name TEXT, reading TEXT, bucket TEXT, sort TEXT, PRIMARY KEY(artist_id,name));
        """)
        count=0
        for row in rows:
            if row.get("vinyl_verified") is not True:
                continue
            aid=field(row["artist_id"],100)
            a=field(row["artist"])
            t=field(row["title"])
            ar=row.get("artist_reading") or ""
            tr=row.get("title_reading") or ""
            if ar: ar=field(ar)
            if tr: tr=field(tr)
            ab,ak=classify(a,ar)
            tb,tk=classify(t,tr)
            db.execute("INSERT OR IGNORE INTO artists VALUES(?,?,?,?,?)",(aid,a,ar,ab,ak))
            # Conflicting canonical names/readings need upstream resolution.
            if db.execute("SELECT name,reading FROM artists WHERE id=?",(aid,)).fetchone()!=(a,ar):
                raise ValueError("Inconsistent artist metadata")
            db.execute("INSERT OR IGNORE INTO songs VALUES(?,?,?,?,?)",(aid,t,tr,tb,tk))
            if db.execute("SELECT reading FROM songs WHERE artist_id=? AND name=?",(aid,t)).fetchone()!=(tr,):
                raise ValueError("Inconsistent title reading")
            count+=1
            if count%5000==0: db.commit()
        db.executescript("""
        CREATE INDEX artist_browse ON artists(bucket,sort,name,id);
        CREATE INDEX song_browse ON songs(bucket,sort,name,artist_id);
        CREATE INDEX artist_songs ON songs(artist_id,sort,name);
        """)
        db.commit()
        stats=Counter()
        def pages(kind,group,cursor):
            # One page at a time plus one lookahead row. No full list in memory.
            def convert(r):
                if kind=="artists":
                    aid,name,reading=r
                    return {"artistId":aid,"artist":name,"reading":reading}
                aid,a,name,reading=r
                return {"artistId":aid,"artist":a,"title":name,"reading":reading}
            page=1
            batch=cursor.fetchmany(PAGE_SIZE)
            while batch:
                following=cursor.fetchmany(PAGE_SIZE)
                payload={"items":[convert(r) for r in batch],"nextPage":page+1 if following else None}
                raw=json.dumps(payload,ensure_ascii=False,separators=(",",":")).encode()
                if len(raw)>MAX_PAGE_BYTES: raise ValueError("Page exceeds byte budget")
                path=directory/kind/group
                path.mkdir(parents=True,exist_ok=True)
                (path/f"{page}.json").write_bytes(raw)
                stats["pages"]+=1
                stats["bytes"]+=len(raw)
                stats["max_page_bytes"]=max(stats["max_page_bytes"],len(raw))
                page+=1
                batch=following
            return page-1
        groups={"artists":{},"songs":{}}
        for (bucket,) in db.execute("SELECT DISTINCT bucket FROM artists ORDER BY bucket"):
            groups["artists"][bucket]=pages("artists",bucket,db.execute("SELECT id,name,reading FROM artists WHERE bucket=? ORDER BY sort,name,id",(bucket,)))
        for (bucket,) in db.execute("SELECT DISTINCT bucket FROM songs ORDER BY bucket"):
            groups["songs"][bucket]=pages("songs",bucket,db.execute("SELECT s.artist_id,a.name,s.name,s.reading FROM songs s JOIN artists a ON a.id=s.artist_id WHERE s.bucket=? ORDER BY s.sort,s.name,a.name,s.artist_id",(bucket,)))
        for (aid,) in db.execute("SELECT id FROM artists ORDER BY id"):
            pages("artist-songs",artist_token(aid),db.execute("SELECT s.artist_id,a.name,s.name,s.reading FROM songs s JOIN artists a ON a.id=s.artist_id WHERE s.artist_id=? ORDER BY s.sort,s.name",(aid,)))
        result={"version":1,"pageSize":PAGE_SIZE,"groups":groups}
        (directory/"manifest.json").write_text(json.dumps(result,separators=(",",":")),encoding="utf-8")
        return {**stats,"input_rows":count,"artists":db.execute("SELECT count(*) FROM artists").fetchone()[0],"songs":db.execute("SELECT count(*) FROM songs").fetchone()[0]}
    finally:
        db.close()

def test():
    assert classify("山下達郎","やましたたつろう")[0]=="kana-7"
    assert classify("山下達郎")[0]=="reading-unknown"
    assert classify("ガラス")[0]=="kana-1"
    assert classify("Ａaliyah")[0]=="A"
    assert classify("2Pac")[0]=="number"
    assert classify("!Test")[0]=="other"
    def row(aid,a,t,ar="",tr="",verified=True):
        return {"artist_id":aid,"artist":a,"title":t,"artist_reading":ar,"title_reading":tr,"vinyl_verified":verified}
    def fixture():
        yield row("jp:1","山下達郎","クリスマス・イブ","やましたたつろう")
        yield row("jp:2","坂本龍一","戦場のメリークリスマス","さかもとりゅういち","せんじょうのめりーくりすます")
        yield row("jp:3","未知名","未知曲")
        yield row("en:1","Sade","Smooth Operator")
        yield row("en:1","Sade","Smooth Operator") # duplicate across pressings
        yield row("en:2","Example","Same Song")
        yield row("en:3","Example","Same Song") # same name, distinct artist IDs
        yield row("cd:1","CD Only","Never On Vinyl",verified=False)
        for i in range(100000):
            aid=i//100
            yield row("synthetic:"+str(aid),f"Synthetic {aid:04d}",f"Song {i:06d}")
    with tempfile.TemporaryDirectory() as temp:
        root=pathlib.Path(temp)/"index"
        stats=build(fixture(),root)
        def load(kind,group,page=1):
            return json.loads((root/kind/group/f"{page}.json").read_text())
        assert stats["songs"]==100006
        assert stats["artists"]==1006
        assert load("artists","kana-7")["items"][0]["artist"]=="山下達郎"
        assert load("songs","kana-1")["items"][0]["title"]=="クリスマス・イブ"
        assert load("artists","reading-unknown")["items"][0]["artist"]=="未知名"
        assert not (root/"artists"/"C").exists()
        p=load("artist-songs",artist_token("synthetic:0"))
        assert len(p["items"])==50 and p["nextPage"]==2
        p2=load("artist-songs",artist_token("synthetic:0"),2)
        assert len(p2["items"])==50 and p2["nextPage"] is None
        assert len({x["title"] for x in p["items"]+p2["items"]})==100
        assert len(load("artist-songs",artist_token("en:1"))["items"])==1
        assert load("artist-songs",artist_token("en:2"))["items"][0]["artistId"]=="en:2"
        assert load("artist-songs",artist_token("en:3"))["items"][0]["artistId"]=="en:3"
        assert stats["max_page_bytes"]<=MAX_PAGE_BYTES
        print("BROWSE INDEX PASS",json.dumps({**stats,"synthetic":True,"page_size":PAGE_SIZE,"network_measured":False,"published":False},ensure_ascii=False),flush=True)

if __name__=="__main__":
    test()
