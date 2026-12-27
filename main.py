"""Checks the extension and packs it into dist/fc-clubsmith-<version>.zip.

    python main.py                          check the files and pack them
    python main.py --self-test FILE.json    a quick test in a hidden browser
    python main.py --screenshot FILE.png    a picture of the helper's panel

Needs Python 3, and Chrome or Edge for the last two. The browser loads the extension folder directly,
so the zip is just for sharing it. The quick test has no EA page: it covers the panel and both solvers,
not reading the club, placing or submitting.
"""
import argparse
import html
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
EXTENSION = HERE / "extension"

# Runs next to the extension's own scripts on an otherwise empty page.
TEST = r"""
(async () => {
  const steps = [], S = SquadHelperSolver, title = () => document.querySelector('#sqh-panel h2').textContent;
  const must = (ok, text) => { if (!ok) throw new Error(text); };
  const step = async (name, run) => {
    try { steps.push({ step: name, passed: true, detail: await run() }); } catch (e) { steps.push({ step: name, passed: false, detail: String(e.message || e) }); }
  };
  await step('move', () => {
    SquadHelper.togglePanel(true);
    const tiles = Array.from(document.querySelectorAll('.sqh-tile'));
    tiles.find((t) => /^Settings/.test(t.textContent)).click(); must(title() === 'Settings', 'Settings did not open');
    document.querySelector('.sqh-back').click(); must(title() === 'FC Clubsmith', 'Back did not go back');
    return 'the panel opened with ' + tiles.length + ' tiles, went to Settings and back';
  });
  await step('act', async () => {
    const places = ['GK', 'RB', 'CB', 'CB', 'LB', 'CM', 'CM', 'CM', 'RW', 'ST', 'LW'];
    const players = Array.from({ length: 132 }, (_, i) => ({ id: i + 1, defId: i + 1, person: i + 1, name: 'Player ' + (i + 1), rating: 74 + (i * 7) % 13, rare: 0, special: false, groups: [],
      league: 1 + i % 3, club: 1 + i % 12, nation: 1 + i % 5, positions: [places[i % 11]], tradeable: i % 10 === 9, pile: 'club', average: 0, locked: i % 9 === 0 }));
    const slots = places.map((pos, index) => ({ index, pos, brick: false }));
    const rule = (type, count) => ({ type, scope: 0, count: -1, values: [count] });
    const challenge = { slots, requirements: [rule('TEAM_RATING', 82), rule('CHEMISTRY_POINTS', 14)], anyOf: false, wholeRating: false };
    const got = await S.solve(challenge, players, {});
    must(got.ok && got.squad.length === 11, 'no squad: ' + got.reason);
    // Worked out here again, not taken from the solver.
    const list = got.squad.map((e) => e.player.rating), sum = list.reduce((a, b) => a + b, 0), over = list.reduce((n, x) => n + Math.max(0, x - sum / 11), 0);
    must(Math.floor(Math.round(sum + over) / 11) >= 82 && got.chemistry >= 14, 'rating or chemistry is too low');
    must(new Set(got.squad.map((e) => e.player.id)).size === 11 && !got.squad.some((e) => e.player.locked || e.player.tradeable), 'a card is used twice, locked or tradeable');
    const no = await S.solve(Object.assign({}, challenge, { requirements: [rule('TEAM_RATING', 95)] }), players, {});
    must(!no.ok, 'it claims to solve the impossible');
    const cards = players.filter((p) => !p.locked).map((player) => ({ player, points: player.rating - 60 }));
    const points = SquadHelperPoints.choose(cards, 300, { options: S.DEFAULT_OPTIONS, preference: 'lowToHigh', min: 1, max: 0 });
    must(points.ok && points.cards.reduce((n, c) => n + c.points, 0) >= 300, 'not enough points');
    return 'solved a made-up challenge with rating ' + got.rating + ' and chemistry ' + got.chemistry + ', refused an impossible one, and picked ' + points.cards.length + ' cards for ' + points.points + ' of 300 points';
  });
  await step('hud', () => {
    const text = document.querySelector('.sqh-tracker-text').textContent;
    must(/^Hourly 0\/90 \| Daily 0\/300/.test(text), 'the limit counter reads ' + text);
    return 'the limit counter reads ' + text;
  });
  await step('no errors', () => {
    const lines = SquadHelperLog.report([]).split('\n').filter((x) => / error /.test(x)).concat(window.failures);
    must(!lines.length, lines.join(' | ')); return 'every script loaded without an error';
  });
  const out = document.createElement('script'); out.type = 'application/json'; out.id = 'result'; out.textContent = JSON.stringify(steps); document.body.append(out);
})();
"""


