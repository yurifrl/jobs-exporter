#!/usr/bin/env bash
# Builds the Firecrawl Local image. The Rust crate is compiled OUTSIDE the image
# build, in an ordinary run container with its own memory limit, because the
# builder VM behind `docker build` can be as small as 2 CPUs / 2 GB and cannot
# compile it. The image build then only copies the binary (bin/bin/firecrawl-local).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
version="${FIRECRAWL_LOCAL_VERSION:-0.1.1}"
memory="${FIRECRAWL_BUILD_MEMORY:-8g}"
cpus="${FIRECRAWL_BUILD_CPUS:-6}"
rust_image="rust:1-bookworm" # keep the same Debian release as the Dockerfile

mkdir -p "$here/bin"

if [ ! -x "$here/bin/bin/firecrawl-local" ]; then
  # Check that the limit is real before spending half an hour on the compile.
  got_mb="$(docker run --rm --memory "$memory" --cpus "$cpus" "$rust_image" \
    sh -c "awk '/MemTotal/ {print int(\$2/1024)}' /proc/meminfo")"
  echo "build container: ${got_mb} MB RAM, ${cpus} CPUs requested"
  if [ "$got_mb" -lt 6000 ]; then
    echo "error: the build container got only ${got_mb} MB (asked for ${memory}); the compile needs more than 2 GB. Aborting." >&2
    exit 1
  fi
  docker run --rm --memory "$memory" --cpus "$cpus" \
    -v "$here/bin:/out" "$rust_image" \
    cargo install firecrawl-local --version "$version" --locked --root /out
fi

test -x "$here/bin/bin/firecrawl-local" || { echo "error: bin/bin/firecrawl-local missing" >&2; exit 1; }
cd "$root"
docker compose build firecrawl
