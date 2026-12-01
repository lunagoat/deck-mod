"""Reading the snapshots deck-mcp writes, and pressing its buttons: shared by deck-view, deck-ctl and the Stop hook.

Each deck-mcp writes ~/.local/state/deck/live/<pid>.json about once a second while its host session runs.
Buttons (answer a permission question, dismiss, stop, open the viewer) go over the server's unix socket; the
server refuses them from delegates and anything they started.
"""
from __future__ import annotations

import json
import os
import socket
import time
from pathlib import Path

from .paths import STATE

LIVE = STATE / "live"
FRESH = 15  # seconds: an older snapshot belongs to a server that has gone away


def snapshots(fresh: float = FRESH) -> list[dict]:
    """Every live server's snapshot, newest first."""
    out = []
    try:
        files = list(LIVE.glob("*.json"))
    except OSError:
        return out
    now = time.time()
    for f in files:
        try:
            snap = json.loads(f.read_text())
        except (OSError, ValueError):
            continue  # half-written or gone: the next read will do
        if now - snap.get("updated", 0) < fresh:
            out.append(snap)
    return sorted(out, key=lambda s: -s.get("updated", 0))


def read(pid: int) -> dict | None:
    try:
        return json.loads((LIVE / f"{pid}.json").read_text())
    except (OSError, ValueError):
        return None


def control(sock: str, req: dict, timeout: float = 5) -> dict:
    """Send one control request to a server's socket and return its reply."""
    try:
        with socket.socket(socket.AF_UNIX) as s:
            s.settimeout(timeout)
            s.connect(sock)
            s.sendall((json.dumps(req) + "\n").encode())
            buf = b""
            while not buf.endswith(b"\n"):
                chunk = s.recv(65536)
                if not chunk:
                    break
                buf += chunk
        return json.loads(buf or b"{}")
    except (OSError, ValueError) as e:
        return {"error": f"deck isn't reachable: {e}"}


def heartbeat(pid: int, state: str = "open"):
    """deck-view says it is showing server `pid` (or that you closed it), so the server doesn't open another."""
    try:
        LIVE.mkdir(parents=True, exist_ok=True)
        (LIVE / f"{pid}.viewer").write_text(state)
    except OSError:
        pass


def short_path(path: str) -> str:
    home = str(Path.home())
    return "~" + path[len(home):] if path == home or path.startswith(home + os.sep) else path
