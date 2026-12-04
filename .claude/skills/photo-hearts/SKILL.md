---
name: photo-hearts
description: Tag the original photo files with Alex's and Sam's hearts from the photo picker (example.com/picks), or copy the final winners to a folder. Use when Alex says "tag my photos", "write the hearts to the originals", "copy the winners", or asks what the picker would rename.
---

# photo-hearts

Writes picker hearts into original file names (`name [S3 A2]_BOTH.jpg`) with `npm run photos:tag`, run from the example.com repo. Reference: `TAGGING.md`.

Do not rename files by hand or with your own script. The tool matches by file contents, keeps a log and can undo.

## Steps

1. **Preview.** Run `npm run photos:tag` (add `--tab <name>` for one tab, `--folder <path>` if the originals are on an external drive). It renames nothing.
2. **Report.** Give Alex the counts by status (rename, already tagged, skipped, original not found). Explain each skip: "renaming job not finished with it" means wait and re-run, "name is taken" needs a look, "original not found" means the file isn't in the folders searched or was edited. If it says no tab is finished, say which tabs are not.
3. **Wait for a clear yes.** Renaming thousands of originals is not reversible by hand. A yes to a preview is not a yes to apply.
4. **Apply.** `npm run photos:tag -- --apply`. Report the renamed count and the log file name.
5. **Offer undo.** `npm run photos:tag -- --undo` restores the last apply.

## Copying winners

`--copy-to <folder>` copies the final-round photos, tagged, into `<folder>/<tab>/`. It leaves the originals as they are. Default is photos both people took to round 3; `--either` includes photos only one of them did.

## Never

- Publish or place the winners anywhere public. That waits for Alex, and for Sam's approval of any photo of her.
- Run `--apply` without a preview in the same session.
- Delete the map or log files; they are the record and the undo.
