from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import os
import sys

ROOT = Path(__file__).resolve().parent
os.chdir(ROOT)

sys.stdout = open(ROOT / "server.out.log", "a", encoding="utf-8", buffering=1)
sys.stderr = open(ROOT / "server.err.log", "a", encoding="utf-8", buffering=1)

handler = partial(SimpleHTTPRequestHandler, directory=str(ROOT))
server = ThreadingHTTPServer(("127.0.0.1", 8765), handler)
print("Serving dashboard on http://127.0.0.1:8765/")
server.serve_forever()
