"""End-to-end test: loads dist/ into Chrome, points amazon.com at the local server, and checks the
acceptance criteria of context.md §13.3 against the synthetic listing.

Usage (from the repo root, after `npm run build`):
    sudo python3 tests/e2e/run_e2e.py [--chrome /path/to/chrome] [--shots out_dir]
Needs: Python Playwright, Pillow, and a Chrome build that allows --load-extension
(Chrome for Testing or Chromium; branded Chrome 137+ ignores the flag). Port 443 must be free.
"""
import argparse
import csv
import io
import json
import shutil
import sys
import tempfile
import time
import urllib.request
import ssl
import zipfile
from pathlib import Path

from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).parent))
import server  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
DIST = ROOT / "dist"
PRODUCT = "https://www.amazon.com/Spiral-Notebook/dp/B0DHGF9KV5?th=1"

results = []


def check(name, cond, detail=""):
    results.append((name, bool(cond), detail))
    print(("PASS " if cond else "FAIL ") + name + (f"  [{detail}]" if detail and not cond else ""), flush=True)


def control(q):
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    req = urllib.request.Request(f"https://127.0.0.1/__control?{q}", headers={"Host": "www.amazon.com"})
    return json.loads(urllib.request.urlopen(req, context=ctx).read())


def wait_file(dirpath: Path, name: str, timeout=30):
    end = time.time() + timeout
    while time.time() < end:
        f = dirpath / name
        if f.exists() and not any(dirpath.glob("*.crdownload")):
            time.sleep(0.3)
            return f
        time.sleep(0.25)
    return None


