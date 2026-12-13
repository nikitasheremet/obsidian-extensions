# GitHub Sync plugin: context

An Obsidian plugin that connects a vault to a GitHub repository. **Pull** brings
GitHub's latest changes into the vault and **Push** sends the vault's changes to
GitHub. Both merge text where they can, flag merge conflicts, and leave those
files for the user to merge by hand.

- **Version 1:** desktop only.
- **Version 2:** mobile as well.

## Glossary

- **Vault:** the user's Obsidian vault on this device.
- **Repo:** the GitHub repository the vault is connected to.
- **Base:** the version of a file that the vault and the repo last agreed on. A
  three-way merge needs it.
- **Conflict:** a file where the vault and the repo both changed the same lines
  since the base. The plugin doesn't resolve these; the user merges them by hand.

## Decisions

### 1. The whole vault maps to the repo root

Every vault file maps to the same path in the repo. Nothing in the vault is
remapped or prefixed.

- `.obsidian/` (settings, themes, plugins) is **not** synced. *(This is the
  recommended default, assumed because it wasn't answered. Revisit if needed.)*
- More broadly, **no hidden file or folder** (any path segment starting with
  `.`) is synced, nor is the vault's config folder if it was renamed. Obsidian's
  vault API doesn't show hidden files, so syncing them would make the plugin
  think they had been deleted. Hidden files already in the repo (such as
  `.gitignore` or `.github/`) are left untouched by Push.
- The user can list more paths to ignore in the settings.

### 2. Sign-in is a pasted personal access token

The user creates a fine-grained personal access token on GitHub, limited to the
one repo with read/write access to its contents, and pastes it into the plugin's
settings.

- It's stored in Obsidian's secret storage (`app.secretStorage`, Obsidian
  1.11.4+), not in the plugin's plain-text data file. The settings only keep the
  secret's ID. *(Changed during the build: the original plan was plain-text
  plugin data with a warning. This API turned out to exist and is the better
  choice.)*
- There's no server or OAuth app, so it works the same way on mobile (v2).
- A "Sign in with GitHub" button (device flow) could come later.

### 3. The base is one commit ID, stored only on the device

Each device stores the ID of the last commit it synced to (its **sync point**)
in its own plugin data. Every file's base is rebuilt from that commit on GitHub
when a merge needs it.

- The base belongs to each device, not to the repo: two devices can have
  different sync points. That's why nothing is stored in the repo.
- To spot local edits, the plugin computes GitHub's content ID for each file
  on disk and compares it with the one in the sync point's commit. It keeps no
  copies of files.
- **No sync point and an empty vault** (new device): Pull just downloads
  everything.
- **No sync point and notes already in the vault** (record lost): files that
  match the repo exactly count as synced. Every file that differs is reported
  as a conflict, and neither side is changed.
- Considered and rejected: a pointer per device on GitHub (clutters the branch
  list and needs device names), and a shared record file in the repo (wrong with
  more than one device).

### 4. Only `.md` and `.txt` are merged line by line

- **Text files** (`.md`, `.txt`) get a three-way merge against the base.
- **Every other file** (images, PDFs, attachments, `.canvas`) is compared as a
  whole. If only one side changed it, that side wins. If both sides changed it,
  it's a conflict: the vault's copy is kept and the file is reported.
- `.canvas` is handled as a whole file because a line-by-line merge can produce
  a broken file that Obsidian can't open.
