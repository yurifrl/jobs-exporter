#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb>=1.1"]
# ///
"""Sync job postings from ready-made datasets into a local DuckDB file.

Reads sync.toml (roles + sources), pulls only the rows whose title matches a
configured role, maps them to one common shape and upserts them into
data/jobs.duckdb.

Rule: this script never scrapes a job site, with or without a browser. It only
downloads published dataset files and calls Bright Data's API, so no request
goes from this machine to LinkedIn, Greenhouse, Indeed or any other job site.

Usage:
    sync.py sync [--source NAME] [--limit N] [--dry-run]
    sync.py sources          list the sources the config expands to
    sync.py status           counts per source and per role
    sync.py query "SQL" [--json]   read-only SQL over the local dataset
"""
import argparse
import json
import os
import re
import sys
import time
import tomllib
import urllib.parse
import urllib.request
from pathlib import Path

import duckdb

ROOT = Path(__file__).resolve().parent.parent
STAPPLY_MANIFEST = "https://storage.stapply.ai/jobs/v1/manifest.json"
BRIGHTDATA_API = "https://api.brightdata.com/datasets/v3"

# The common shape. Every source is mapped to these columns.
TEXT_COLS = ["url", "title", "company", "location", "country_iso", "salary_currency",
             "salary_period", "employment_type", "department", "description",
             "posted_at", "apply_url"]
TYPED_COLS = {"is_remote": "BOOLEAN", "salary_min": "DOUBLE", "salary_max": "DOUBLE"}
COLS = TEXT_COLS + list(TYPED_COLS)

# Job sites this script must never contact directly.
BLOCKED_HOSTS = ("linkedin.com", "greenhouse.io", "lever.co", "ashbyhq.com", "indeed.com",
                 "wellfound.com", "workable.com", "glassdoor.com", "myworkdayjobs.com")


def die(msg):
    print(f"error: {msg}", file=sys.stderr)
    sys.exit(1)


def q(s):
    """Quote a string as a SQL literal."""
    return "'" + str(s).replace("'", "''") + "'"


def check_host(url):
    host = urllib.parse.urlparse(url).hostname or ""
    if any(host == b or host.endswith("." + b) for b in BLOCKED_HOSTS):
        die(f"refusing to contact a job site directly: {host}. Use a dataset or Bright Data.")


def http_json(url, token=None, body=None):
    check_host(url)
    req = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None)
    req.add_header("User-Agent", "job-searching-sync/1")
    if body is not None:
        req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.loads(r.read())


# ---------- roles ----------

def title_regex(titles):
    """Turn alternative titles into one regex. 're:...' entries are used as written."""
    parts = []
    for t in titles:
        parts.append(t[3:] if t.startswith("re:") else r"\b" + re.escape(t.lower()) + r"\b")
    return "|".join(f"(?:{p})" for p in parts)


def load_roles(cfg):
    roles = {}
    for rid, r in cfg.get("roles", {}).items():
        if not r.get("enabled", True):
            continue
        if not r.get("titles"):
            die(f"role '{rid}' has no titles")
        roles[rid] = (title_regex(r["titles"]), title_regex(r["exclude"]) if r.get("exclude") else None)
    if not roles:
        die("no enabled roles in the config")
    return roles


def roles_sql(roles, title_sql):
    cases = []
    for rid, (inc, exc) in roles.items():
        cond = f"regexp_matches({title_sql}, {q(inc)})"
        if exc:
            cond += f" AND NOT regexp_matches({title_sql}, {q(exc)})"
        cases.append(f"CASE WHEN {cond} THEN {q(rid)} END")
    # concat_ws skips NULLs, so this yields only the matched role ids (no lambda needed).
    joined = f"concat_ws(',', {', '.join(cases)})"
    return f"(CASE WHEN {joined} = '' THEN []::VARCHAR[] ELSE string_split({joined}, ',') END)"


# ---------- storage ----------

def connect(cfg):
    db = ROOT / cfg.get("storage", {}).get("db", "data/jobs.duckdb")
    db.parent.mkdir(parents=True, exist_ok=True)
    con = duckdb.connect(str(db))
    cols = ", ".join([f"{c} VARCHAR" for c in TEXT_COLS] + [f"{c} {t}" for c, t in TYPED_COLS.items()])
    con.execute(f"""CREATE TABLE IF NOT EXISTS jobs (source VARCHAR, {cols}, raw VARCHAR,
                    roles VARCHAR[], first_seen TIMESTAMPTZ, last_seen TIMESTAMPTZ)""")
    con.execute("""CREATE TABLE IF NOT EXISTS sync_runs (source VARCHAR, started_at TIMESTAMPTZ,
                    seconds DOUBLE, matched BIGINT, new BIGINT, status VARCHAR, detail VARCHAR)""")
    return con


# ---------- sources ----------

def reader(location, fmt):
    fn = {"parquet": "read_parquet", "csv": "read_csv_auto", "json": "read_json_auto"}.get(fmt)
    if not fn:
        die(f"unknown format '{fmt}' (use parquet, csv or json)")
    return f"{fn}({q(location)})"


