#!/bin/sh
# Write version.json = the commit the site is built from + its date; the page footer shows it as
# "build <date> · <commit>". No build step: run this before each push, then commit version.json:
#   tools/stamp.sh && git add version.json && git commit -m "Build stamp" && git push
# The stamp names HEAD at the time you run it; the stamp commit on top changes only version.json,
# so the code served is exactly the named commit's.
set -eu
cd "$(dirname "$0")/.."
if [ -n "$(git status --porcelain -- . ':(exclude)version.json')" ]; then
  echo "warning: uncommitted changes; the stamp names $(git rev-parse --short HEAD), which does not contain them" >&2
fi
printf '{"commit": "%s", "date": "%s"}\n' "$(git rev-parse --short HEAD)" "$(git log -1 --format=%cs HEAD)" > version.json
cat version.json
