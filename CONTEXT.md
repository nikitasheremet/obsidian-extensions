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
- The user can list more paths to ignore in the settings.

## Open questions

- How the user signs in to GitHub
- Where the base is stored
- Which files count as text (and can be merged), and how binary files are handled
- What Push does when the repo has moved on since the last Pull
- Which branch to sync, and whether it's always the default branch
- How conflicts are reported
- How deletes and renames are handled