def poll(fn, timeout=30):
    end = time.time() + timeout
    while time.time() < end:
        try:
            if fn():
                return True
        except Exception:
            pass
        time.sleep(0.25)
    return False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--chrome", default=shutil.which("google-chrome") or shutil.which("chromium"))
    ap.add_argument("--shots", default=str(ROOT / "tests" / "e2e" / "out"))
    args = ap.parse_args()
    shots = Path(args.shots)
    shots.mkdir(parents=True, exist_ok=True)

    server.main(443)
    tmp = Path(tempfile.mkdtemp())
    udd, dl = tmp / "profile", tmp / "downloads"
    (udd / "Default").mkdir(parents=True)
    dl.mkdir()
    (udd / "Default" / "Preferences").write_text(json.dumps({"download": {"default_directory": str(dl), "prompt_for_download": False}}))

    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(
            str(udd),
            executable_path=args.chrome,
            headless=False,
            viewport={"width": 1100, "height": 800},
            args=[
                "--headless=new",
                f"--disable-extensions-except={DIST}",
                f"--load-extension={DIST}",
                "--host-resolver-rules=MAP www.amazon.com 127.0.0.1, MAP m.media-amazon.com 127.0.0.1",
                "--ignore-certificate-errors",
                "--no-first-run",
                "--no-proxy-server",
            ],
        )
        sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=15000)
        ext_id = sw.url.split("/")[2]
        print("extension id", ext_id)

        page = ctx.new_page()
        # Playwright intercepts downloads by default; hand them back to Chrome so the folder
        # and file names passed to chrome.downloads land on disk as a user would see them.
        ctx.new_cdp_session(page).send("Browser.setDownloadBehavior", {"behavior": "default"})
        console_errors = []
        page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: console_errors.append(str(e)))
        page.goto(PRODUCT)
        tab_id = sw.evaluate("async () => (await chrome.tabs.query({url: 'https://www.amazon.com/*'}))[0].id")

        def open_popup():
            pop = ctx.new_page()
            pop.set_viewport_size({"width": 460, "height": 600})
            pop.goto(f"chrome-extension://{ext_id}/popup.html?tabId={tab_id}")
            return pop

        # ---------- listing ----------
        pop = open_popup()
        pop.wait_for_selector(".card", timeout=15000)
        poll(lambda: pop.locator(".card .grid").count() == 8)
        pop.wait_for_timeout(400)
        pop.screenshot(path=str(shots / "01-popup-images.png"))
        check("Variations (8)", pop.inner_text("#var-count") == "Variations (8)", pop.inner_text("#var-count"))
        check("Images (72)", pop.inner_text("#tab-images") == "Images (72)", pop.inner_text("#tab-images"))
        check("Videos (1)", pop.inner_text("#tab-videos") == "Videos (1)", pop.inner_text("#tab-videos"))
        first = pop.locator(".card").first
        check("current card first + (Current)", "B0DHGF9KV5" in first.inner_text() and "(Current)" in first.inner_text())
        names = pop.locator(".card .name").all_inner_texts()
        check('real quotes: Black 5.7" x 8.3" (9)', names[0].strip() == 'Black 5.7" x 8.3" (9)', names[0])
        check("no backslashes in UI", not any("\\" in n for n in names))
        tip = first.locator('button[data-act="dl"]').get_attribute("title")
        check("download tooltip shows file name", tip == "Download B0DHGF9KV5_Black_5.7in-x-8.3in.zip", tip)
        thumbs = pop.locator(".card").first.locator(".grid img")
        check("9 thumbnails on current card", thumbs.count() == 9)
        href = pop.locator(".card .grid a").first.get_attribute("href")
        check("thumbnail links to original (no size modifier)", href.endswith("/images/I/B0DHGF9KV500abc.jpg"), href)

        # ---------- single variation download ----------
        first.locator('button[data-act="dl"]').click()
        f = wait_file(dl / "Amazon-Media", "B0DHGF9KV5_Black_5.7in-x-8.3in.zip")
        check("single card download saved", f is not None)
        if f:
            names_in = sorted(zipfile.ZipFile(f).namelist())
            expected = [f"B0DHGF9KV5_Black_5.7in-x-8.3in_{i:02d}.jpg" for i in range(1, 10)] + ["B0DHGF9KV5_Black_5.7in-x-8.3in_video-01.ts"]
            check("single ZIP holds 9 named images (+ video)", names_in == sorted(expected), str(names_in))
            data = zipfile.ZipFile(f).read(expected[0])
            check("images are real JPEGs", data[:3] == b"\xff\xd8\xff")
        pop.wait_for_selector("#job-dismiss", timeout=15000)
        pop.click("#job-dismiss")

        # ---------- download all (nested) with popup closed mid-job ----------
        control("delay=0.15")
        pop.click("#dl-main")
        pop.wait_for_selector("#job .bar", timeout=5000)
        pop.wait_for_timeout(700)
        pop.screenshot(path=str(shots / "02-popup-progress.png"))
        pop.close()
        time.sleep(1.5)
        pop = open_popup()
        reattached = pop.locator("#job").is_visible() and ("Downloading" in pop.inner_text("#job") or "complete" in pop.inner_text("#job") or "ZIP" in pop.inner_text("#job"))
        check("reopened popup shows job progress", reattached, pop.inner_text("#job") if pop.locator("#job").is_visible() else "hidden")
        f = wait_file(dl / "Amazon-Media", "B0DHGF9KV5_all-variations.zip", timeout=60)
        control("delay=0")
        check("master ZIP saved after popup closed", f is not None)
        if f:
            z = zipfile.ZipFile(f)
            inner = sorted(n for n in z.namelist() if n.endswith(".zip"))
            check("master holds 8 variation ZIPs", len(inner) == 8, str(inner))
            check("variation ZIP names", "B0DHGG5633_Black_8.5in-x-11in.zip" in inner and "B0DHGG7NN1_Tiffani-Blue_5.7in-x-8.3in.zip" in inner, str(inner))
            ok = all(len(zipfile.ZipFile(io.BytesIO(z.read(n))).namelist()) == 9 for n in inner)
            check("each variation ZIP has 9 images", ok)
            check("shared video in videos/", "videos/B0DHGF9KV5_video-01.ts" in z.namelist(), str(z.namelist()))
            check("manifest.csv present", "manifest.csv" in z.namelist())
        pop.wait_for_selector("#job-dismiss", timeout=15000)
        pop.screenshot(path=str(shots / "03-popup-done.png"))
        pop.click("#job-dismiss")

        # ---------- export CSV ----------
        pop.click("#export-all")
        f = wait_file(dl / "Amazon-Media", "B0DHGF9KV5_all-variations_images.csv")
        check("CSV export saved", f is not None)
        if f:
            rows = list(csv.reader(io.StringIO(f.read_text(encoding="utf-8-sig"))))
            check("CSV header", rows[0] == ["marketplace", "parent_asin", "asin", "is_current", "variation", "position", "slot", "file_name", "url", "width", "height", "type"], str(rows[0]))
            check("CSV has one row per image (72)", len(rows) == 1 + 72, str(len(rows)))
            check("CSV real quotes", rows[1][4] == 'Black 5.7" x 8.3"', rows[1][4])

        # ---------- videos tab + settings ----------
        pop.click("#tab-videos")
        pop.wait_for_timeout(200)
        pop.screenshot(path=str(shots / "04-popup-videos.png"))
        pop.click("#export-all")
        f = wait_file(dl / "Amazon-Media", "B0DHGF9KV5_videos.csv")
        check("Videos tab exports a videos CSV", f is not None and len(f.read_text(encoding="utf-8-sig").strip().splitlines()) == 2)
        pop.click('#videos button[data-act="video"]')
        f = wait_file(dl / "Amazon-Media", "B0DHGF9KV5_video-01.ts")
        check("single HLS video saved as joined .ts", f is not None and f.read_bytes()[:1] == b"\x47")
        pop.wait_for_selector("#job-dismiss", timeout=15000)
        pop.click("#job-dismiss")
        pop.click('.rail-btn[data-view="settings"]')
        pop.wait_for_timeout(200)
        pop.screenshot(path=str(shots / "05-popup-settings.png"), full_page=True)
        pop.fill('input[name="zipTemplate"]', "{variation}-{asin}.zip")
        pop.wait_for_timeout(200)
        pop.click('.rail-btn[data-view="home"]')
        pop.click("#tab-images")
        tip = pop.locator(".card").first.locator('button[data-act="dl"]').get_attribute("title")
        check("custom ZIP template applies", tip == "Download Black_5.7in-x-8.3in-B0DHGF9KV5.zip", tip)
        pop.click('.rail-btn[data-view="settings"]')
        pop.click("#reset-settings")
        pop.close()

        # ---------- CAPTCHA + 404 ----------
        sw.evaluate("async () => { const all = await chrome.storage.session.get(null); await chrome.storage.session.remove(Object.keys(all).filter(k => k.startsWith('media:'))); }")
        control("captcha=B0DHGG7NN3&notfound=B0DHGG5633")
        page.reload()
        pop = open_popup()
        pop.wait_for_selector("#captcha:not([hidden])", timeout=30000)
        pop.wait_for_timeout(500)
        pop.screenshot(path=str(shots / "06-popup-captcha.png"))
        check("CAPTCHA banner shown", pop.locator("#captcha").is_visible())
        txt = pop.inner_text("#cards")
        check("404 variation marked unavailable", "unavailable (404)" in txt)
        control("captcha=&notfound=")
        pop.click("#captcha-retry")
        ok = poll(lambda: pop.locator(".card .grid").count() == 8)
        check("Retry after CAPTCHA loads everything", ok, pop.inner_text("#var-count"))
        pop.close()

        # ---------- dynamic: follow the tab to other ASINs without reloading or reopening ----------
        pop = open_popup()
        poll(lambda: pop.locator(".card .grid").count() == 8)
        page.goto("https://www.amazon.com/Spiral-Notebook/dp/B0DHGG5633?th=1")
        ok = poll(lambda: "B0DHGG5633" in pop.locator(".card").first.inner_text() and "(Current)" in pop.locator(".card").first.inner_text(), 20)
        check("popup follows the tab to a sibling ASIN", ok, pop.locator(".card").first.inner_text()[:80] if pop.locator(".card").count() else "no cards")
        page.goto("https://www.amazon.com/Another-Product/dp/B0NEWPROD1")
        ok = poll(lambda: "B0NEWPROD1" in pop.locator(".card").first.inner_text() and pop.locator(".card").first.locator(".grid img").count() == 9, 20)
        check("popup follows the tab to a different product", ok, pop.locator(".card").first.inner_text()[:80] if pop.locator(".card").count() else "no cards")
        pop.screenshot(path=str(shots / "07-popup-followed-new-asin.png"))
        pop.close()
        # Opening the popup again on the same page must not start a second copy of the page script.
        before = sum(v for k, v in server.STATE["hits"].items() if k.startswith("/dp/"))
        for _ in range(3):
            pp = open_popup()
            pp.wait_for_selector(".card .grid", timeout=15000)
            pp.close()
        time.sleep(1)
        after = sum(v for k, v in server.STATE["hits"].items() if k.startswith("/dp/"))
        check("reopening the popup reuses the page script (no refetch)", after == before, f"{after - before} extra page loads")

        # ---------- extension updated/reloaded while the Amazon tab stays open ----------
        # This leaves a dead copy of the old page script in the tab: the popup must replace it, not
        # ask for a page reload.
        pop = open_popup()
        pop.wait_for_selector(".card .grid", timeout=15000)
        pop.close()
        ext_page = ctx.new_page()
        ext_page.goto("chrome://extensions")
        # Like a user with Developer mode on clicking the reload icon on chrome://extensions.
        ext_page.evaluate("() => new Promise(r => chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode: true}, r))")
        ext_page.evaluate("id => new Promise(r => chrome.developerPrivate.reload(id, {failQuietly: true}, r))", ext_id)
        ext_page.close()
        time.sleep(2)
        pop = None
        for _ in range(20):  # the extension takes a moment to come back after a reload
            try:
                pop = open_popup()
                break
            except Exception as e:
                last_err = str(e).splitlines()[0]
                for pg in ctx.pages:
                    if "popup.html" in pg.url or pg.url == "about:blank":
                        pg.close()
                time.sleep(0.5)
        if pop is None:
            print("could not reopen popup after reload:", last_err, [w.url for w in ctx.service_workers])
        ok = poll(lambda: pop.locator(".card .grid").count() >= 1 and "B0NEWPROD1" in pop.locator(".card").first.inner_text(), 20)
        check("works after the extension is reloaded, without reloading the page", ok, pop.inner_text("#view-home")[:120])
        pop.screenshot(path=str(shots / "08-popup-after-extension-reload.png"))
        pop.close()

        # ---------- no console errors on the Amazon page ----------
        own = [e for e in console_errors if "chrome-extension" in e or "content.js" in e]
        check("no extension console errors on Amazon page", not own, "; ".join(own[:3]))

        ctx.close()

    failed = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(failed)}/{len(results)} checks passed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
