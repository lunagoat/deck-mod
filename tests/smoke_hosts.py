"""The Codex and agy hosts: where the project is, nested deck servers, approvals answered in deck-view, the
dismiss/stop buttons and the Stop hook. Drives daemon/deck-mcp over stdio against tests/fake_acp_agent.py.

    python3 tests/smoke_hosts.py
"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
import _env  # noqa: E402

cfg = _env.BASE / "config" / "deck"
cfg.mkdir(parents=True)
work = _env.BASE / "work"
work.mkdir()
other = _env.BASE / "elsewhere"
other.mkdir()
FAKE = f'["{sys.executable}", "{ROOT / "tests" / "fake_acp_agent.py"}"'
(cfg / "config.toml").write_text(f'only = ["fake"]\nviewer = "off"\nnotify = false\n[agents.fake]\nacp = {FAKE}]\nfenced = false\n')
os.environ["FAKE_ACP_LOG"] = str(_env.BASE / "agent.log")
os.environ.pop("DECK_NESTED", None)
os.environ.pop("DECK_RUN", None)
LIVE = _env.BASE / "state" / "deck" / "live"
CTL = ROOT / "daemon" / "bin" / "deck-ctl"
HOOK = ROOT / "daemon" / "bin" / "deck-stop-hook"

results = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    print(("PASS " if ok else "FAIL ") + name + (f"   [{detail}]" if detail and not ok else ""))


class Client:
    """Plays the host: answers roots/list and elicitation the way agy does (cancel, unseen)."""

    def __init__(self, host, roots=None, env=None, cwd=None):
        self.p = subprocess.Popen([sys.executable, str(ROOT / "daemon" / "deck-mcp"), "--host", host], text=True,
                                  cwd=cwd or work, stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env or os.environ)
        self.n = 0
        self.roots = roots
        self.elicited = []
        caps = {"elicitation": {"form": {}}}
        if roots is not None:
            caps["roots"] = {"listChanged": True}
        self.rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": caps})
        self.p.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}) + "\n")
        self.p.stdin.flush()

    def rpc(self, method, params=None):
        self.n += 1
        self.p.stdin.write(json.dumps({"jsonrpc": "2.0", "id": self.n, "method": method, "params": params or {}}) + "\n")
        self.p.stdin.flush()
        while True:
            line = self.p.stdout.readline()
            if not line:
                raise RuntimeError("server exited")
            m = json.loads(line)
            if m.get("method") == "roots/list":
                self.reply(m["id"], {"roots": [{"uri": f"file://{r}"} for r in self.roots or []]})
            elif m.get("method") == "elicitation/create":
                self.elicited.append(m["params"]["message"])
                self.reply(m["id"], {"action": "cancel"})
            elif m.get("id") == self.n:
                return m

    def reply(self, mid, result):
        self.p.stdin.write(json.dumps({"jsonrpc": "2.0", "id": mid, "result": result}) + "\n")
        self.p.stdin.flush()

    def tool(self, name, meta=None, **args):
        r = self.rpc("tools/call", {"name": name, "arguments": args, "_meta": meta or {}})["result"]
        return r["content"][0]["text"], r["isError"]

    def snap(self):
        try:
            return json.loads((LIVE / f"{self.p.pid}.json").read_text())
        except (OSError, ValueError):
            return {}

    def close(self):
        self.p.stdin.close()
        self.p.wait(10)


def until(fn, timeout=15, client=None):
    end = time.time() + timeout
    while time.time() < end:
        if client:
            client.rpc("ping")  # lets the client answer what the server asked meanwhile (roots/list)
        try:
            v = fn()
        except (StopIteration, KeyError, IndexError):
            v = None
        if v:
            return v
        time.sleep(0.2)
    return None


# -- nested: inside a delegate, deck serves no tools ---------------------------------------------
c = Client("agy", env={**os.environ, "DECK_NESTED": "1"})
check("nested deck-mcp offers no tools", c.rpc("tools/list")["result"]["tools"] == [])
c.close()
check("nested deck-mcp writes no snapshot", not list(LIVE.glob("*.json")) if LIVE.exists() else True)

# -- agy host: project from MCP roots, approvals in deck-view ------------------------------------
c = Client("agy", roots=[str(work)], cwd=str(ROOT))  # started in the plugin folder, like agy does
until(lambda: c.snap().get("cwd") == str(work), client=c)
check("agy: snapshot says the host is agy", c.snap().get("host") == "agy", str(c.snap())[:200])
check("agy: project folder comes from roots", c.snap().get("cwd") == str(work), c.snap().get("cwd"))
meta = {"antigravity.google/conversation_id": "conv-1"}
text, err = c.tool("delegate", meta=meta, agent="fake", prompt="REQUEST-PERMISSION please")
rid = int(text.split("id=")[1].split(")")[0])
ask = until(lambda: (c.snap().get("asks") or [None])[0])
check("agy: the question goes to deck-view, not to a dialog agy would drop", ask and not c.elicited, str(c.elicited))
check("agy: the run says it is waiting", any(r["waiting"] for r in c.snap().get("runs", [])))
run = next(r for r in c.snap()["runs"] if r["id"] == rid)
check("agy: run remembers the conversation that started it", run.get("owner") == "conv-1")
check("agy: run works in the project folder", run.get("cwd") == str(work), run.get("cwd"))

sock = c.snap()["sock"]
r = subprocess.run([sys.executable, str(CTL), sock, "answer", str(ask["id"]), "allow"], capture_output=True, text=True)
check("deck-ctl answers the question", r.returncode == 0, r.stdout + r.stderr)
text, _ = c.tool("wait", id=rid)
check("agy: the allowed answer reaches the agent", "ALLOWED" in text, text)
check("agy: the question is gone once answered", until(lambda: not c.snap().get("asks")))

r = subprocess.run([sys.executable, str(CTL), sock, "dismiss", str(rid)], capture_output=True, text=True)
until(lambda: next(r for r in c.snap()["runs"] if r["id"] == rid).get("dismissed"))
check("dismiss hides a finished run", next(r for r in c.snap()["runs"] if r["id"] == rid).get("dismissed"))
r = subprocess.run([sys.executable, str(CTL), sock, "answer", "999", "allow"], capture_output=True, text=True)
check("answering a question that isn't open is an error", r.returncode == 1)

# a delegate (or anything it starts) may not press deck-view's buttons, e.g. to approve itself
text, _ = c.tool("delegate", meta=meta, agent="fake", prompt="TRY-CONTROL", wait=True)
check("a delegate can't press deck-view's buttons", "delegates can't press" in text, text)

# Stop hook: a delegate that finished unread wakes agy once; then it stays quiet
text, _ = c.tool("delegate", meta=meta, agent="fake", prompt="just say hi")
rid2 = int(text.split("id=")[1].split(")")[0])
until(lambda: next(r for r in c.snap()["runs"] if r["id"] == rid2)["status"] == "done")
time.sleep(1.2)
payload = {"conversationId": "conv-1", "terminationReason": "NO_TOOL_CALL", "cwd": str(work)}
h = subprocess.run([sys.executable, str(HOOK), "--host", "agy", "--wait", "5"], input=json.dumps(payload), capture_output=True, text=True)
out = json.loads(h.stdout or "{}")
check("agy Stop hook continues with the finished delegate", out.get("decision") == "continue" and "fake" in out.get("reason", ""), h.stdout + h.stderr)
h = subprocess.run([sys.executable, str(HOOK), "--host", "agy", "--wait", "1"], input=json.dumps(payload), capture_output=True, text=True)
check("agy Stop hook wakes once per delegate", json.loads(h.stdout or "{}") == {}, h.stdout)
h = subprocess.run([sys.executable, str(HOOK), "--host", "agy", "--wait", "1"], input=json.dumps({**payload, "conversationId": "someone-else"}),
                   capture_output=True, text=True)
check("agy Stop hook ignores other conversations", json.loads(h.stdout or "{}") == {}, h.stdout)

# the race that woke agy twice: a delegate read through wait=true, then the turn ends at once
text, _ = c.tool("delegate", meta=meta, agent="fake", prompt="quick one", wait=True)
h = subprocess.run([sys.executable, str(HOOK), "--host", "agy", "--wait", "5"], input=json.dumps(payload), capture_output=True, text=True)
check("Stop hook doesn't wake for a result the agent already read", json.loads(h.stdout or "{}") == {}, h.stdout)

# Stop hook keeps the turn open while a delegate runs, then hands it over
text, _ = c.tool("delegate", meta=meta, agent="fake", prompt="REQUEST-PERMISSION again")
rid3 = int(text.split("id=")[1].split(")")[0])
hook = subprocess.Popen([sys.executable, str(HOOK), "--host", "agy", "--wait", "30"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
hook.stdin.write(json.dumps(payload))
hook.stdin.close()
ask = until(lambda: (c.snap().get("asks") or [None])[0])
time.sleep(1)
check("Stop hook is still holding while the delegate waits on you", hook.poll() is None)
subprocess.run([sys.executable, str(CTL), sock, "answer", str(ask["id"]), "deny"], capture_output=True)
out = json.loads(hook.stdout.read() or "{}")
hook.wait(30)
check("Stop hook returns once the delegate finished", out.get("decision") == "continue", str(out))
text, _ = c.tool("poll")
check("denied answer reaches the agent", "DENIED" in text, text)
r = subprocess.run([sys.executable, str(CTL), sock, "dismiss", "finished"], capture_output=True, text=True)
check("clear finished dismisses the rest", json.loads(r.stdout).get("dismissed", 0) >= 2, r.stdout)
c.close()

# -- codex host: project from the thread's rollout file -----------------------------------------
codex_home = _env.BASE / "codex"
day = codex_home / "sessions" / "2026" / "11" / "30"
day.mkdir(parents=True)
(day / "rollout-2026-11-30T00-00-00-thread-abc.jsonl").write_text(
    json.dumps({"type": "session_meta", "payload": {"id": "thread-abc", "cwd": str(other)}}) + "\n")
c = Client("codex", env={**os.environ, "CODEX_HOME": str(codex_home)}, cwd=str(ROOT))
meta = {"threadId": "thread-abc", "x-codex-turn-metadata": {"thread_id": "thread-abc"}}
text, _ = c.tool("delegate", meta=meta, agent="fake", prompt="hi from codex", wait=True)
check("codex: delegate answers", "[fake done]" in text, text)
run = until(lambda: c.snap()["runs"][0]) or {}
check("codex: run works in the thread's folder", run.get("cwd") == str(other), run.get("cwd"))
check("codex: run remembers the thread", run.get("owner") == "thread-abc")
text, _ = c.tool("delegate", meta=meta, agent="fake", prompt="REQUEST-PERMISSION codex")
rid = int(text.split("id=")[1].split(")")[0])
ask = until(lambda: (c.snap().get("asks") or [None])[0], client=c)
check("codex: a dialog the host drops at once falls back to deck-view", c.elicited and ask, str(c.elicited))
if ask:
    subprocess.run([sys.executable, str(CTL), c.snap()["sock"], "answer", str(ask["id"]), "allow"], capture_output=True)
text, _ = c.tool("wait", id=rid)
check("codex: answered in deck-view after the dropped dialog", "ALLOWED" in text, text)
h = subprocess.run([sys.executable, str(HOOK), "--host", "codex", "--wait", "1"], input=json.dumps({"session_id": "thread-abc"}),
                   capture_output=True, text=True)
check("codex Stop hook: nothing unread, nothing to do", json.loads(h.stdout or "{}") == {}, h.stdout)
text, _ = c.tool("settings", agent="fake", model="b")
check("settings tool sets a model", "fake: model b" in text, text)
text, _ = c.tool("settings", agent="fake", model="")
check("settings tool resets a model", "fake: model (default)" in text, text)
c.close()

print(f"\n{sum(results)}/{len(results)} passed")
sys.exit(0 if all(results) else 1)
