// Pull and Push. The rules here are the ones written down in CONTEXT.md.
// Nothing in this file touches Obsidian directly, so it can be tested with a
// fake vault and a fake GitHub.

import { GitHubClient, TreeChange, TreeEntry } from "./github";
import { gitBlobSha } from "./hash";
import { mergeText } from "./merge";
import { MAX_FILE_BYTES, conflictCopyPath, isConflictCopy, isIgnored, isMergeableText } from "./paths";

export interface VaultFile {
	path: string;
	size: number;
}

/** What the sync engine needs from the vault. */
export interface VaultIO {
	/** Every file in the vault (the engine filters out ignored ones). */
	listFiles(): Promise<VaultFile[]>;
	read(path: string): Promise<Uint8Array>;
	/** Creates or overwrites a file, creating parent folders as needed. */
	write(path: string, data: Uint8Array): Promise<void>;
	remove(path: string): Promise<void>;
}

/** The last commit this device synced to (decision 3). */
export interface SyncPoint {
	repo: string;
	branch: string;
	commit: string;
}

export interface SyncOptions {
	github: GitHubClient;
	vault: VaultIO;
	repo: string;
	configDir: string;
	ignores: string[];
	syncPoint: SyncPoint | null;
	deviceName: string;
	now?: Date;
}

export type SyncOutcome = "done" | "up-to-date" | "nothing-to-push" | "blocked";

export interface SyncReport {
	kind: "pull" | "push";
	outcome: SyncOutcome;
	/** Why a Pull or Push was blocked, or a note for "up-to-date". */
	message?: string;
	updated: { path: string; merged?: boolean }[];
	deleted: string[];
	conflicts: { path: string; copy: string }[];
	keptEdited: { path: string; reason: string }[];
	skipped: { path: string; reason: string }[];
	/** Conflict copies that blocked a Push. */
	blockingCopies: string[];
	/** The sync point to save afterwards (unchanged if nothing moved). */
	syncPoint: SyncPoint | null;
	commit?: string;
}

const CONCURRENCY = 6;

export async function pull(opts: SyncOptions): Promise<SyncReport> {
	const report = emptyReport("pull", opts.syncPoint);
	const { github, vault, repo } = opts;
	const { defaultBranch: branch } = await github.getRepo(repo);
	const head = await github.getBranchHead(repo, branch);
	if (!head) {
		report.outcome = "up-to-date";
		report.message = "The repo is empty, so there's nothing to pull.";
		return report;
	}

	const sp = opts.syncPoint;
	let baseCommit: string | null = null;
	if (sp && sp.repo === repo && sp.branch === branch) {
		if (sp.commit === head) {
			report.outcome = "up-to-date";
			report.message = "Already up to date with GitHub.";
			return report;
		}
		const status = await github.compare(repo, sp.commit, head);
		// Only a sync point that GitHub's branch grew from is a usable base.
		// Anything else (history rewritten, default branch changed) is treated like a
		// lost sync record.
		if (status === "ahead") baseCommit = sp.commit;
	}

	const keep = (e: { path: string }) => !isIgnored(e.path, opts.configDir, opts.ignores);
	const baseFiles = baseCommit ? toMap((await treeOf(github, repo, baseCommit)).filter(keep)) : new Map();
	const remoteFiles = toMap((await treeOf(github, repo, head)).filter(keep));
	const localFiles = new Map((await vault.listFiles()).filter(keep).map((f) => [f.path, f]));

	const paths = [...new Set([...baseFiles.keys(), ...remoteFiles.keys()])].sort();
	await forEachLimit(paths, CONCURRENCY, async (path) => {
		const b = baseFiles.get(path)?.sha;
		const remote = remoteFiles.get(path);
		const r = remote?.sha;
		if (r === b) return; // GitHub didn't change it; any vault edit waits for Push.

		const localBytes = localFiles.has(path) ? await vault.read(path) : undefined;
		const l = localBytes ? await gitBlobSha(localBytes) : undefined;
		if (l === r) return; // Already identical.

		if (l === b) {
			// Only GitHub changed it: take GitHub's version.
			if (r === undefined) {
				await vault.remove(path);
				report.deleted.push(path);
			} else {
				await vault.write(path, await github.getBlob(repo, r));
				report.updated.push({ path });
			}
			return;
		}

		// Both sides changed it.
		if (r === undefined) {
			report.keptEdited.push({
				path,
				reason: "Deleted on GitHub but edited in the vault. Kept the vault's copy; the next Push puts it back on GitHub.",
			});
			return;
		}
		const remoteBytes = await github.getBlob(repo, r);
		if (l === undefined) {
			await vault.write(path, remoteBytes);
			report.keptEdited.push({
				path,
				reason: "Deleted in the vault but edited on GitHub. Restored GitHub's version.",
			});
			return;
		}
		if (b !== undefined && isMergeableText(path) && localBytes) {
			const merged = tryMerge(await github.getBlob(repo, b), localBytes, remoteBytes);
			if (merged) {
				await vault.write(path, merged);
				report.updated.push({ path, merged: true });
				return;
			}
		}
		const copy = conflictCopyPath(path);
		await vault.write(copy, remoteBytes);
		report.conflicts.push({ path, copy });
	});

	report.outcome = "done";
	report.syncPoint = { repo, branch, commit: head };
	sortReport(report);
	return report;
}

