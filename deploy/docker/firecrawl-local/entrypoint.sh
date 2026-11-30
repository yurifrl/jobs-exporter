#!/bin/sh
# Starts the container as root for one job: make the names of LinkedIn resolve
# to nothing (0.0.0.0), then drop to the unprivileged user and run the program.
# Firecrawl follows redirects by itself, and LinkedIn is never reached from this
# machine (AGENTS.md). compose.yaml asks for the same through `extra_hosts`, but
# Apple's container runtime on this Mac ignores that key, so the container does
# it itself. The lines are added only when they are missing, so it also works
# where `extra_hosts` is honoured. If /etc/hosts cannot be written the
# container does not start (fail closed). Chromium's sandbox is untouched: the
# program runs as the same user, with the same capabilities, as before.
set -eu

if [ "$(id -u)" = 0 ]; then
	hosts="${HOSTS_FILE:-/etc/hosts}"
	for name in linkedin.com www.linkedin.com lnkd.in www.lnkd.in br.linkedin.com mobile.linkedin.com touch.www.linkedin.com; do
		grep -qE "^0\.0\.0\.0[[:space:]]+${name}([[:space:]]|\$)" "$hosts" ||
			printf '0.0.0.0 %s\n' "$name" >>"$hosts"
	done
	exec setpriv --reuid=10001 --regid=10001 --init-groups -- "$@"
fi
exec "$@"
