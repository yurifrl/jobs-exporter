#!/usr/bin/env python3
# exporter-agent: the app's program inside a chat's ax sandbox. The substrate
# host installs it at /usr/local/bin/exporter-agent at every bring-up and
# calls it over `ax ssh`, as uid 1000 (see "A turn" in
# docs/designs/substrate-agents.md). Python 3 and its standard library only.
#
#   turn put <turn> <n> <base64 chunk>  piece n of the turn's spec (0 starts over)
#   turn start <turn> [<base64 spec>|-] start the turn (once), then attach 0
#   turn attach <turn> <from line>      print its output from that line on,
#                                       following it until the turn exits
#   turn inspect <turn>                 one JSON line: exists, lines, alive, exit
#   turn stop                           end the running turn, if any
#   mcp                                 the stdio MCP server the harness starts
#   watch                               (host) print each unanswered request
#   respond <id> <base64 answer>        (host) answer a request
#
# A turn runs detached (its own session), so it outlives the `ax ssh` that
# started it; a new `attach` picks its output up again. Its folder is
# /workspace/.exporter/turns/<turn>: spec.json (argv, env, prompt), prompt,
# out.jsonl (the harness's stdout), err.log, pid and exit.
#
# Tests run it on the Mac with EXPORTER_AGENT_ROOT (the task's folder takes
# the place of /) and EXPORTER_AGENT_FAKE_HARNESS (a program that replays a
# recorded stream, given the real argv as its arguments).
import base64, json, os, signal, subprocess, sys, time

ROOT = os.environ.get("EXPORTER_AGENT_ROOT", "/")
WORKSPACE = os.path.join(ROOT, "workspace")
SPOOL = os.path.join(WORKSPACE, ".exporter")
TURNS = os.path.join(SPOOL, "turns")
CURRENT = os.path.join(SPOOL, "turn.current")
FAKE_HARNESS = os.environ.get("EXPORTER_AGENT_FAKE_HARNESS")
EXIT_MARK = "exporter_exit"
STOP_GRACE = 3.0


def turn_dir(turn):
    # The turn's name goes into a path: accept only what the host makes.
    if not turn or not all(c.isalnum() or c == "-" for c in turn):
        raise SystemExit("exporter-agent: bad turn name")
    return os.path.join(TURNS, turn)


def read(path):
    try:
        with open(path) as f:
            return f.read().strip()
    except OSError:
        return None


def write_atomic(path, text):
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        f.write(text)
    os.rename(tmp, path)


def alive(pid):
    # A dead process the sandbox's init never reaped stays as a zombie, so
    # /proc is read where there is one.
    if pid is None:
        return False
    # The turn's runner is a child of the `turn start` that forked it: reap
    # it here when it has ended, so it never lingers as a zombie.
    try:
        done, _ = os.waitpid(pid, os.WNOHANG)
        if done == pid:
            return False
    except ChildProcessError:
        pass
    stat = "/proc/%d/stat" % pid
    if os.path.isdir("/proc/self"):
        try:
            with open(stat) as f:
                return f.read().rsplit(")", 1)[1].split()[0] != "Z"
        except (OSError, IndexError):
            return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def pid_of(d):
    value = read(os.path.join(d, "pid"))
    return int(value) if value and value.isdigit() else None


def run_turn(d, spec):
    # The runner: the leader of the turn's session. It ignores SIGTERM so it
    # can record how the harness ended; the harness gets the default back.
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    argv = list(spec["argv"])
    if FAKE_HARNESS:
        argv = [FAKE_HARNESS] + argv
    env = dict(os.environ)
    env.update(spec.get("env") or {})
    code = 127
    try:
        with open(os.path.join(d, "prompt"), "rb") as stdin, open(
            os.path.join(d, "out.jsonl"), "ab"
        ) as out, open(os.path.join(d, "err.log"), "ab") as err:
            child = subprocess.Popen(
                argv,
                stdin=stdin,
                stdout=out,
                stderr=err,
                cwd=os.path.join(ROOT, (spec.get("cwd") or "/workspace").lstrip("/")),
                env=env,
                preexec_fn=lambda: (
                    signal.signal(signal.SIGTERM, signal.SIG_DFL),
                    signal.signal(signal.SIGHUP, signal.SIG_DFL),
                ),
            )
            code = child.wait()
    except OSError as e:
        with open(os.path.join(d, "err.log"), "a") as err:
            err.write("exporter-agent: could not start the harness: %s\n" % e)
    write_atomic(os.path.join(d, "exit"), str(code))


