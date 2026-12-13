# Publishing to Obsidian's community plugins

> These steps were written from memory, because docs.obsidian.md couldn't be
> reached from the build environment. Check them against
> https://docs.obsidian.md/Plugins/Releasing/Submit+your+plugin and the Developer
> policies before submitting.

## Files the repo needs at its root

- `manifest.json`: `id`, `name`, `version`, `minAppVersion`, `description`,
  `author`, `authorUrl` (optional), `isDesktopOnly`.
  - The `id` must be unique and can't contain "obsidian". Once published it can
    never change.
  - The `name` must be unique and shouldn't contain "Obsidian".
  - The `description` should be short, end with a period, and not start with
    "This plugin".
- `versions.json`: maps each plugin version to its `minAppVersion`.
- `README.md`: what the plugin does and how to set it up. It also has to make
  the disclosures listed under "Policies that affect this plugin".
- `LICENSE` (this repo already has one).

## Each release

- A GitHub release whose tag is exactly the version, such as `1.0.0` (no `v`
  prefix), matching `manifest.json`.
- The release attaches `main.js`, `manifest.json` and, if it exists,
  `styles.css` as separate files.
- A GitHub Actions workflow can build the plugin and create the release when a
  tag is pushed.

## First submission (once only)

1. Open a pull request to `obsidianmd/obsidian-releases` that adds an entry to
   `community-plugins.json` (`id`, `name`, `author`, `description`, `repo`), and
   fill in the PR template's checklist.
2. An automated check validates the manifest and the release. Then someone on
   the Obsidian team reviews the code, which can take weeks.
3. Later updates aren't reviewed. Users get them when a new GitHub release is
   published.

## Policies that affect this plugin

- **Disclose in the README** that the plugin needs a GitHub account and makes
  network requests to `api.github.com`, and say why.
- Collect no telemetry or analytics, show no ads, and don't obfuscate the code.
  The plugin mustn't update itself.
- Explain that the token is stored in the plugin's data on the device, in plain
  text. Newer Obsidian versions may offer secure secret storage, so check before
  building settings.

## Code guidelines reviewers check

- Make network calls with `requestUrl`, not `fetch`.
- Use the Vault API (`app.vault`), not `app.vault.adapter`, wherever possible.
  Pass user-entered paths through `normalizePath`.
- Use `this.app`, never the global `app`. Register events, intervals and DOM
  handlers with `this.register*` so they're cleaned up on unload.
- Don't use `innerHTML`/`outerHTML`. Build the DOM with `createEl`/`createDiv`.
- Set no default hotkeys.
- Settings: use `setHeading()` for section headings, use sentence case, and
  don't include the word "settings" in the headings.
- Don't leave `console.log` noise in release builds.
- If any Node or Electron API is used, `isDesktopOnly` must be `true`.
  Regex lookbehind breaks on older iOS.
- Start from `obsidianmd/obsidian-sample-plugin` (TypeScript and esbuild), which
  gives the expected structure.
