"""Print the English transcript of one YouTube video as `[mm:ss] text` lines.

Usage: transcript.py <11-char video id | YouTube url>
Exit codes: 2 not a YouTube video, 3 no English transcript, 4 yt-dlp failed.
"""

import glob
import json
import os
import re
import subprocess
import sys
import tempfile
from urllib.parse import parse_qs, urlparse

ID = re.compile(r"^[A-Za-z0-9_-]{11}$")


def fail(code, message):
    print(message, file=sys.stderr)
    sys.exit(code)


def video_id(arg):
    if ID.match(arg):
        return arg
    url = urlparse(arg if "://" in arg else "https://" + arg)
    host = (url.hostname or "").removeprefix("www.").removeprefix("m.")
    parts = [p for p in url.path.split("/") if p]
    found = None
    if host == "youtu.be" and parts:
        found = parts[0]
    elif host == "youtube.com":
        if url.path == "/watch":
            found = (parse_qs(url.query).get("v") or [None])[0]
        elif len(parts) == 2 and parts[0] in ("embed", "shorts"):
            found = parts[1]
    if found and ID.match(found):
        return found
    fail(2, f"not a YouTube video: {arg}")


def stamp(seconds):
    h, rest = divmod(int(seconds), 3600)
    m, s = divmod(rest, 60)
    return f"[{h}:{m:02d}:{s:02d}]" if h else f"[{m:02d}:{s:02d}]"


def seconds(t):
    parts = t.replace(",", ".").split(":")
    h, m, s = ([0] * (3 - len(parts))) + [float(p) for p in parts]
    return h * 3600 + m * 60 + s


def parse_vtt(text):
    """Cues as (start seconds, [text lines]) with tags stripped."""
    cues = []
    for block in re.split(r"\n\s*\n", text.replace("\r", "")):
        lines = block.split("\n")
        i = next((n for n, l in enumerate(lines) if "-->" in l), None)
        if i is None:
            continue
        start = seconds(lines[i].split("-->")[0].strip())
        body = []
        for line in lines[i + 1 :]:
            line = re.sub(r"<[^>]*>", "", line)
            line = re.sub(r"\s+", " ", line.replace("&nbsp;", " ")).strip()
            line = line.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
            if line:
                body.append(line)
        cues.append((start, body))
    return cues


def dedupe(cues):
    """Auto-captions repeat the previous line in each cue; keep each line once."""
    out, last = [], None
    for start, body in cues:
        for line in body:
            if line != last:
                out.append((start, line))
                last = line
    return out


def main():
    if len(sys.argv) != 2:
        fail(2, "usage: transcript <video id or YouTube url>")
    vid = video_id(sys.argv[1].strip())
    with tempfile.TemporaryDirectory() as tmp:
        run = subprocess.run(
            [
                "yt-dlp", "--skip-download", "--write-subs", "--write-auto-subs",
                "--sub-langs", "en.*,en", "--sub-format", "vtt", "--no-playlist",
                "--write-info-json", "--no-warnings", "--quiet",
                "-o", os.path.join(tmp, "%(id)s"),
                f"https://www.youtube.com/watch?v={vid}",
            ],
            capture_output=True,
            text=True,
        )
        files = sorted(glob.glob(os.path.join(tmp, f"{vid}.en*.vtt")))
        if not files:
            if run.returncode != 0:
                fail(4, f"yt-dlp failed for {vid}: {run.stderr.strip()[-500:]}")
            fail(3, f"no English transcript for {vid}")
        # Manual subs are written as en.vtt or en-XX.vtt; auto-captions come
        # from the same languages, so prefer a manual track by asking info.json.
        info = {}
        try:
            with open(os.path.join(tmp, f"{vid}.info.json")) as f:
                info = json.load(f)
        except OSError:
            pass
        manual = set((info.get("subtitles") or {}).keys())
        chosen = next(
            (p for p in files if os.path.basename(p)[len(vid) + 1 : -4] in manual),
            files[0],
        )
        with open(chosen, encoding="utf-8") as f:
            lines = dedupe(parse_vtt(f.read()))
        if not lines:
            fail(3, f"no English transcript for {vid}")
        if info.get("title"):
            duration = info.get("duration_string") or ""
            print(f"# {info['title']} ({vid}), {duration}".rstrip(", "))
        for start, line in lines:
            print(f"{stamp(start)} {line}")


main()
