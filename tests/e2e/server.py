"""Local stand-in for Amazon used by the end-to-end test.

Serves synthetic product pages (built from tests/fixtures/two-dimensions.html), generated JPEG
images and a small HLS stream over HTTPS on port 443. Chrome is pointed at it with
--host-resolver-rules, so the extension sees real amazon.com / media-amazon.com URLs.
"""
import io
import json
import re
import ssl
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).parent
FIXTURE = (HERE.parent / "fixtures" / "two-dimensions.html").read_text()
STATE = {"captcha_asins": set(), "notfound_asins": set(), "image_delay": 0.0, "hits": {}}
_img_cache = {}


def product_page(asin: str) -> str:
    html = FIXTURE.replace('"currentAsin": "B0DHGF9KV5"', f'"currentAsin": "{asin}"')
    # Give each variation its own gallery ids (TD0xxabc -> <ASIN>xxabc).
    return re.sub(r"TD0(\d\d)abc", lambda m: f"{asin}{m.group(1)}abc", html)


def jpeg(label: str) -> bytes:
    if label in _img_cache:
        return _img_cache[label]
    im = Image.new("RGB", (600, 600), (240, 243, 247))
    d = ImageDraw.Draw(im)
    h = abs(hash(label)) % 255
    d.rectangle([60, 60, 540, 540], fill=(h, 120, 255 - h))
    d.text((80, 280), label[:40], fill=(255, 255, 255))
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=80)
    _img_cache[label] = buf.getvalue()
    return _img_cache[label]


CAPTCHA = (HERE.parent / "fixtures" / "captcha.html").read_text()


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, code, body: bytes, ctype: str):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        p = self.path
        host = self.headers.get("Host", "")
        STATE["hits"][p.split("?")[0]] = STATE["hits"].get(p.split("?")[0], 0) + 1
        if p.startswith("/__control"):
            q = dict(x.split("=", 1) for x in p.split("?", 1)[1].split("&")) if "?" in p else {}
            if "captcha" in q:
                STATE["captcha_asins"] = set(filter(None, q["captcha"].split(",")))
            if "notfound" in q:
                STATE["notfound_asins"] = set(filter(None, q["notfound"].split(",")))
            if "delay" in q:
                STATE["image_delay"] = float(q["delay"])
            return self.send(200, json.dumps({"ok": True, "captcha": sorted(STATE["captcha_asins"])}).encode(), "application/json")
        if "media-amazon" in host:
            m = re.match(r"^/images/I/([^.]+)\..*$", p)
            if m:
                if STATE["image_delay"]:
                    time.sleep(STATE["image_delay"])
                return self.send(200, jpeg(m.group(1)), "image/jpeg")
            if p.endswith(".m3u8"):
                body = "#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg0.ts\n#EXTINF:4,\nseg1.ts\n#EXT-X-ENDLIST\n"
                return self.send(200, body.encode(), "application/vnd.apple.mpegurl")
            if p.endswith(".ts"):
                return self.send(200, b"\x47" + b"\x00" * 187 + p.encode(), "video/mp2t")
            return self.send(404, b"not found", "text/plain")
        m = re.search(r"/dp/([A-Z0-9]{10})", p)
        if m:
            asin = m.group(1)
            if asin in STATE["captcha_asins"]:
                return self.send(200, CAPTCHA.encode(), "text/html; charset=utf-8")
            if asin in STATE["notfound_asins"]:
                return self.send(404, b"<html>Page not found</html>", "text/html")
            return self.send(200, product_page(asin).encode(), "text/html; charset=utf-8")
        return self.send(200, b"<html><body>home</body></html>", "text/html")


class Server(ThreadingHTTPServer):
    def handle_error(self, request, client_address):
        pass  # browsers drop connections all the time; keep the test output readable


def ensure_cert():
    """Create a throwaway self-signed certificate for the fake Amazon hosts (never committed)."""
    if (HERE / "cert.pem").exists() and (HERE / "key.pem").exists():
        return
    import subprocess
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", str(HERE / "key.pem"),
         "-out", str(HERE / "cert.pem"), "-days", "30", "-subj", "/CN=amazon.com", "-addext",
         "subjectAltName=DNS:www.amazon.com,DNS:amazon.com,DNS:m.media-amazon.com,DNS:www.amazon.co.uk"],
        check=True, capture_output=True,
    )


def main(port=443):
    ensure_cert()
    srv = Server(("127.0.0.1", port), H)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(HERE / "cert.pem", HERE / "key.pem")
    srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    return srv


if __name__ == "__main__":
    main(int(sys.argv[1]) if len(sys.argv) > 1 else 443)
    print("serving", flush=True)
    threading.Event().wait()