export async function push(opts: SyncOptions): Promise<SyncReport> {
	const report = emptyReport("push", opts.syncPoint);
	const { github, vault, repo } = opts;

	const allFiles = await vault.listFiles();
	report.blockingCopies = allFiles.map((f) => f.path).filter(isConflictCopy).sort();
	if (report.blockingCopies.length > 0) {
		report.outcome = "blocked";
		report.message =
			"Some conflicts aren't resolved yet. Merge each file by hand, delete its conflict copy, then Push again.";
		return report;
	}

	const { defaultBranch: branch } = await github.getRepo(repo);
	const head = await github.getBranchHead(repo, branch);
	const sp = opts.syncPoint;
	if (head) {
		if (!sp || sp.repo !== repo || sp.branch !== branch) {
			report.outcome = "blocked";
			report.message = "This device hasn't synced with this repo yet. Pull first, then Push.";
			return report;
		}
		if (sp.commit !== head) {
			report.outcome = "blocked";
			report.message = "GitHub has newer changes. Pull first, then Push.";
			return report;
		}
	}

	const keep = (e: { path: string }) => !isIgnored(e.path, opts.configDir, opts.ignores);
	const baseTree = head ? await github.getCommitTree(repo, head) : null;
	const baseFiles = baseTree ? toMap((await github.getTreeFiles(repo, baseTree)).filter(keep)) : new Map();
	const localFiles = allFiles.filter(keep).sort((a, b) => a.path.localeCompare(b.path));

	// Work out what changed since the sync point.
	const changed: { path: string; bytes: Uint8Array; mode: string }[] = [];
	await forEachLimit(localFiles, CONCURRENCY, async (file) => {
		if (file.size > MAX_FILE_BYTES) {
			report.skipped.push({ path: file.path, reason: "Larger than 100 MB, GitHub's limit." });
			return;
		}
		const bytes = await vault.read(file.path);
		const base = baseFiles.get(file.path);
		if (base && base.sha === (await gitBlobSha(bytes))) return;
		changed.push({ path: file.path, bytes, mode: base?.mode ?? "100644" });
	});
	const localPaths = new Set(localFiles.map((f) => f.path));
	const deleted = [...baseFiles.values()].filter((e) => !localPaths.has(e.path));
	changed.sort((a, b) => a.path.localeCompare(b.path));

	if (changed.length === 0 && deleted.length === 0) {
		report.outcome = "nothing-to-push";
		report.message = "Nothing to push. The vault matches GitHub.";
		sortReport(report);
		return report;
	}

	const message = commitMessage(changed.length + deleted.length, opts.deviceName, opts.now ?? new Date());
	let parent = head;
	let parentTree = baseTree;
	const toUpload = [...changed];

	if (!parent) {
		// Empty repo: GitHub's Git Data API only works once the repo has a commit, so the
		// first file goes up through the Contents API, and the rest go on top of it.
		const first = toUpload.shift()!;
		parent = await github.createFirstFile(repo, branch, first.path, first.bytes, message);
		parentTree = await github.getCommitTree(repo, parent);
		report.updated.push({ path: first.path });
	}

	let commit = parent;
	if (toUpload.length > 0 || deleted.length > 0) {
		const changes: TreeChange[] = [];
		await forEachLimit(toUpload, CONCURRENCY, async (file) => {
			changes.push({ path: file.path, mode: file.mode, sha: await github.createBlob(repo, file.bytes) });
		});
		for (const entry of deleted) changes.push({ path: entry.path, mode: entry.mode, sha: null });
		changes.sort((a, b) => a.path.localeCompare(b.path));

		const tree = await github.createTree(repo, parentTree!, changes);
		commit = await github.createCommit(repo, message, tree, [parent]);
		if (!(await github.updateBranch(repo, branch, commit))) {
			report.outcome = "blocked";
			report.message = "GitHub has newer changes. Pull first, then Push.";
			report.updated = [];
			return report;
		}
		report.updated.push(...toUpload.map((f) => ({ path: f.path })));
		report.deleted.push(...deleted.map((e) => e.path));
	}

	report.outcome = "done";
	report.commit = commit;
	report.syncPoint = { repo, branch, commit };
	sortReport(report);
	return report;
}

export function commitMessage(fileCount: number, deviceName: string, now: Date): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
	const device = deviceName.trim() || "This device";
	return `Vault update: ${fileCount} ${fileCount === 1 ? "file" : "files"} (${device}, ${stamp})`;
}

function tryMerge(base: Uint8Array, local: Uint8Array, remote: Uint8Array): Uint8Array | null {
	const decoder = new TextDecoder("utf-8", { fatal: true });
	try {
		const result = mergeText(decoder.decode(base), decoder.decode(local), decoder.decode(remote));
		return result.clean ? new TextEncoder().encode(result.text) : null;
	} catch {
		return null; // Not valid UTF-8: handle it as a conflict instead.
	}
}

async function treeOf(github: GitHubClient, repo: string, commit: string): Promise<TreeEntry[]> {
	return github.getTreeFiles(repo, await github.getCommitTree(repo, commit));
}

function toMap(entries: TreeEntry[]): Map<string, TreeEntry> {
	return new Map(entries.map((e) => [e.path, e]));
}

function emptyReport(kind: SyncReport["kind"], syncPoint: SyncPoint | null): SyncReport {
	return {
		kind,
		outcome: "done",
		updated: [],
		deleted: [],
		conflicts: [],
		keptEdited: [],
		skipped: [],
		blockingCopies: [],
		syncPoint,
	};
}

function sortReport(report: SyncReport) {
	const byPath = (a: { path: string }, b: { path: string }) => a.path.localeCompare(b.path);
	report.updated.sort(byPath);
	report.deleted.sort();
	report.conflicts.sort(byPath);
	report.keptEdited.sort(byPath);
	report.skipped.sort(byPath);
}

async function forEachLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
	let next = 0;
	const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
		while (next < items.length) await fn(items[next++]);
	});
	await Promise.all(workers);
}
