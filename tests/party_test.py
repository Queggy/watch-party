"""Runs a real party between separate Chrome copies with throwaway profiles.

    python3 tests/party_test.py          both parts at once
    python3 tests/party_test.py sync     only play, pause, skip and waiting
    python3 tests/party_test.py link     only the video link
    python3 tests/party_test.py social   only chat, reloads, late joiners and leaving

Needs Google Chrome and an internet connection. Installs nothing.
"""
import fcntl, http.server, json, os, queue, re, shutil, struct, subprocess, sys, tempfile, threading, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

EXT = str(Path(__file__).resolve().parent.parent / "extension")
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
RATE = 192000  # bytes per second of test audio
gates = {}  # viewer name -> Event; cleared means "their connection is stuck"


class Site(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a): pass

    def do_GET(self):
        path, _, q = self.path.partition("?")
        if path.startswith("/media"):
            return self.media(int(path.split("-")[1]), q)
        port = self.server.server_address[1]
        q = "&".join(q.split("&")[:2])
        if path not in ("/page", "/player"):
            return self.send_error(404)
        if path == "/page":
            body = f'<h1>Movie</h1><iframe allow="autoplay" style="width:700px;height:420px" src="http://localhost:{port}/player?{q}"></iframe>'
        else:
            secs, who = q.split("&")
            body = f'<video controls style="width:640px;height:360px" src="/media-{secs}?{who}"></video>'
        body = ("<!doctype html>" + body).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def media(self, secs, who):
        data = secs * RATE
        head = b"RIFF" + struct.pack("<I", 36 + data) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 2, 48000, RATE, 4, 16) + b"data" + struct.pack("<I", data)
        total = data + 44
        m = re.match(r"bytes=(\d+)-(\d*)", self.headers.get("Range", ""))
        start = int(m[1]) if m else 0
        end = int(m[2]) if m and m[2] else total - 1
        self.send_response(206 if m else 200)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(end - start + 1))
        if m:
            self.send_header("Content-Range", f"bytes {start}-{end}/{total}")
        self.end_headers()
        pos = start
        try:
            while pos <= end:
                gates[who].wait()
                n = min(65536, end - pos + 1)
                chunk = (head[pos:pos + n] if pos < 44 else b"")
                self.wfile.write(chunk + bytes(n - len(chunk)))
                pos += n
        except OSError:
            self.close_connection = True