- Files over 100 MB (GitHub's API limit) are skipped and reported.
- The list of merged file types is fixed in v1. A setting to change it could
  come later.

### 5. Push refuses if GitHub has moved on

If the repo's branch has moved past this device's sync point, Push stops with
"GitHub has newer changes. Pull first, then Push." Push only uploads and Pull
only downloads and merges.

- Push uploads all changed files as **one commit**.
- The branch only moves forward from the commit Push started on. If someone
  pushes in between, Push fails cleanly and never overwrites their work.
- A combined Sync button (Pull, then Push) could come later.

### 6. A conflict leaves a conflict copy beside the note, and Push is blocked

When Pull finds a conflict in `note.md`:

- `note.md` is left exactly as it is in the vault.
- GitHub's version is saved beside it as `note (conflict from GitHub).md`.
- The sync point still moves forward to GitHub's latest commit.

While any **conflict copy** exists in the vault, Push refuses and lists them.
Conflict copies are never uploaded.

**Resolving:** the user merges by hand, however they like, then deletes the
conflict copy. Deleting the copy *is* the resolution, and the plugin doesn't
check how it was done. If the copy is deleted without merging, the next Push
uploads the vault's version, and GitHub's version is still in the repo's commit
history.

- This works the same for binary files and for text.
- Considered and rejected: conflict markers written into the note (they edit
  the note and don't work for binary files), and a hidden conflict list with a
  "Mark resolved" command (extra state and nothing visible in the vault). Also
  rejected for now: a warning on Push when a conflicted file looks unmerged.
- The conflict copy's name is assumed to be `<name> (conflict from GitHub).<ext>`.

### 7. Deletes sync, and an edit beats a delete

| Vault | GitHub | Outcome |
|---|---|---|
| deleted | unchanged | Push deletes it on GitHub. Pull leaves it deleted. |
| unchanged | deleted | Pull deletes it from the vault. |
| deleted | edited | Pull restores GitHub's version into the vault and reports it. |
| edited | deleted | Pull keeps the vault's version and reports it. The next Push puts it back on GitHub. |

- A rename is a delete plus an add. If one side renames a file while the other
  edits it, both files end up in the vault and the user tidies up by hand.
  Proper rename detection could come later.
- Push never meets the mixed cases, because it refuses whenever GitHub has
  moved on (decision 5).

### 8. Only the repo's default branch is synced

The plugin syncs with whatever branch GitHub marks as the repo's default, and
there's no setting to change it in v1.

- In an empty repo with no commits yet, the first Push creates the initial
  commit on the default branch (`main`).
- If the default branch is changed on GitHub, the sync point no longer belongs
  to that branch. That's handled like a lost sync record (decision 3).
- A setting to sync another branch could come later.

### 9. Results appear as a notice, a report note and a status bar item

- **Notice:** after each Pull or Push, a short pop-up such as "Pulled: 12
  updated, 1 deleted, 2 conflicts. See sync report." that disappears on its own.
- **Report note:** `GitHub sync report.md`, overwritten after every Pull or Push.
  It lists affected files as clickable links, grouped into updated, deleted,
  conflicts (each with a link to its conflict copy), kept because edited on the
  other side, and skipped (too large or failed). The report is never uploaded.
- **Status bar (desktop only):** shows the last sync time and the number of open
  conflicts, as in "⚠ 2 conflicts".

### 10. The repo is picked from a dropdown of repos the token can reach

After the token is pasted, the settings screen asks GitHub which repos it can
access and lists them in a dropdown. If there's only one (the normal case for a
fine-grained token limited to one repo), it's picked automatically. A bad or
expired token shows an error right there in the settings.

- Changing the repo clears the sync point (decision 3).
- Creating a new repo from the plugin could come later. It needs broader token
  permissions.

### 11. Pull and Push are started by hand: ribbon icons and commands

- Pull and Push each get a ribbon icon and a command-palette command
  ("GitHub Vault Sync: Pull", "GitHub Vault Sync: Push"; Obsidian adds the plugin-name prefix itself). The commands can have hotkeys.
- Nothing runs automatically.
- While one is running, both are disabled.
- Push's commit message is `Vault update: <n> files (<device>, <YYYY-MM-DD HH:mm>)`.
  The device name comes from a setting (default "This device"), not from the
  computer's name: reading the computer's name needs Node, which would make the
  plugin desktop-only (see decision 12).

### 12. Name and ID: "GitHub Vault Sync", `github-vault-sync`

- The manifest `id` is `github-vault-sync`, and it can never change once
  published. Before submitting, check that the id and name aren't already in
  `obsidianmd/obsidian-releases/community-plugins.json`.
- v1 uses no Node or Electron APIs. It ships with `isDesktopOnly: true` only
  because it hasn't been tested on mobile. v2 means testing on a phone and
  switching that flag to `false`.
- Publishing steps are in `PUBLISHING.md`.

## Implementation notes (not user decisions)

- Use only GitHub's REST API through Obsidian's `requestUrl`. Don't use the git
  command or Node's `fs`/`child_process`, so v2 can run on mobile without a
  rewrite.
- Read through the Git Data API: get the branch's commit, then its tree
  (recursive) for all paths and content IDs, then blobs only for the files a
  merge needs.
- Write through the Git Data API: create blobs, build a tree on top of the sync
  point's tree, create a commit, then update the branch with `force: false`.
  That's one commit, and it fails cleanly if the branch moved.
- To detect local changes, compute the git blob SHA-1 (`"blob <len>\0" + bytes`)
  of each vault file and compare it with the content ID in the sync point's tree.
- Use a small, well-tested three-way merge library (for example `node-diff3`)
  for `.md`/`.txt`. Normalize line endings before comparing.
- Never synced: hidden paths (`.obsidian/`, `.trash/`, `.git/`, ...), the
  config folder, `GitHub sync report.md`, `* (conflict from GitHub).*`, and any
  paths the user lists to ignore.
- Deletes during Pull go through `fileManager.trashFile`, so they follow the
  user's "Deleted files" setting and can be recovered.
- In an empty repo, the first file is uploaded through the Contents API (the Git
  Data API only works once a repo has a commit), and the rest go on top of it.
  So the very first Push makes two commits.
- If the sync point is no longer in the branch's history (history rewritten or
  default branch changed), Pull treats it as a lost sync record.
- Code layout: `src/core/` holds the sync rules and has no Obsidian imports, so
  it's tested against a fake GitHub (`tests/fakes.ts`). `src/main.ts`,
  `src/settings.ts` and `src/obsidianIO.ts` are the Obsidian glue.

## Open questions

- None right now.
