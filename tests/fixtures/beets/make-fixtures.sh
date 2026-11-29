#!/bin/sh
# Regenerates the Beets library.db fixtures with real Beets versions.
# Run from the repo root (needs the vynl:test image from `just test-up`):
#   docker run --rm --user root --entrypoint sh -v "$PWD/tests/fixtures/beets:/out" vynl:test /out/make-fixtures.sh
# Production's history: a library created by an old Beets (`genre` only), opened
# by 2.11.0 (production on 2026-11-29), then by the pinned 2.14.1.
#   library-old.db           created by $OLD
#   library-old-2.11.0.db    that file after 2.11.0 opened it (production today)
#   library-old-2.14.1.db    that file after 2.14.1 opened it (the release)
#   library-2.14.1.db        a fresh 2.14.1 library
# Files are imported from /fx/music, the Beets `directory`, so a version that
# stores relative paths shows it.
set -eu
OLD=2.0.0
MID=2.11.0
NEW=/opt/vynl-venv/bin/beet   # 2.14.1, from docker/requirements-tools.txt
for v in $OLD $MID; do python3 -m venv /tmp/b$v && /tmp/b$v/bin/pip install -q "beets==$v"; done

tone() { # dir file title artist album genre track disc
  mkdir -p "$1"
  ffmpeg -loglevel error -f lavfi -i "sine=frequency=440:duration=1" -c:a libmp3lame -b:a 64k \
    -metadata title="$3" -metadata artist="$4" -metadata album_artist="$4" -metadata album="$5" \
    -metadata genre="$6" -metadata track="$7" -metadata disc="$8" "$1/$2"
}
tracks() {
  tone "/fx/music/Fixture Composer/Fixture Score" "01 Opening Titles.mp3" "Opening Titles" "Fixture Composer" "Fixture Score" "Soundtrack" 1 1
  tone "/fx/music/Fixture Composer/Fixture Score" "02 End Credits.mp3" "End Credits" "Fixture Composer" "Fixture Score" "Soundtrack" 2 2
  tone "/fx/music/Fixture Singer/Fixture Soul" "01 Late Night.mp3" "Late Night" "Fixture Singer" "Fixture Soul" "R&B / Hip-Hop" 1 1
}
conf() { # library-file
  printf 'directory: /fx/music\nlibrary: %s\nimport:\n  copy: no\n  write: no\n  quiet: yes\nplugins: []\n' "$1" > /fx/config.yaml
}
run() { echo "== $*"; "$@" 2>&1 | grep -v "^Created database backup" || true; }

mkdir -p /fx && tracks
conf /fx/old.db
run /tmp/b$OLD/bin/beet -c /fx/config.yaml version
run /tmp/b$OLD/bin/beet -c /fx/config.yaml import -A -q "/fx/music/Fixture Composer/Fixture Score" "/fx/music/Fixture Singer/Fixture Soul"
cp /fx/old.db /out/library-old.db
run /tmp/b$MID/bin/beet -c /fx/config.yaml version
run /tmp/b$MID/bin/beet -c /fx/config.yaml ls
cp /fx/old.db /out/library-old-2.11.0.db
run "$NEW" -c /fx/config.yaml version
run "$NEW" -c /fx/config.yaml ls
cp /fx/old.db /out/library-old-2.14.1.db

conf /fx/new.db
run "$NEW" -c /fx/config.yaml import -A -q "/fx/music/Fixture Composer/Fixture Score" "/fx/music/Fixture Singer/Fixture Soul"
cp /fx/new.db /out/library-2.14.1.db
ls -l /out/*.db