def problems(manifest):
    """Everything that would stop the browser from loading it, or make the problem log misleading."""
    found = []
    named = list(manifest["icons"].values())
    for part in manifest["content_scripts"]:
        named += part["js"] + part["css"]
    found += [f"{name} is named in manifest.json but missing" for name in named if not (EXTENSION / name).is_file()]
    present = {p.relative_to(EXTENSION).as_posix() for p in (EXTENSION / "src").iterdir()}
    found += [f"{name} is not named in manifest.json, so it is never loaded" for name in sorted(present - set(named))]
    logged = re.search(r"VERSION = '([^']+)'", (EXTENSION / "src" / "log.js").read_text(encoding="utf-8"))
    if not logged or logged.group(1) != manifest["version"]:
        found.append(f"log.js says version {logged and logged.group(1)}, manifest.json says {manifest['version']}")
    return found


def find_browser():
    roots = [os.environ.get(k) for k in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA")]
    for tail in ("Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe"):
        for root in filter(None, roots):
            if (Path(root) / tail).exists():
                return str(Path(root) / tail)
    for name in ("google-chrome", "chromium", "chromium-browser", "microsoft-edge", "chrome", "msedge"):
        if shutil.which(name):
            return shutil.which(name)
    sys.exit("Chrome or Edge is needed for this.")


def run_hidden(*options):
    """Loads the extension's files on an empty page in a hidden browser with its own profile."""
    manifest = json.loads((EXTENSION / "manifest.json").read_text(encoding="utf-8"))
    part = manifest["content_scripts"][0]
    page = ["<!doctype html><meta charset=utf-8><title>FC Clubsmith</title>"]
    page += [f'<link rel=stylesheet href="{(EXTENSION / f).as_uri()}">' for f in part["css"]]
    page += ['<body style="margin:0;background:#0b0f16"><script>window.failures=[];addEventListener("error",(e)=>failures.push(e.message))</script>']
    page += [f'<script src="{(EXTENSION / f).as_uri()}"></script>' for f in part["js"]]
    page += [f"<script>{TEST}</script>"]
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
        test = Path(folder) / "test.html"
        test.write_text("\n".join(page), encoding="utf-8")
        return subprocess.run([find_browser(), "--headless=new", "--disable-gpu", "--no-first-run", f"--user-data-dir={folder}/profile",
                               "--window-size=1100,760", "--virtual-time-budget=60000", *options, test.as_uri()], capture_output=True, timeout=120)


def self_test(target):
    shown = run_hidden("--dump-dom").stdout.decode("utf-8", "replace")
    found = re.search(r'<script type="application/json" id="result">(.*?)</script>', shown, re.S)
    steps = json.loads(html.unescape(found.group(1))) if found else [{"step": s, "passed": False, "detail": "the test did not finish"} for s in ("move", "act", "hud")]
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps({"version": 1, "steps": steps}, indent=2, ensure_ascii=False), encoding="utf-8")
    for s in steps:
        print("passed" if s["passed"] else "FAILED", s["step"], "-", s["detail"])
    return all(s["passed"] for s in steps)


def main():
    options = argparse.ArgumentParser(description="Checks and packs the FC Clubsmith extension")
    options.add_argument("--screenshot", metavar="FILE.png")
    options.add_argument("--self-test", metavar="FILE.json")
    chosen = options.parse_args()
    if chosen.self_test:
        sys.exit(0 if self_test(Path(chosen.self_test).resolve()) else 1)
    if chosen.screenshot:
        target = Path(chosen.screenshot).resolve()
        target.parent.mkdir(parents=True, exist_ok=True)
        run_hidden(f"--screenshot={target}")
        sys.exit(0 if target.is_file() else "No picture was saved.")
    manifest = json.loads((EXTENSION / "manifest.json").read_text(encoding="utf-8"))
    found = problems(manifest)
    if found:
        sys.exit("Not packed:\n- " + "\n- ".join(found))
    target = HERE / "dist" / f"fc-clubsmith-{manifest['version']}.zip"
    target.parent.mkdir(exist_ok=True)
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as pack:
        for path in sorted(p for p in EXTENSION.rglob("*") if p.is_file()):
            pack.write(path, path.relative_to(EXTENSION).as_posix())
    print(f"Packed {target.relative_to(HERE).as_posix()}")


if __name__ == "__main__":
    main()