def start(turn, spec_arg):
    d = turn_dir(turn)
    os.makedirs(d, exist_ok=True)
    if pid_of(d) is None:
        if spec_arg and spec_arg != "-":
            write_atomic(os.path.join(d, "spec.json"), base64.b64decode(spec_arg).decode())
        elif os.path.exists(os.path.join(d, "spec.part")):
            os.rename(os.path.join(d, "spec.part"), os.path.join(d, "spec.json"))
        spec = json.loads(read(os.path.join(d, "spec.json")) or "{}")
        if not spec.get("argv"):
            raise SystemExit("exporter-agent: no spec for turn %s" % turn)
        with open(os.path.join(d, "prompt"), "w") as f:
            f.write(spec.get("prompt", ""))
        # Files the turn needs (omp's .mcp.json), written again each turn:
        # only under /workspace.
        for path, text in (spec.get("files") or {}).items():
            if path.startswith("/workspace/") and ".." not in path:
                write_atomic(os.path.join(ROOT, path.lstrip("/")), text)
        stop()  # never two turns at once: end a leftover one first
        write_atomic(CURRENT, turn)
        sys.stdout.flush()
        pid = os.fork()
        if pid == 0:
            os.setsid()
            # Let go of the `ax ssh` streams: the turn outlives the connection.
            devnull = os.open(os.devnull, os.O_RDWR)
            for fd in (0, 1, 2):
                os.dup2(devnull, fd)
            write_atomic(os.path.join(d, "pid"), str(os.getpid()))
            try:
                run_turn(d, spec)
            finally:
                os._exit(0)
        # Wait for the runner to record its pid, so `inspect` never sees a
        # started turn without one.
        deadline = time.time() + 5
        while pid_of(d) is None and time.time() < deadline:
            time.sleep(0.02)
    return attach(turn, 0)


def attach(turn, from_line):
    d = turn_dir(turn)
    out_path = os.path.join(d, "out.jsonl")
    exit_path = os.path.join(d, "exit")
    if not os.path.isdir(d):
        mark(turn, None, "", "no such turn")
        return 3
    while not os.path.exists(out_path) and not os.path.exists(exit_path):
        if not alive(pid_of(d)):
            break
        time.sleep(0.1)
    pending = b""
    line_no = 0
    dead_since = None
    f = open(out_path, "rb") if os.path.exists(out_path) else None
    while True:
        chunk = f.read(65536) if f else b""
        if chunk:
            pending += chunk
            while b"\n" in pending:
                line, pending = pending.split(b"\n", 1)
                if line_no >= from_line:
                    sys.stdout.buffer.write(line + b"\n")
                line_no += 1
            sys.stdout.flush()
            continue
        if os.path.exists(exit_path):
            if f:
                rest = f.read()
                if rest:
                    pending += rest
                    continue
            if pending.strip() and line_no >= from_line:
                sys.stdout.buffer.write(pending + b"\n")
            code = read(exit_path)
            mark(turn, int(code) if code and code.lstrip("-").isdigit() else None, tail(d), None)
            return 0
        if not alive(pid_of(d)):
            # The runner is gone and wrote no exit: give a racing write a moment.
            dead_since = dead_since or time.time()
            if time.time() - dead_since > 1.5:
                mark(turn, None, tail(d), "the turn's process died without an exit code")
                return 0
        if f is None and os.path.exists(out_path):
            f = open(out_path, "rb")
        time.sleep(0.1)


def tail(d):
    try:
        with open(os.path.join(d, "err.log"), "rb") as f:
            f.seek(0, 2)
            size = f.tell()
            f.seek(max(0, size - 2000))
            return f.read().decode("utf-8", "replace")
    except OSError:
        return ""


def mark(turn, code, stderr, error):
    line = {"type": EXIT_MARK, "turn": turn, "code": code, "stderr": stderr}
    if error:
        line["error"] = error
    sys.stdout.write(json.dumps(line) + "\n")
    sys.stdout.flush()


def inspect(turn):
    d = turn_dir(turn)
    if not os.path.isdir(d):
        print(json.dumps({"exists": False, "lines": 0, "alive": False, "exit": None}))
        return 0
    lines = 0
    try:
        with open(os.path.join(d, "out.jsonl"), "rb") as f:
            for chunk in iter(lambda: f.read(65536), b""):
                lines += chunk.count(b"\n")
    except OSError:
        pass
    code = read(os.path.join(d, "exit"))
    print(json.dumps({
        "exists": True,
        "started": pid_of(d) is not None,
        "lines": lines,
        "alive": alive(pid_of(d)),
        "exit": int(code) if code and code.lstrip("-").isdigit() else None,
    }))
    return 0


