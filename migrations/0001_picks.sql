-- Private photo picker at /picks/ (Alex + Sam). Images live in the photo-picks R2 bucket.

-- One row per tab on the page. target = the exact number of photos each person's final list needs
-- (all of them, if the tab holds fewer). Earlier rounds may hold double the next: 4x, 2x, 1x.
CREATE TABLE picks_collections (
  slug     TEXT PRIMARY KEY,
  name     TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 100,
  target   INTEGER NOT NULL DEFAULT 50
);
INSERT INTO picks_collections (slug, name, position) VALUES
  ('engagement', 'Engagement', 1),
  ('travel', 'Travel', 2),
  ('us', 'Us', 3);

-- id is a hash of the original file, so re-adding the same photo does nothing.
-- removed_at hides a photo (its hearts are kept, but it stops counting).
CREATE TABLE picks_photos (
  collection  TEXT NOT NULL,
  id          TEXT NOT NULL,
  album       TEXT NOT NULL DEFAULT '',
  title       TEXT,
  taken_at    TEXT,
  tagged_both INTEGER NOT NULL DEFAULT 0,
  width       INTEGER NOT NULL,
  height      INTEGER NOT NULL,
  bytes       INTEGER NOT NULL,
  source_name TEXT NOT NULL,
  added_by    TEXT,
  added_at    INTEGER NOT NULL,
  removed_at  INTEGER,
  PRIMARY KEY (collection, id)
);

-- level: 0 = viewed, not hearted; 1-3 = number of hearts. No row = not viewed yet.
CREATE TABLE picks_votes (
  collection TEXT NOT NULL,
  voter      TEXT NOT NULL,
  photo_id   TEXT NOT NULL,
  level      INTEGER NOT NULL CHECK (level BETWEEN 0 AND 3),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (collection, voter, photo_id)
);

-- Present once a person finishes a tab. Their final list is every photo with three hearts.
CREATE TABLE picks_done (
  collection TEXT NOT NULL,
  voter      TEXT NOT NULL,
  done_at    INTEGER NOT NULL,
  PRIMARY KEY (collection, voter)
);
