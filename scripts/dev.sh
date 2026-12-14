#!/usr/bin/env bash
# Runs the API and the worker on this machine, outside Compose, fully
# detached: each in its own session (setsid), so closing the terminal or the
# shell that started them does not stop them. Postgres and Temporal are not
# started here (`task run:deps`, or any you already run).
#
#   scripts/dev.sh start | stop | restart | status
#
# Reads .env when present (`task setup`). Defaults: TEMPORAL_ADDRESS
# 127.0.0.1:7233, API_PORT 4400. Logs and PIDs go to .tmp/dev/ (git-ignored).
#
# With AGENTS_RUNTIME=substrate a third process runs too: the substrate host
# (apps/substrate, the `ax` side of sandbox chats; log .tmp/dev/substrate.log).
# `stop`, `restart` and `status` cover it whenever it runs.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$ROOT/.tmp/dev"
mkdir -p "$DIR"

if [ -f "$ROOT/.env" ]; then
	set -a
	# shellcheck disable=SC1091
	. "$ROOT/.env"
	set +a
fi
export TEMPORAL_ADDRESS="${TEMPORAL_ADDRESS:-127.0.0.1:7233}"
export API_PORT="${API_PORT:-4400}"
URL="http://127.0.0.1:$API_PORT"

# Starts a command in a new session (its own process group, no terminal),
# its output appended to a log and its PID written to a file. macOS has no
# setsid(1); Perl's POSIX setsid does the same. Perl forks first, so the
# child is never a process-group leader (setsid would fail), and the child
# writes its own PID, which `exec` keeps.
detach() {
	local cwd="$1" log="$2" pidfile="$3"
	shift 3
	(
		cd "$cwd" || exit 1
		perl -e '
			use POSIX qw(setsid);
			my $pidfile = shift;
			defined(my $pid = fork) or die "fork: $!";
			exit 0 if $pid;
			setsid() or die "setsid: $!";
			$SIG{HUP} = "IGNORE";
			open(my $f, ">", $pidfile) or die "$pidfile: $!";
			print $f "$$\n";
			close $f;
			exec @ARGV or die "exec: $!";
		' "$pidfile" "$@" >>"$log" 2>&1 </dev/null
	)
}

alive() { [ -n "${1:-}" ] && kill -0 "$1" 2>/dev/null; }

stop_one() {
	local name="$1" file="$DIR/$1.pid" pid
	pid="$(cat "$file" 2>/dev/null || true)"
	if alive "$pid"; then
		# SIGTERM: the worker drains (shutdownGraceTime), the API closes.
		kill -TERM "$pid"
		for _ in $(seq 1 80); do
			alive "$pid" || break
			sleep 0.5
		done
		alive "$pid" && kill -KILL "$pid"
		echo "$name: stopped ($pid)"
	fi
	rm -f "$file"
}

start() {
	if alive "$(cat "$DIR/api.pid" 2>/dev/null)" || alive "$(cat "$DIR/worker.pid" 2>/dev/null)"; then
		echo "already running; use restart" >&2
		status
		return 1
	fi
	detach "$ROOT/apps/worker" "$DIR/worker.log" "$DIR/worker.pid" bun src/worker.ts
	if [ "${AGENTS_RUNTIME:-local}" = "substrate" ]; then
		detach "$ROOT/apps/substrate" "$DIR/substrate.log" "$DIR/substrate.pid" bun src/main.ts
	fi
	detach "$ROOT/apps/api" "$DIR/api.log" "$DIR/api.pid" bun src/server.ts
	for _ in $(seq 1 60); do
		curl -sf "$URL/api/ping" >/dev/null 2>&1 && break
		sleep 0.5
	done
	status
}

status() {
	local name pid
	for name in worker api substrate; do
		pid="$(cat "$DIR/$name.pid" 2>/dev/null || true)"
		if [ "$name" = substrate ] && [ -z "$pid" ] && [ "${AGENTS_RUNTIME:-local}" != "substrate" ]; then
			continue
		fi
		if alive "$pid"; then echo "$name: running ($pid), log $DIR/$name.log"; else echo "$name: not running"; fi
	done
	if curl -sf "$URL/api/ping" >/dev/null 2>&1; then echo "api: answers at $URL"; else echo "api: no answer at $URL"; fi
}

case "${1:-}" in
start) start ;;
stop)
	stop_one api
	stop_one substrate
	stop_one worker
	;;
restart)
	stop_one api
	stop_one substrate
	stop_one worker
	start
	;;
status) status ;;
*)
	echo "usage: $0 start|stop|restart|status" >&2
	exit 2
	;;
esac
