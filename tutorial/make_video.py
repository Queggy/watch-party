"""Turns tutorial.html into install-watch-party.mp4 (macOS, needs Chrome and Apple's command line tools).

    python3 make_video.py              make the video
    python3 make_video.py still 5 20   save single moments as PNGs, to check them
"""
import base64, fcntl, json, os, queue, shutil, subprocess, sys, tempfile, threading
from pathlib import Path

HERE = Path(__file__).resolve().parent
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
FPS, WORKERS = 30, 4


class Page:
    def __init__(self):
        self.dir = tempfile.mkdtemp(prefix="wp-tutorial-")
        near, self.w = os.pipe(); self.r, far = os.pipe()
        r_in, w_out = (fcntl.fcntl(f, fcntl.F_DUPFD_CLOEXEC, 50) for f in (near, far))
        os.close(near); os.close(far)
        # The shell moves the pipes to 3 and 4. Python's preexec_fn can freeze when threads are running.
        self.proc = subprocess.Popen(["/bin/sh", "-c", f'exec "$0" "$@" 3<&{r_in} 4>&{w_out}', CHROME, "--headless=new", "--remote-debugging-pipe", f"--user-data-dir={self.dir}",
            "--no-first-run", "--hide-scrollbars", "about:blank"], pass_fds=(r_in, w_out),
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        os.close(r_in); os.close(w_out)
        self.n, self.q, self.s, self.last = 0, queue.Queue(), None, None
        threading.Thread(target=self.read, daemon=True).start()
        t = self.call("Target.createTarget", {"url": "about:blank"})["targetId"]
        self.s = self.call("Target.attachToTarget", {"targetId": t, "flatten": True})["sessionId"]
        self.call("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 720, "deviceScaleFactor": 1, "mobile": False})
        self.call("Page.navigate", {"url": (HERE / "tutorial.html").as_uri() + "#capture"})
        self.js("new Promise(r=>{const f=()=>typeof centers!=='undefined'&&centers?r(1):setTimeout(f,50);f()})")

    def read(self):
        buf = b""
        while data := os.read(self.r, 1 << 20):
            *msgs, buf = (buf + data).split(b"\0")
            for m in map(json.loads, msgs):
                if "id" in m: self.q.put(m)

    def call(self, method, params=None):
        self.n += 1
        msg = {"id": self.n, "method": method, "params": params or {}}
        if self.s: msg["sessionId"] = self.s
        os.write(self.w, json.dumps(msg).encode() + b"\0")
        while True:
            m = self.q.get(timeout=20)
            if m["id"] == self.n:
                if "error" in m: raise RuntimeError(m["error"])
                return m["result"]

    def js(self, code):
        r = self.call("Runtime.evaluate", {"expression": code, "awaitPromise": True, "returnByValue": True})
        if "exceptionDetails" in r: raise RuntimeError(r["exceptionDetails"])
        return r["result"].get("value")

    def shot(self, t, path, kind="png"):
        changed = self.js(f"render({t}); (() => {{ const now = document.body.innerHTML, same = now === window.last; window.last = now; return !same }})()")
        if not changed and self.last: return os.link(self.last, path)
        self.last = path
        opts = {"format": kind, "optimizeForSpeed": True} | ({"quality": 96} if kind == "jpeg" else {})
        Path(path).write_bytes(base64.b64decode(self.call("Page.captureScreenshot", opts)["data"]))

    def quit(self):
        self.proc.terminate(); self.proc.wait(10); shutil.rmtree(self.dir, ignore_errors=True)


def work(frames, out, errors):
    page = None
    try:
        page = Page()
        for i in frames: page.shot(i / FPS, out / f"{i:05d}.jpg", "jpeg")
    except Exception as e: errors.append(e)
    finally:
        if page: page.quit()


def main():
    if sys.argv[1:2] == ["still"]:
        out = Path(os.environ.get("STILLS", tempfile.gettempdir())); page = Page()
        try:
            for t in sys.argv[2:]: page.shot(float(t), out / f"still_{t}.png")
        finally: page.quit()
        return
    page = Page(); total = int(page.js("DURATION") * FPS); page.quit()
    tmp = Path(tempfile.mkdtemp(prefix="wp-frames-"))
    try:
        frameworks = [x for f in ("Foundation", "AVFoundation", "CoreMedia", "CoreVideo", "CoreGraphics", "ImageIO") for x in ("-framework", f)]
        subprocess.run(["clang", "-O2", "-fobjc-arc", str(HERE / "encode.m"), *frameworks, "-o", str(tmp / "encode")], check=True)
        errors = []
        threads = [threading.Thread(target=work, args=(range(k * total // WORKERS, (k + 1) * total // WORKERS), tmp, errors)) for k in range(WORKERS)]
        for t in threads: t.start()
        for t in threads: t.join()
        if errors: raise errors[0]
        subprocess.run([str(tmp / "encode"), str(tmp), str(total), str(FPS), str(HERE / "install-watch-party.mp4")], check=True)
    finally: shutil.rmtree(tmp)


main()
