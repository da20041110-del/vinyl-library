"""One bounded read of a tiny synthetic GitHub fixture; never contacts Discogs."""
import hashlib
import json
import os
import pathlib
import urllib.request
import urllib.error

path = pathlib.Path(__file__).with_name("range-fixture.txt")
expected = path.read_bytes()
start, end = 512, 1023
url = "https://raw.githubusercontent.com/" + os.environ["GITHUB_REPOSITORY"] + "/" + os.environ["GITHUB_SHA"] + "/experiments/discogs/range-fixture.txt"
req = urllib.request.Request(url, headers={"Range":f"bytes={start}-{end}","Accept-Encoding":"identity","User-Agent":"VINYL-LIBRARY bounded synthetic range test"})
result = {"host":"raw.githubusercontent.com","expected_bytes":end-start+1,"verified":False}
try:
    with urllib.request.urlopen(req, timeout=20) as res:
        result.update(status=res.status, content_range=res.headers.get("Content-Range"), content_length=res.headers.get("Content-Length"), encoding=res.headers.get("Content-Encoding"))
        # A 200 or incorrect range is not accepted; close without reading.
        if res.status == 206 and res.headers.get("Content-Range")==f"bytes {start}-{end}/{len(expected)}" and res.headers.get("Content-Encoding","identity")=="identity":
            payload=res.read(end-start+2)
            result["received_bytes"]=len(payload)
            result["verified"]=payload==expected[start:end+1]
except urllib.error.HTTPError as err:
    result["status"]=err.code
    err.close()
except OSError as err:
    result["network_error"]=type(err).__name__
print("RAW RANGE RESULT",json.dumps(result),flush=True)
# The result is a capability observation, not a deployment approval.
