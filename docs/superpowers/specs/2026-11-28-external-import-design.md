# Import from external drives

Date: 2026-11-28. Ticket: VYNL-21. Approved by Andre in chat the same day.

## Intent

Andre keeps music on external USB drives attached to the cosmos NAS (WOS01 =
`/mnt/@usb/sdg2`, plus `/mnt/@usb/sdh2`). He wants to pick a folder on them
from Vynl, have its files land in the local import folder, and have Beets
import them from there into the library. He also wants to see, file by file,
what Beets imported and what it left behind and why.

Today, typing `/Volumes/WOS01(5TB)/...` (the Mac path) fails with "Path does
not exist": the container mounts only `/volume1/Music` as `/music`.

## Facts checked on cosmos (read-only, 2026-11-28)

- Both drives are HFS+ and mounted read-only by the NAS (`ro`).
- `06. ELAR/6.1 MARS/music/New` on WOS01 has 678 files.
- The local import folder exists: `/volume1/Music/import` = `/music/import` in
  the container. It holds 63,195 files, probably earlier imports Beets skipped.

## Goals

- Browse folders the server can reach, limited to the import folder and the
  external drives, with an audio-file count per folder.
- Picking a folder on an external drive copies it into the import folder,
  checks every copied file's size, then imports from there.
- After a batch import, every audio file has an outcome: imported, duplicate,
  no match, or not imported, with the Beets reason where there is one.

## Non-goals

- Moving files off the external drives. They are read-only; remounting HFS+
  read-write on Linux is not worth the risk. Originals always stay.
- Fixing the `00.mp3` naming for untagged files (separate issue).
- Cleaning up the 63,195 files already in the import folder. The new outcome
  view makes them visible; deciding what to do with them is later work.

## Anti-goals

- Deleting or changing anything on an external drive.
- Browsing outside the configured roots (no path traversal, no symlink escape).
- Deleting a copied file before Beets has imported it (RULE #1). Files Beets
  doesn't import stay in the import folder for a retry.

## Approaches

1. **Server-side folder browser, copy into the import folder, import from
   there.** Picked. The files are already on the NAS.
2. Browser upload of a folder. Rejected: 678+ files through the browser is
   slow, and the files are already next to the server.
3. Import straight from the external drive. Rejected: Beets `move` can't
   remove files from a read-only drive, and Andre wants files to go through
   the import folder.

## Design

- **Config.** `IMPORT_INBOX` (default `/music/import`) is the import folder.
  `IMPORT_SOURCES` (comma list, default empty) are read-only source roots.
  Portainer: mount `/mnt/@usb:/external:ro`, set `IMPORT_SOURCES=/external`.
  The whole `@usb` folder is mounted because `sdg2` can change on replug.
- **Browse API.** `GET /api/library/browse?path=` lists sub-folders with their
  direct audio-file counts. No path lists the roots. Paths are resolved with
  `realpath` and must stay inside a root.
- **Copy.** `POST /api/library/import/batch` with a path inside a source root
  first copies the folder to `IMPORT_INBOX/<folder name>` (suffix ` (2)`, ` (3)`
  if taken), compares every file's size with the source, and stops with an
  error on any mismatch. Then the existing batch import runs on the copy.
  Typed paths outside the roots keep working as today.
- **Outcomes.** Each Beets run gets `-l <job log>`. Before a folder is imported
  its direct audio files are listed. Afterwards a file that is gone was
  imported (Beets moved it). A file still there is `duplicate` or `no match`
  if the log names its folder with `duplicate-skip` or `skip`, otherwise
  `not imported`. Folder results carry counts; the file list for one folder
  comes from `GET /api/library/import/batch?files=<index>`, so polling stays
  small for large batches.
- **UI.** Import tab: a Browse button opens a dialog with breadcrumbs, the
  roots, and folders with their audio counts. Selecting fills the path field.
  Batch results show per-folder counts; clicking a folder shows its files with
  an outcome pill each.
- **Test container.** `docker-compose.test.yml` mounts `TEST_EXTERNAL`
  (default `./.vynl-test/external`) read-only as `/external`.

## Left to the builder

- Exact dialog layout within the existing UI components.
- Log file location (temp dir, removed when the job finishes).