def descendants(pid):
    # Every process under `pid`, from /proc: a harness may start its tools in
    # their own process group or session, out of reach of killpg.
    children = {}
    for entry in os.listdir("/proc") if os.path.isdir("/proc/self") else []:
        if not entry.isdigit():
            continue
        try:
            with open("/proc/%s/stat" % entry) as f:
                ppid = int(f.read().rsplit(")", 1)[1].split()[1])
        except (OSError, IndexError, ValueError):
            continue
        children.setdefault(ppid, []).append(int(entry))
    found, todo = [], [pid]
    while todo:
        for child in children.get(todo.pop(), []):
            found.append(child)
            todo.append(child)
    return found


def signal_tree(pid, sig, tree):
    try:
        os.killpg(pid, sig)
    except OSError:
        pass
    for each in tree:
        try:
            os.kill(each, sig)
        except OSError:
            pass


def stop():
    turn = read(CURRENT)
    if not turn:
        return 0
    d = turn_dir(turn)
    pid = pid_of(d)
    if alive(pid):
        # Found before the signal: once the harness dies, its tools are
        # orphans and no longer under the runner.
        tree = descendants(pid)
        signal_tree(pid, signal.SIGTERM, tree)
        deadline = time.time() + STOP_GRACE
        while time.time() < deadline and not os.path.exists(os.path.join(d, "exit")):
            time.sleep(0.05)
        # Tools left running after the harness ended (the runner itself
        # stays: it records the exit).
        for each in tree:
            if alive(each):
                try:
                    os.kill(each, signal.SIGKILL)
                except OSError:
                    pass
        if not os.path.exists(os.path.join(d, "exit")):
            try:
                os.killpg(pid, signal.SIGKILL)
            except OSError:
                pass
            write_atomic(os.path.join(d, "exit"), str(-signal.SIGKILL))
    try:
        os.remove(CURRENT)
    except OSError:
        pass
    return 0


def put(turn, index, chunk):
    d = turn_dir(turn)
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, "spec.part"), "wb" if index == "0" else "ab") as f:
        f.write(base64.b64decode(chunk))
    return 0


# --- requests: the MCP server, the spool, the watcher --------------------
#
# The harness starts `exporter-agent mcp` as a stdio MCP server. A tool call
# becomes a request file, req/<uuid>.json ({"id", "tool", "arguments"}); the
# host reads it through `watch` (over `ax ssh`), decides, and writes the
# answer with `respond` into res/<uuid>.json ({"ok", "text"}). Nothing here
# decides anything: the host checks every call, so a request file an agent
# writes by hand gets it nothing more.

REQ = os.path.join(SPOOL, "req")
RES = os.path.join(SPOOL, "res")
TOOLS = os.path.join(ROOT, "usr/local/share/exporter/tools.json")
WATCH_PID = os.path.join(SPOOL, "watch.pid")
# The host answers a waiting call within 8 minutes; this is only for a host
# that is gone for good.
CALL_TIMEOUT = float(os.environ.get("EXPORTER_AGENT_CALL_TIMEOUT", "1200"))
TICK = float(os.environ.get("EXPORTER_AGENT_TICK", "15"))


def is_uuid(text):
    return isinstance(text, str) and len(text) == 36 and all(
        c in "0123456789abcdef-" for c in text
    )


def write_json_atomic(path, data):
    d, name = os.path.split(path)
    tmp = os.path.join(d, "." + name + ".tmp")
    with open(tmp, "w") as f:
        json.dump(data, f)
    os.rename(tmp, path)


def call_host(tool, arguments):
    import uuid

    rid = str(uuid.uuid4())
    write_json_atomic(
        os.path.join(REQ, rid + ".json"),
        {"id": rid, "tool": tool, "arguments": arguments},
    )
    answer = os.path.join(RES, rid + ".json")
    deadline = time.time() + CALL_TIMEOUT
    while not os.path.exists(answer):
        if time.time() > deadline:
            return {
                "ok": False,
                "text": "no answer from the app after %d s; it may still be working on it"
                % CALL_TIMEOUT,
            }
        time.sleep(0.25)
    with open(answer) as f:
        return json.load(f)