def expand_sources(cfg, only=None):
    """Turn config sources into concrete things to load."""
    out = []
    for name, s in cfg.get("sources", {}).items():
        if not s.get("enabled", True) or (only and name != only):
            continue
        kind = s.get("type")
        if kind == "stapply":
            manifest = http_json(STAPPLY_MANIFEST)["by_ats"]
            for ats in s.get("ats", []):
                if ats not in manifest:
                    print(f"  ! stapply has no slice named '{ats}', skipping")
                    continue
                out.append({"name": f"{name}:{ats}", "kind": "file", "format": "parquet",
                            "location": manifest[ats]["parquet"], "map": s.get("map", {}),
                            "rows": manifest[ats].get("rows")})
        elif kind == "file":
            loc = s["location"]
            if "://" not in loc:
                loc = str((ROOT / loc).resolve())
            out.append({"name": name, "kind": "file", "format": s.get("format", "parquet"),
                        "location": loc, "map": s.get("map", {})})
        elif kind == "brightdata":
            out.append({"name": name, "kind": "brightdata", "cfg": s, "map": s.get("map", {})})
        else:
            die(f"source '{name}' has unknown type '{kind}'")
    if only and not out:
        die(f"no enabled source named '{only}'")
    return out


def load_file(con, src, roles, keep_raw, limit=None, dry=False):
    """Read a dataset file, keep rows matching a role, upsert into jobs."""
    if "://" in src["location"]:
        check_host(src["location"])
    rd = reader(src["location"], src["format"])
    have = {r[0] for r in con.execute(f"DESCRIBE SELECT * FROM {rd}").fetchall()}
    m = src["map"]

    def expr(col):
        if col in m:
            return m[col]                     # a SQL expression from the config
        return f'"{col}"' if col in have else "NULL"

    if expr("title") == "NULL" or expr("url") == "NULL":
        die(f"{src['name']}: needs a 'title' and a 'url' column (map them in the config). Has: {sorted(have)}")
    title_sql = f"lower(CAST({expr('title')} AS VARCHAR))"
    select = [f"TRY_CAST({expr(c)} AS VARCHAR) AS {c}" for c in TEXT_COLS]
    select += [f"TRY_CAST({expr(c)} AS {t}) AS {c}" for c, t in TYPED_COLS.items()]
    raw = "NULL" if not keep_raw else ('CAST("raw" AS VARCHAR)' if "raw" in have else "CAST(to_json(t) AS VARCHAR)")
    any_role = "|".join(f"(?:{inc})" for inc, _ in roles.values())
    missing = [c for c in COLS if expr(c) == "NULL"]
    if dry:
        rows = f", {src['rows']:,} rows" if src.get("rows") else ""
        print(f"  {src['name']}: {src['format']}{rows}\n    from {src['location']}\n    columns not provided: {missing or 'none'}")
        return 0, 0
    con.execute(f"""CREATE OR REPLACE TEMP TABLE stage AS
        SELECT * FROM (
            SELECT {q(src['name'])} AS source, {', '.join(select)}, {raw} AS raw,
                   {roles_sql(roles, title_sql)} AS roles, now() AS first_seen, now() AS last_seen
            FROM {rd} t WHERE regexp_matches({title_sql}, {q(any_role)}))
        WHERE len(roles) > 0 AND url IS NOT NULL
        QUALIFY row_number() OVER (PARTITION BY url ORDER BY posted_at DESC NULLS LAST) = 1
        {f'LIMIT {int(limit)}' if limit else ''}""")
    matched = con.execute("SELECT count(*) FROM stage").fetchone()[0]
    new = con.execute("""SELECT count(*) FROM stage s WHERE NOT EXISTS
        (SELECT 1 FROM jobs j WHERE j.source = s.source AND j.url = s.url)""").fetchone()[0]
    con.execute("BEGIN")
    con.execute("UPDATE stage SET first_seen = j.first_seen FROM jobs j WHERE j.source = stage.source AND j.url = stage.url")
    con.execute("DELETE FROM jobs USING stage WHERE jobs.source = stage.source AND jobs.url = stage.url")
    con.execute("INSERT INTO jobs BY NAME SELECT * FROM stage")
    con.execute("COMMIT")
    return matched, new


