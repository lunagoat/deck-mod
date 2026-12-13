"""Fence in agents that can't ask for permission themselves (agy, opencode, copilot, grok).

Their headless modes run every tool call without asking, so deck puts two things around them:

1. bubblewrap: the whole filesystem is read-only except the run's own folder (plus the repo's .git for
   worktrees, a private /tmp, and the agent's own state directory). `rm -rf ~` can't touch anything
   that matters, whatever the agent does and however it spells the command.
2. shims: `rm`, `rmdir`, `shred`, `dd`... on PATH ahead of the real ones. They ask deck for a yes first
   (the same dialog claude and codex use), then run the real command. Inside the folder that is the
   only thing between an agent and `rm -rf .`, so it matters; agents that call /usr/bin/rm by absolute
   path skip the shim but are still stuck inside the fence.
"""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

SHIMS = Path(__file__).resolve().parent.parent / "bin" / "shims"
SHIM_NAMES = ("dd", "doas", "kill", "killall", "pkill", "rm", "rmdir", "shred", "sudo", "truncate", "unlink")


def shim_dir() -> Path:
    """The folder of rm & co shims to put first on PATH. The repo ships them as symlinks to deck-shim, but a host may
    copy the plugin without its symlinks (Codex does): then they are made again under deck's state folder."""
    if all((SHIMS / n).exists() for n in SHIM_NAMES):
        return SHIMS
    from .paths import STATE
    made = STATE / "shims"
    made.mkdir(parents=True, exist_ok=True)
    for n in SHIM_NAMES:
        link = made / n
        if not (link.is_symlink() and os.path.realpath(link) == os.path.realpath(SHIMS / "deck-shim")):
            link.unlink(missing_ok=True)
            link.symlink_to(SHIMS / "deck-shim")
    return made

# Where each agent keeps its own state: it needs to write there or it can't log in / save the session.
STATE = {
    "agy": [".gemini"],
    "opencode": [".local/share/opencode", ".local/state/opencode", ".config/opencode", ".cache/opencode"],
    "copilot": [".copilot", ".config/github-copilot", ".cache/copilot", ".local/state/copilot"],
    "grok": [".grok"],
    # from each CLI's docs, not from running it: see the README's note on untested agents
    "gemini": [".gemini"],
    "cursor": [".cursor", ".config/cursor"],
    "qwen": [".qwen"],
    "cline": [".cline"],
    "kiro": [".kiro", ".local/share/kiro-cli"],
    "goose": [".config/goose", ".local/share/goose", ".local/state/goose", ".cache/goose"],
    "kilo": [".kilo", ".config/kilo", ".local/share/kilo", ".local/state/kilo", ".cache/kilo", ".kilocode"],
    "auggie": [".augment"],  # not .auggie, which is what the name-based guess would allow
    "vibe": [".vibe"],
    "junie": [".junie", ".cache/JetBrains", ".cache/junie"],
}


def _git_common_dir(cwd: str) -> str | None:
    """Worktrees keep their objects and index in the main repo's .git, so commits there must work."""
    r = subprocess.run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], cwd=cwd,
                       capture_output=True, text=True, stdin=subprocess.DEVNULL)
    return r.stdout.strip() if r.returncode == 0 and r.stdout.strip() else None


def state_dirs(agent: str, names: tuple[str, ...] = ()) -> list[str]:
    """Where an agent keeps its own state, relative to $HOME. Known for the built-ins; for anything else a
    guess from its name, which covers the usual ~/.name, ~/.config/name, ~/.local/share/name... layouts."""
    if agent in STATE:
        return STATE[agent]
    out = []
    for n in dict.fromkeys([agent, *[x.split("|")[0] for x in names]]):
        out += [f".{n}", f".config/{n}", f".local/share/{n}", f".local/state/{n}", f".cache/{n}"]
    return out


def wrap(cmd: list[str], env: dict, cwd: str, root: str | None, agent: str,
         names: tuple[str, ...] = (), guard: bool = False) -> tuple[list[str], dict]:
    if not shutil.which("bwrap"):
        raise RuntimeError(f"bubblewrap (bwrap) isn't installed, so deck won't run {agent} unfenced")
    home = Path.home()
    writable = [os.path.realpath(cwd)]
    if root and (common := _git_common_dir(cwd)):
        writable.append(os.path.realpath(common))
    for rel in state_dirs(agent, names):
        path = home / rel
        if rel in STATE.get(agent, ()):  # bind-try skips a folder that isn't there yet, and a first run would then fail
            path.mkdir(parents=True, exist_ok=True)
        writable.append(str(path))
    args = ["bwrap", "--die-with-parent", "--new-session",
            "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp"]
    for path in dict.fromkeys(writable):  # after /tmp, so a folder under /tmp stays visible
        args += ["--bind-try", path, path]
    env = {**env, "DECK_FENCED": "1"}
    if agent == "goose":  # without a D-Bus secret service it would wait on the OS keyring forever
        env["GOOSE_DISABLE_KEYRING"] = "1"
    if guard:  # optional: ask before rm & co, on top of whatever the agent itself asks
        env["PATH"] = f"{shim_dir()}{os.pathsep}{env.get('PATH', '')}"
    return [*args, "--", *cmd], env
