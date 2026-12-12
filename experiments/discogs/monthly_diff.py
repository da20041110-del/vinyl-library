"""Synthetic monthly snapshot comparison; no network, no publication."""
import hashlib
import json
import sqlite3
import tempfile
import pathlib

def digest(row):
    return hashlib.sha256(json.dumps(row,ensure_ascii=False,sort_keys=True,separators=(",",":")).encode()).hexdigest()

def stage(db, table, rows):
    if table not in ("previous","incoming"): raise ValueError("invalid table")
    db.execute(f"CREATE TABLE {table}(id INTEGER PRIMARY KEY, digest TEXT NOT NULL)")
    batch=[]
    for row in rows:
        rid=row["id"]
        if type(rid) is not int or rid<=0: raise ValueError("invalid id")
        batch.append((rid,digest(row)))
        if len(batch)==5000:
            db.executemany(f"INSERT INTO {table} VALUES(?,?)",batch)
            batch.clear()
    db.executemany(f"INSERT INTO {table} VALUES(?,?)",batch)
    return db.execute(f"SELECT count(*) FROM {table}").fetchone()[0]

def compare(db, previous, incoming, *, verified_complete=False, expected_count=None, allow_large_removal=False):
    # Completeness must come from verified source EOF/checksum, not merely row count.
    # Never authorize deletes from an incomplete download.
    if not verified_complete or type(expected_count) is not int or expected_count<=0:
        raise ValueError("complete verified snapshot required")
    with db:
        old=stage(db,"previous",previous)
        new=stage(db,"incoming",incoming)
        if new!=expected_count: raise ValueError("snapshot count mismatch")
        queries={
          "added":"SELECT n.id FROM incoming n LEFT JOIN previous p ON n.id=p.id WHERE p.id IS NULL ORDER BY n.id",
          "changed":"SELECT n.id FROM incoming n JOIN previous p ON n.id=p.id WHERE n.digest!=p.digest ORDER BY n.id",
          "removed":"SELECT p.id FROM previous p LEFT JOIN incoming n ON n.id=p.id WHERE n.id IS NULL ORDER BY p.id",
          "unchanged":"SELECT n.id FROM incoming n JOIN previous p ON n.id=p.id WHERE n.digest=p.digest ORDER BY n.id",
        }
        counts={k:db.execute("SELECT count(*) FROM ("+q+")").fetchone()[0] for k,q in queries.items()}
        if old and counts["removed"]*20>old and not allow_large_removal:
            raise ValueError("more than 5 percent removed; review required")
        assert counts["added"]+counts["changed"]+counts["unchanged"]==new
        assert counts["removed"]+counts["changed"]+counts["unchanged"]==old
    return counts, queries

def test():
    def rows(start,end,modified=False):
        for i in range(start,end):
            yield {"id":i,"title":f"Record {i}","tracks":["Original", "Remix"] if modified and i%100==0 else ["Original"]}
    with tempfile.TemporaryDirectory() as temp:
        db=sqlite3.connect(pathlib.Path(temp)/"diff.sqlite")
        counts,q=compare(db,rows(1,100001),rows(101,100201,True),verified_complete=True,expected_count=100100)
        assert counts=={"added":200,"changed":999,"removed":100,"unchanged":98901},counts
        assert db.execute(q["removed"]).fetchone()==(1,)
        assert db.execute(q["changed"]).fetchone()==(200,)
        db.close()
    for options in ({},{"verified_complete":True,"expected_count":2},{"verified_complete":True,"expected_count":1}):
        db=sqlite3.connect(":memory:")
        try:
            compare(db,rows(1,101),rows(1,2),**options)
            raise AssertionError("unsafe snapshot accepted")
        except ValueError: pass
        finally: db.close()
    db=sqlite3.connect(":memory:")
    try:
        compare(db,rows(1,3),[{"id":1},{"id":1}],verified_complete=True,expected_count=2)
        raise AssertionError("duplicate accepted")
    except sqlite3.IntegrityError: pass
    finally: db.close()
    print("MONTHLY DIFF PASS",json.dumps({**counts,"synthetic":True,"incomplete_rejected":True,"count_mismatch_rejected":True,"large_removal_rejected":True,"duplicate_rejected":True,"published":False}),flush=True)

if __name__=="__main__": test()