def mcp():
    import threading

    lock = threading.Lock()

    def send(message):
        with lock:
            sys.stdout.write(json.dumps(message) + "\n")
            sys.stdout.flush()

    def tools():
        try:
            with open(TOOLS) as f:
                return json.load(f)
        except (OSError, ValueError):
            return []

    def run_call(mid, params):
        name = params.get("name")
        known = [t for t in tools() if t.get("name") == name]
        if not known:
            send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": "unknown tool: %s" % name}})
            return
        try:
            res = call_host(name, params.get("arguments") or {})
        except Exception as e:  # a broken spool: say so to the harness
            res = {"ok": False, "text": "exporter-agent: %s" % e}
        send({
            "jsonrpc": "2.0",
            "id": mid,
            "result": {
                "content": [{"type": "text", "text": str(res.get("text", ""))}],
                "isError": not res.get("ok", False),
            },
        })

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            send({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "parse error"}})
            continue
        method, mid = msg.get("method"), msg.get("id")
        if mid is None:
            continue  # a notification (initialized, cancelled): nothing to answer
        if method == "initialize":
            asked = (msg.get("params") or {}).get("protocolVersion")
            send({
                "jsonrpc": "2.0",
                "id": mid,
                "result": {
                    "protocolVersion": asked or "2025-06-18",
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "exporter", "version": "1"},
                },
            })
        elif method == "ping":
            send({"jsonrpc": "2.0", "id": mid, "result": {}})
        elif method == "tools/list":
            send({"jsonrpc": "2.0", "id": mid, "result": {"tools": tools()}})
        elif method == "tools/call":
            # A call may wait minutes (a subagent): each runs on its own.
            threading.Thread(
                target=run_call, args=(mid, msg.get("params") or {}), daemon=True
            ).start()
        else:
            send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": "method not found: %s" % method}})
    return 0


def watch():
    # For the host: print each unanswered request once, as one JSON line, and
    # a tick every TICK seconds (a write to a dead `ax ssh` ends this one). A
    # watcher whose connection died may still run: a new one ends it first.
    try:
        old = int(read(WATCH_PID) or "")
        if old != os.getpid() and alive(old):
            with open("/proc/%d/cmdline" % old, "rb") as f:
                if b"exporter-agent" in f.read():
                    os.kill(old, signal.SIGTERM)
    except (OSError, ValueError):
        pass
    write_atomic(WATCH_PID, str(os.getpid()))
    seen = set()
    last_tick = 0.0
    while True:
        for name in sorted(os.listdir(REQ)):
            if name.startswith(".") or not name.endswith(".json") or name in seen:
                continue
            seen.add(name)
            if os.path.exists(os.path.join(RES, name)):
                continue
            try:
                with open(os.path.join(REQ, name)) as f:
                    req = json.load(f)
            except (OSError, ValueError):
                continue
            if not isinstance(req, dict) or not is_uuid(req.get("id")) or req["id"] + ".json" != name:
                continue
            sys.stdout.write(json.dumps({"type": "request", **req}) + "\n")
            sys.stdout.flush()
        if time.time() - last_tick >= TICK:
            sys.stdout.write('{"type":"tick"}\n')
            sys.stdout.flush()
            last_tick = time.time()
        time.sleep(0.25)


def respond(rid, b64):
    if not is_uuid(rid):
        raise SystemExit("exporter-agent: bad request id")
    data = json.loads(base64.b64decode(b64))
    write_json_atomic(os.path.join(RES, rid + ".json"), data)
    return 0


def main(a):
    if a == ["mcp"]:
        return mcp()
    if a == ["watch"]:
        return watch()
    if a[:1] == ["respond"] and len(a) == 3:
        return respond(a[1], a[2])
    if a[:1] == ["turn"] and len(a) >= 2:
        op, rest = a[1], a[2:]
        if op == "put" and len(rest) == 3 and rest[1].isdigit():
            return put(rest[0], rest[1], rest[2])
        if op == "start" and len(rest) in (1, 2):
            return start(rest[0], rest[1] if len(rest) == 2 else None)
        if op == "attach" and len(rest) == 2 and rest[1].isdigit():
            return attach(rest[0], int(rest[1]))
        if op == "inspect" and len(rest) == 1:
            return inspect(rest[0])
        if op == "stop" and not rest:
            return stop()
    print(
        "usage: exporter-agent turn put|start|attach|inspect|stop ...",
        file=sys.stderr,
    )
    return 64


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
