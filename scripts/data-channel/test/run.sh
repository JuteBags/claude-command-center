#!/usr/bin/env bash
# Tests setup.sh against real nginx in a throwaway Ubuntu container (no network during the test; systemctl is a
# stand-in, so systemd itself is not tested here). Needs docker. Changes nothing on this machine but the image
# `ccc-test-nginx-ubuntu` (remove it with: docker rmi ccc-test-nginx-ubuntu).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; repo="$(cd "$here/../../.." && pwd)"
docker build -q -t ccc-test-nginx-ubuntu "$here" >/dev/null
docker run --rm --network none -v "$repo:/src:ro" -v "$here:/t:ro" ccc-test-nginx-ubuntu bash /t/cases.sh 2>&1 | grep -v 'signal process started'
