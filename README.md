# GitHub Vault Sync

Pull and push your Obsidian vault to a GitHub repository.

- **Pull** brings in GitHub's latest changes. When a note changed both in your vault and on GitHub, the
  changes are merged line by line. If the same lines changed on both sides, your note is left alone and
  GitHub's version is saved beside it as `note (conflict from GitHub).md` for you to merge by hand.
- **Push** uploads your changes as one commit. It refuses if GitHub has newer changes (Pull first) or if
  any conflict copies are still in the vault.

Nothing runs automatically. You choose when to pull and push.

## Setup

1. [Create a fine-grained personal access token](https://github.com/settings/personal-access-tokens/new) on
   GitHub:
   - **Repository access:** "Only select repositories", then pick your notes repo.
   - **Permissions:** under *Repository permissions*, set **Contents** to **Read and write**.
2. In Obsidian, open **Settings → GitHub Vault Sync**, and add the token under **Token**. It's stored in
   Obsidian's secret storage.
3. Pick the repository. If the token can only reach one repo, it's picked for you.
4. Click the **Pull** ribbon icon (or run **GitHub Vault Sync: Pull** from the command palette). If the
   repo is empty, click **Push** instead to upload your vault.

## How syncing works

- The whole vault maps to the root of the repo's default branch.
- **Never synced:** hidden files and folders (including `.obsidian/` and `.trash/`), the
  `GitHub sync report.md` note, conflict copies, and any paths you list under **Ignored paths**.
- **Merged line by line:** `.md` and `.txt` files. Every other file (images, PDFs, `.canvas`) is compared as
  a whole: whichever side changed it wins, and if both did, it's a conflict.
- **Deletes sync.** If one side deleted a file and the other edited it, the edited version is kept.
- **Resolving a conflict:** merge GitHub's changes from the conflict copy into your note however you like,
  then delete the conflict copy. Deleting the copy tells the plugin you're done. Push then uploads your note.
- After every Pull or Push, `GitHub sync report.md` lists what changed, with links to each file. The status
  bar shows the last sync and how many conflicts are open.
- Each device remembers only the last commit it synced to. If that's lost (for example after reinstalling),
  the next Pull reports every file that differs from GitHub as a conflict and doesn't overwrite anything.

## Limitations

- Desktop only for now. Mobile support is planned.
- Only the repo's default branch is synced.
- Files over 100 MB are skipped (GitHub's limit).
- Renames are treated as a delete plus an add.

## Network use and accounts

This plugin needs a GitHub account and a personal access token. It sends requests only to the GitHub API
(`api.github.com`), to read and write the repository you choose. Nothing else is sent anywhere: there's no
telemetry or analytics.

## Development

```bash
npm install
npm test          # unit and sync-scenario tests
npm run build     # type-check and bundle to main.js
npm run dev       # rebuild on change
```

To try it in a vault, copy `main.js` and `manifest.json` into
`<vault>/.obsidian/plugins/github-vault-sync/`, then enable the plugin under **Settings → Community plugins**.

Design decisions are recorded in [CONTEXT.md](CONTEXT.md). Release steps are in [PUBLISHING.md](PUBLISHING.md).

## License

MIT
