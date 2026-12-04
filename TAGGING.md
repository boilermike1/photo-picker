# Tagging original photos with hearts

`npm run photos:tag` writes each person's hearts from the photo picker into the file names of the original photos. It runs on the computer that holds the originals.

```
2026-11-07 Sunset_BOTH.jpg   ->   2026-11-07 Sunset [S3 A2]_BOTH.jpg
```

`J3 M2` means Sam gave 3 hearts and Alex gave 2. The letters come from the first letter of each name in `PICKS_NAMES` (default `Alex,Sam`; two letters each if both names start with the same letter).

## What it does

- **Matches by contents.** It fingerprints each original (SHA-256, first 24 hex characters), the same way the importer does. Earlier renames and moves don't matter. A photo edited after upload won't match and is listed as "original not found".
- **Only finished tabs.** A tab is tagged only when both people have finished it and each list still holds exactly the final number.
- **Skips removed photos** and photos with no hearts from either person.
- **Keeps companions together.** Live Photo videos and `.AAE` / `.THM` sidecars are renamed with their photo.
- **Records everything.** `photo-hearts-map.csv` lists every file with its status. Each apply writes `photo-hearts-log-<time>.csv`, which `--undo` reads. Both are git-ignored.

## Commands

| Command | Effect |
|---|---|
| `npm run photos:tag` | Preview. Writes the map, renames nothing. |
| `npm run photos:tag -- --apply` | Rename. |
| `npm run photos:tag -- --undo` | Put back the names from the last apply. |
| `--tab Travel` | One tab only. |
| `--folder "/Volumes/Drive/Pictures"` | Where to look for originals (repeatable). Replaces the default of `~/Pictures` and `~/Photo Picks`. |
| `--copy-to "/Volumes/Drive/Winners"` | Copy the final-round photos, tagged, into `<folder>/<tab>/`. Originals are untouched. Photos both of you took to round 3 by default, or either of you with `--either`. Works with or without `--apply`. No undo; delete the folder instead. |

`npm run photos:tag` reads the live database (`--remote`). To try it against a local test database, run `node --disable-warning=ExperimentalWarning scripts/photos-tag.mjs --local ...`.

## Which way to record hearts

The file-name tag is visible everywhere (Finder, drives, cloud) and survives copying. Finder tags are lost on exFAT, zip and cloud sync. A star rating in the file metadata would rewrite the file and break the fingerprint, and it holds one number, not two people's. The CSV map is the permanent record either way.

## Rules for any AI running this

Use the `photo-hearts` skill (`.claude/skills/photo-hearts/SKILL.md`). In short: preview first, show the counts and what was skipped, wait for Alex's yes, then apply, and offer undo. Publishing or placing the winners is a separate step that waits for Alex.