def load_brightdata(con, src, cfg, roles, keep_raw, limit=None, dry=False):
    """Trigger a Bright Data dataset run, wait for it, then load the result file.

    NOTE: written from the API docs as remembered and not yet run. Check the three
    endpoints against Bright Data's current docs on first use.
    """
    s = src["cfg"]
    titles = [t for rid in s.get("roles", list(roles)) for t in cfg["roles"][rid]["titles"] if not t.startswith("re:")]
    inputs = [{**s.get("input", {}), s.get("keyword_field", "keyword"): t} for t in titles]
    per_input = int(limit or s.get("limit_per_input", 10))
    if dry:
        print(f"  {src['name']}: Bright Data {s['dataset_id']}, {len(inputs)} searches x up to {per_input} records "
              f"= up to {len(inputs) * per_input} billed records")
        return 0, 0
    token = os.environ.get(s.get("token_env", "BRIGHTDATA_API_TOKEN"))
    if not token:
        die(f"{src['name']}: environment variable {s.get('token_env', 'BRIGHTDATA_API_TOKEN')} is not set")
    params = urllib.parse.urlencode({"dataset_id": s["dataset_id"], "include_errors": "true", "type": "discover_new",
                                     "discover_by": s.get("discover_by", "keyword"), "limit_per_input": per_input})
    snap = http_json(f"{BRIGHTDATA_API}/trigger?{params}", token, inputs)["snapshot_id"]
    print(f"    triggered snapshot {snap}, waiting", flush=True)
    deadline = time.time() + int(s.get("timeout_seconds", 1800))
    while True:
        status = http_json(f"{BRIGHTDATA_API}/progress/{snap}", token).get("status")
        if status == "ready":
            break
        if status in ("failed", "canceled") or time.time() > deadline:
            die(f"{src['name']}: snapshot {snap} ended as '{status}' (or timed out)")
        time.sleep(15)
    records = http_json(f"{BRIGHTDATA_API}/snapshot/{snap}?format=json", token)
    out = ROOT / "data" / "raw" / f"{src['name']}-{snap}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps([r for r in records if "error" not in r]))
    return load_file(con, {"name": src["name"], "format": "json", "location": str(out), "map": src["map"]}, roles, keep_raw)


# ---------- commands ----------

def cmd_sync(cfg, args):
    roles = load_roles(cfg)
    keep_raw = cfg.get("storage", {}).get("keep_raw", True)
    con = connect(cfg)
    sources = expand_sources(cfg, args.source)
    print(f"{'DRY RUN: ' if args.dry_run else ''}{len(roles)} roles, {len(sources)} sources")
    for src in sources:
        t = time.time()
        try:
            if src["kind"] == "brightdata":
                matched, new = load_brightdata(con, src, cfg, roles, keep_raw, args.limit, args.dry_run)
            else:
                matched, new = load_file(con, src, roles, keep_raw, args.limit, args.dry_run)
            status, detail = "ok", ""
        except SystemExit:
            raise
        except Exception as e:  # one bad source must not stop the others
            matched = new = 0
            status, detail = "failed", str(e)[:500]
        if args.dry_run:
            continue
        secs = time.time() - t
        con.execute("INSERT INTO sync_runs VALUES (?, now(), ?, ?, ?, ?, ?)", [src["name"], secs, matched, new, status, detail])
        print(f"  {src['name']}: {status}, {matched} matched, {new} new, {secs:.0f}s {detail}")
    if not args.dry_run:
        print(f"total in database: {con.execute('SELECT count(*) FROM jobs').fetchone()[0]}")


def cmd_sources(cfg, args):
    for s in expand_sources(cfg):
        print(f"{s['name']}\t{s['kind']}\t{s.get('location', s.get('cfg', {}).get('dataset_id', ''))}")


def cmd_status(cfg, args):
    con = connect(cfg)
    print("by source:")
    for r in con.execute("SELECT source, count(*), CAST(max(last_seen) AS VARCHAR) FROM jobs GROUP BY 1 ORDER BY 2 DESC").fetchall():
        print(f"  {r[0]}: {r[1]} (last seen {str(r[2])[:16]})")
    print("by role:")
    for r in con.execute("SELECT role, count(*) FROM (SELECT unnest(roles) AS role FROM jobs) GROUP BY 1 ORDER BY 2 DESC").fetchall():
        print(f"  {r[0]}: {r[1]}")


def cmd_query(cfg, args):
    db = ROOT / cfg.get("storage", {}).get("db", "data/jobs.duckdb")
    if not db.exists():
        die(f"no dataset yet at {db}. Run 'sync' first.")
    con = duckdb.connect(str(db), read_only=True)
    cur = con.execute(args.sql)
    names = [d[0] for d in cur.description]
    rows = cur.fetchall()
    if args.json:
        print(json.dumps([dict(zip(names, r)) for r in rows], default=str, ensure_ascii=False))
        return
    print("\t".join(names))
    for r in rows:
        print("\t".join("" if v is None else str(v).replace("\n", " ").replace("\t", " ") for v in r))


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--config", default=str(ROOT / "sync.toml"))
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("sync", help="fetch and store matching roles")
    s.add_argument("--source", help="only this source from the config")
    s.add_argument("--limit", type=int, help="cap rows per source (and records per Bright Data search)")
    s.add_argument("--dry-run", action="store_true", help="show what would be read; fetch no job rows, spend nothing")
    sub.add_parser("sources", help="list sources")
    sub.add_parser("status", help="show counts")
    qp = sub.add_parser("query", help="run read-only SQL over the dataset")
    qp.add_argument("sql")
    qp.add_argument("--json", action="store_true")
    args = p.parse_args()
    cfg = tomllib.loads(Path(args.config).read_text())
    {"sync": cmd_sync, "sources": cmd_sources, "status": cmd_status, "query": cmd_query}[args.cmd](cfg, args)


if __name__ == "__main__":
    main()