class Viewer:
    """One Chrome, driven over a private pipe."""

    def __init__(self, name, port, autoplay=True):
        self.name, self.port = name, port
        gates[name] = threading.Event()
        gates[name].set()
        self.dir = tempfile.mkdtemp(prefix="watchparty-")
        near, self.w = os.pipe()
        self.r, far = os.pipe()
        r_in, w_out = (fcntl.fcntl(f, fcntl.F_DUPFD_CLOEXEC, 50) for f in (near, far))
        os.close(near); os.close(far)
        args = [CHROME, "--headless=new", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
                f"--user-data-dir={self.dir}", "--no-first-run", "--no-default-browser-check", "--mute-audio",
                "--disable-background-timer-throttling", "--disable-renderer-backgrounding"]
        if autoplay:
            args.append("--autoplay-policy=no-user-gesture-required")
        # The shell moves the pipes to 3 and 4. Python's preexec_fn can freeze when threads are running.
        self.proc = subprocess.Popen(["/bin/sh", "-c", f'exec "$0" "$@" 3<&{r_in} 4>&{w_out}', *args, "about:blank"], pass_fds=(r_in, w_out),
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        os.close(r_in); os.close(w_out)
        self.n, self.replies, self.contexts, self.errors = 0, {}, {}, []
        threading.Thread(target=self.read, daemon=True).start()
        self.ext = self.call("Extensions.loadUnpacked", {"path": EXT})["id"]
        self.panel = self.open(f"chrome-extension://{self.ext}/panel.html")
        # Opened last so it is in front: Chrome delays loading video in background tabs.
        self.page = self.open(f"http://127.0.0.1:{port}/page?600&{name}")
        time.sleep(1)

    def read(self):
        buf = b""
        while True:
            try: data = os.read(self.r, 1 << 16)
            except OSError: return
            if not data: return
            buf += data
            *msgs, buf = buf.split(b"\0")
            for raw in msgs:
                m = json.loads(raw)
                if "id" in m: self.replies.setdefault(m["id"], queue.Queue()).put(m)
                elif m["method"] == "Runtime.exceptionThrown":
                    self.errors.append(m["params"]["exceptionDetails"].get("exception", {}).get("description"))

    def call(self, method, params=None, session=None):
        self.n += 1
        i = self.n
        q = self.replies.setdefault(i, queue.Queue())
        msg = {"id": i, "method": method, "params": params or {}}
        if session: msg["sessionId"] = session
        os.write(self.w, json.dumps(msg).encode() + b"\0")
        m = q.get(timeout=20)
        if "error" in m: raise RuntimeError(f"{method}: {m['error']}")
        return m["result"]

    def attach(self, target):
        s = self.call("Target.attachToTarget", {"targetId": target, "flatten": True})["sessionId"]
        self.call("Runtime.enable", session=s)
        return s

    def open(self, url):
        return self.attach(self.call("Target.createTarget", {"url": url})["targetId"])

    def js(self, session, code, gesture=False):
        r = self.call("Runtime.evaluate", {"expression": code, "awaitPromise": True, "returnByValue": True, "userGesture": gesture}, session)
        if "exceptionDetails" in r: raise RuntimeError(r["exceptionDetails"]["exception"].get("description"))
        return r["result"].get("value")

    def find_frame(self):
        end = time.time() + 15
        while time.time() < end:
            for t in self.call("Target.getTargets", {"filter": [{}]})["targetInfos"]:
                if t["type"] == "iframe" and "/player" in t["url"]:
                    self.frame = self.attach(t["targetId"])
                    return
            time.sleep(0.2)
        raise RuntimeError("player frame not found")

    def watch_errors(self):
        for t in self.call("Target.getTargets", {"filter": [{}]})["targetInfos"]:
            if t["url"].endswith("party.html") and t["type"] != "tab": self.party = self.attach(t["targetId"])

    def video(self, code, gesture=False):
        return self.js(self.frame, f"(()=>{{const v=document.querySelector('video');{code}}})()", gesture)

    def state(self):
        s = self.video("return {time:v.currentTime,paused:v.paused,rate:v.playbackRate,wall:Date.now()}")
        return s

    def command(self, cmd):
        # The panel is an ordinary tab here, so name the video's tab directly.
        self.js(self.panel, f"""(async()=>{{
          const [tab] = await chrome.tabs.query({{url:'http://127.0.0.1/*'}});
          port.postMessage({{...{json.dumps(cmd)}, tabId: tab.id}});
          const r = await chrome.runtime.sendMessage({{bg:'watch', tabId: tab.id}});
          if (!r.ok) throw new Error(r.error);
        }})()""")

    def view(self): return self.js(self.panel, "shown") or {}

    def quit(self):
        self.proc.terminate()
        try: self.proc.wait(10)
        except subprocess.TimeoutExpired: self.proc.kill(); self.proc.wait()
        shutil.rmtree(self.dir, ignore_errors=True)


def wait(what, check, secs=15):
    end = time.time() + secs
    while time.time() < end:
        if check(): return
        time.sleep(0.2)
    raise AssertionError("timed out: " + what)


def gap(a, b):
    x, y = a.state(), b.state()
    lead = 0 if x["paused"] else (y["wall"] - x["wall"]) / 1000
    return abs(x["time"] + lead - y["time"])


def link_test(port):
    """The video link, using the panel's real buttons."""
    with ThreadPoolExecutor() as pool: ann, bob = pool.map(lambda n: Viewer(n, port), ["ann", "bob"])
    url = lambda who: f"http://127.0.0.1:{port}/page?{who}"
    linked = lambda v: v.js(v.panel, "$('page').hidden ? null : $('page').href")
    try:
        ann.find_frame()
        yield "bad addresses are refused", lambda: check_addresses(ann)

        def shown():
            ann.js(ann.panel, "$('name').value='Ann'; $('create').click()", True)
            wait("host sees the link", lambda: linked(ann) == url("600&ann"))
            # Bob joins from an empty tab, as someone without the video open would.
            bob.call("Page.enable", session=bob.page)
            bob.call("Page.navigate", {"url": "about:blank"}, bob.page)
            time.sleep(0.5)
            code = ann.view()["code"]
            bob.js(bob.panel, f"$('name').value='Bob'; $('code').value='{code}'; $('joinForm').requestSubmit()", True)
            wait("friend sees the link", lambda: linked(bob) == url("600&ann"), 30)
            assert "link above" in bob.js(bob.panel, "$('status').textContent"), "no hint to click it"
            return bob.js(bob.panel, "$('pageTitle').textContent + ', ' + $('pageSite').textContent")
        yield "host's video page appears for everyone", shown

        def click():
            tabs = "(async()=>(await chrome.tabs.query({})).length)()"
            before = bob.js(bob.panel, tabs)
            bob.js(bob.panel, "$('page').click()", True)
            bob.find_frame()
            wait("friend's video found", lambda: bob.view()["video"], 20)
            assert bob.js(bob.panel, tabs) == before, "opened an extra tab"
            ann.video("v.currentTime=120; v.play()")
            wait("in sync", lambda: not bob.state()["paused"] and gap(ann, bob) < 0.3, 30)
        yield "clicking it opens the video in the same tab and syncs", click

        def moves():
            ann.js(ann.page, "history.pushState({}, '', '/page?600&ann&episode=2'); document.title = 'Episode 2'")
            wait("friend gets the new link", lambda: linked(bob) == url("600&ann&episode=2")
                 and bob.js(bob.panel, "$('pageTitle').textContent") == "Episode 2")
            assert not bob.state()["paused"], "changing the link disturbed playback"
        yield "the link follows the host to another video", moves

        def private():
            ann.js(ann.page, "document.querySelector('iframe').remove(); history.pushState({}, '', '/page?secret')")
            wait("link gone", lambda: linked(ann) is None and linked(bob) is None)
            time.sleep(2.5)
            assert linked(bob) is None, "shared a page with no video"
        yield "pages without a video are not shared", private
    finally:
        ann.quit(); bob.quit()


def check_addresses(v):
    v.watch_errors()
    for bad in ("javascript:alert(1)", "file:///etc/passwd", "chrome://settings", "nonsense", "https://a.b/" + "x" * 2000):
        assert v.js(v.party, f"WP.cleanPage({{url: {json.dumps(bad)}, title: 'x'}})") is None, bad
    got = v.js(v.party, "WP.cleanPage({url: 'https://sam:pw@site.com/watch?v=1', title: ''})")
    assert got == {"url": "https://site.com/watch?v=1", "title": "site.com"}, got


def main(part):
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    viewers, results = [], []

    def step(name, fn):
        try: note = fn(); results.append(True); print(f"PASS  {name}" + (f"  ({note})" if note else ""), flush=True)
        except Exception as e: results.append(False); print(f"FAIL  {name}: {e}", flush=True)

    if part == "link":
        for name, fn in link_test(port): step(name, fn)
        print(f"{part}: {sum(results)}/{len(results)} passed")
        return all(results) and bool(results)

    def add(name, **kw):
        v = Viewer(name, port, **kw); viewers.append(v); v.find_frame(); return v

    try:
        with ThreadPoolExecutor() as pool: ann, bob = pool.map(add, ["ann", "bob"])
        ann.video("v.currentTime=60")

        def start():
            ann.command({"cmd": "create", "name": "Ann"})
            wait("room code", lambda: ann.view().get("phase") == "on" and ann.view()["video"])
        step("host starts a party", start)
        code = ann.view()["code"]

        def join():
            bob.command({"cmd": "join", "name": "Bob", "code": code})
            wait("both listed", lambda: ann.view()["members"] == ["Ann", "Bob"] == bob.view()["members"], 30)
            wait("friend moved to host's spot", lambda: gap(ann, bob) < 0.3)
        step("friend joins by code and lands on the same spot", join)
        if not results[-1]:
            print("ann:", ann.view(), "\nbob:", bob.view())
            return False
        ann.watch_errors(); bob.watch_errors()

        def play():
            ann.video("v.play()")
            wait("friend playing", lambda: not bob.state()["paused"])
            time.sleep(6)
            assert not ann.state()["paused"], "host stopped"
            g = gap(ann, bob); assert g < 0.3, f"{g:.2f}s apart"
            return f"{g*1000:.0f} ms apart"
        step("host plays, both stay together", play)
        SOCIAL = part == "social"

        def pause():
            bob.video("v.pause()")
            wait("host paused", lambda: ann.state()["paused"])
            time.sleep(1.5)
            assert ann.state()["paused"] and bob.state()["paused"], "did not stay paused"
            g = gap(ann, bob); assert g < 0.35, f"{g:.2f}s apart"
        if not SOCIAL: step("friend pauses, both pause", pause)

        def skip():
            bob.video("v.currentTime=300")
            wait("host skipped", lambda: abs(ann.state()["time"] - 300) < 0.5)
            bob.video("v.play()")
            wait("host playing", lambda: not ann.state()["paused"])
            time.sleep(2)
            ann.video("v.currentTime=200")
            wait("friend skipped", lambda: 199 < bob.state()["time"] < 206)
            time.sleep(4)
            g = gap(ann, bob); assert g < 0.3, f"{g:.2f}s apart"
            assert not bob.state()["paused"], "friend stopped"
        if not SOCIAL: step("either person can skip", skip)

        def stall():
            gates["bob"].clear()
            ann.video("v.currentTime=450")
            wait("host waits", lambda: ann.state()["paused"] and ann.view()["waiting"] == ["Bob"])
            held = ann.state()["time"]; time.sleep(2)
            assert abs(ann.state()["time"] - held) < 0.1, "host kept moving"
            gates["bob"].set()
            wait("both resume", lambda: not ann.state()["paused"] and not bob.state()["paused"], 20)
            time.sleep(5)
            g = gap(ann, bob); assert g < 0.3, f"{g:.2f}s apart"
            return f"{g*1000:.0f} ms apart afterwards"
        if not SOCIAL: step("everyone waits for a stuck friend, then resumes", stall)

        def chat():
            bob.js(bob.panel, "port.postMessage({cmd:'chat',text:'<img src=x onerror=alert(1)> hi'})")
            wait("chat arrives", lambda: any(e.get("from") == "Bob" and "hi" in e["text"] for e in ann.view()["log"]))
            assert ann.js(ann.panel, "document.querySelectorAll('#log img').length") == 0, "chat was treated as HTML"
        if SOCIAL: step("chat arrives as plain text", chat)

        def reload():
            ann.js(ann.page, "location.reload()")
            time.sleep(3); ann.find_frame()
            wait("host catches up", lambda: ann.state()["time"] > 60 and gap(ann, bob) < 0.5, 20)
        if SOCIAL: step("host reloads the page and catches up", reload)

        def late():
            cat = add("cat", autoplay=False)
            cat.command({"cmd": "join", "name": "Bob", "code": code})
            wait("joined with a distinct name", lambda: "Bob 2" in ann.view()["members"], 30)
            wait("told to click", lambda: cat.view()["blocked"])
            assert not ann.state()["paused"], "blocked friend stopped the party"
            for kind in ("mousePressed", "mouseReleased"):
                cat.call("Input.dispatchMouseEvent", {"type": kind, "x": 660, "y": 380, "button": "left", "clickCount": 1}, cat.frame)
            wait("plays after click", lambda: not cat.state()["paused"])
            # Gaps under 2s are closed by playing up to 8% faster, so allow time for that.
            began, first = time.time(), gap(ann, cat)
            wait("gap closes", lambda: gap(ann, cat) < 0.15, 30)
            took = time.time() - began
            time.sleep(2)
            g = gap(ann, cat); assert g < 0.3, f"drifted to {g:.2f}s apart"
            return f"{first:.2f}s apart at first, together after {took:.0f}s"
        if SOCIAL: step("late friend with autoplay blocked joins after one click", late)

        def end():
            ann.js(ann.panel, "port.postMessage({cmd:'leave'})")
            wait("friends told", lambda: bob.view()["phase"] == "idle" and "host ended" in bob.view()["notice"])
            before = ann.state()["paused"]
            bob.video("v.pause()"); time.sleep(1)
            assert bob.state()["paused"] and ann.state()["paused"] == before, "still linked"
        if SOCIAL: step("ending the party frees everyone's video", end)

        def wrong():
            bob.command({"cmd": "join", "name": "Bob", "code": "ZZZZZZZZ"})
            wait("told no party", lambda: bob.view()["phase"] == "idle" and "No " in bob.view()["notice"], 30)
        if SOCIAL: step("a wrong code gives a clear message", wrong)
        def clean():
            errors = [e for v in viewers for e in v.errors]
            assert not errors, errors
        step("no script errors", clean)
    finally:
        for v in viewers: v.quit()
        server.shutdown()
    print(f"{part}: {sum(results)}/{len(results)} passed")
    return all(results) and bool(results)


if __name__ == "__main__":
    if len(sys.argv) > 1:
        sys.exit(0 if main(sys.argv[1]) else 1)
    parts = [subprocess.Popen([sys.executable, __file__, p], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
             for p in ("sync", "social", "link")]
    for p in parts: print(p.communicate()[0])
    sys.exit(max(p.returncode for p in parts))
