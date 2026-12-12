"""Verified local gzip import, with no network access or publishing."""
import gzip
import hashlib
import hmac
import io
import json
import pathlib
import re
import tempfile
import xml.etree.ElementTree as ET

import disk_builder
import measure

def parse_checksums(text):
    entries = {}
    for line in text.splitlines():
        if not line.strip():
            continue
        parts = line.split()
        if len(parts) != 2:
            raise ValueError("invalid checksum line")
        value, name = parts
        if not re.fullmatch(r"[0-9a-fA-F]{64}", value) or not re.fullmatch(r"discogs_[0-9]{8}_(?:artists|labels|masters|releases)\.xml\.gz", name):
            raise ValueError("invalid checksum entry")
        if name in entries:
            raise ValueError("duplicate checksum entry")
        entries[name] = value.lower()
    if not entries:
        raise ValueError("empty checksum file")
    return entries

class HashingReader:
    def __init__(self, source):
        self.source = source
        self.hash = hashlib.sha256()
        self.bytes_read = 0

    def read(self, size=-1):
        data = self.source.read(size)
        self.hash.update(data)
        self.bytes_read += len(data)
        return data

def verified_rows(source, expected):
    """Yield rows, but only finish successfully after XML/gzip EOF and SHA-256."""
    if not re.fullmatch(r"[0-9a-f]{64}", expected):
        raise ValueError("expected SHA-256 required")
    reader = HashingReader(source)
    root = None
    complete = False
    with gzip.GzipFile(fileobj=reader, mode="rb") as stream:
        for event, elem in ET.iterparse(stream, events=("start","end")):
            if root is None:
                root = elem
                if root.tag != "releases":
                    raise ValueError("unexpected XML root")
            if event == "end" and elem.tag == "release":
                yield from measure.extract(elem)
                root.remove(elem)
            if event == "end" and elem is root:
                complete = True
        # Force gzip integrity verification and EOF.
        if stream.read(1):
            raise ValueError("unconsumed decompressed data")
    if not complete or reader.read(1):
        raise ValueError("incomplete input")
    if not hmac.compare_digest(reader.hash.hexdigest(), expected):
        raise ValueError("SHA-256 mismatch")

def build_verified(source, expected, output):
    """No final output directory until verification and index building succeed.
    Output must be a new local directory. No remote publication.
    """
    output = pathlib.Path(output)
    if output.exists():
        raise FileExistsError(output)
    with tempfile.TemporaryDirectory(prefix=".discogs-stage-", dir=output.parent) as temp:
        staged = pathlib.Path(temp)/"catalog"
        result = disk_builder.build_disk(verified_rows(source, expected), staged)
        if output.exists():
            raise FileExistsError(output)
        staged.rename(output)
    return result

def test():
    checksum_file = pathlib.Path(__file__).with_name("discogs_20261201_CHECKSUM.txt")
    entries = parse_checksums(checksum_file.read_text(encoding="utf-8"))
    assert len(entries) == 4
    assert entries["discogs_20261201_releases.xml.gz"] == "7e3325632e7b4ca0e14dc6b8208ee372f857f2c68fc3e6961d23e411309267bb"
    fixture = gzip.compress(measure.fixture())
    expected = hashlib.sha256(fixture).hexdigest()
    with tempfile.TemporaryDirectory() as temp:
        base = pathlib.Path(temp)
        result = build_verified(io.BytesIO(fixture), expected, base/"ok")
        assert result["rows"] == 2
        assert (base/"ok"/"manifest.json").is_file()
        failures = [
            ("wrong-hash", fixture, "0"*64),
            ("truncated", fixture[:-8], expected),
            ("malformed-xml", gzip.compress(b"<releases>"), None),
        ]
        for name, payload, wanted in failures:
            try:
                build_verified(io.BytesIO(payload), wanted or hashlib.sha256(payload).hexdigest(), base/name)
                raise AssertionError("bad input accepted: "+name)
            except (ValueError, EOFError, OSError, ET.ParseError):
                assert not (base/name).exists()
        assert not list(base.glob(".discogs-stage-*"))
    print("CHECKSUM GATE PASS",json.dumps({"official_checksum_entries":len(entries),"synthetic_good_import":True,"wrong_hash_rejected":True,"truncated_rejected":True,"malformed_xml_rejected":True,"partial_output_removed":True,"real_dump_verified":False,"published":False}),flush=True)

if __name__ == "__main__":
    test()
