// Which paths are synced, which are merged as text, and conflict copy naming.

export const REPORT_PATH = "GitHub sync report.md";
export const CONFLICT_SUFFIX = " (conflict from GitHub)";
export const MAX_FILE_BYTES = 100 * 1024 * 1024;

const TEXT_EXTENSIONS = new Set(["md", "txt"]);

/** Paths that look like `name (conflict from GitHub).ext` or `name (conflict from GitHub)`. */
export function isConflictCopy(path: string): boolean {
	const name = basename(path);
	const dot = name.lastIndexOf(".");
	const stem = dot > 0 ? name.slice(0, dot) : name;
	return stem.endsWith(CONFLICT_SUFFIX);
}

/** `folder/note.md` -> `folder/note (conflict from GitHub).md` */
export function conflictCopyPath(path: string): string {
	const slash = path.lastIndexOf("/");
	const dir = path.slice(0, slash + 1);
	const name = path.slice(slash + 1);
	const dot = name.lastIndexOf(".");
	if (dot <= 0) return `${dir}${name}${CONFLICT_SUFFIX}`;
	return `${dir}${name.slice(0, dot)}${CONFLICT_SUFFIX}${name.slice(dot)}`;
}

export function isMergeableText(path: string): boolean {
	const name = basename(path);
	const dot = name.lastIndexOf(".");
	return dot > 0 && TEXT_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/** Turns the user's ignore list (one path per line) into clean prefixes. */
export function parseIgnoreList(text: string): string[] {
	return text
		.split("\n")
		.map((line) => line.trim().replace(/^\/+/, "").replace(/\/+$/, ""))
		.filter((line) => line.length > 0 && !line.startsWith("#"));
}

/**
 * True for paths that are never synced:
 * - anything inside a hidden folder or a hidden file (e.g. `.obsidian/`, `.trash/`, `.gitignore`),
 *   which Obsidian's vault doesn't show either;
 * - the vault's config folder, if it was renamed to something not starting with a dot;
 * - the sync report and conflict copies;
 * - anything the user listed, matched as an exact file or a folder prefix.
 */
export function isIgnored(path: string, configDir: string, userIgnores: string[]): boolean {
	if (path.split("/").some((part) => part.startsWith("."))) return true;
	if (path === configDir || path.startsWith(configDir + "/")) return true;
	if (path === REPORT_PATH || isConflictCopy(path)) return true;
	return userIgnores.some((ignore) => path === ignore || path.startsWith(ignore + "/"));
}

function basename(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1);
}
