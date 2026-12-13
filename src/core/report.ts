// Turns a SyncReport into the short notice text and the report note (decision 9).

import { SyncReport } from "./sync";

export function noticeText(report: SyncReport): string {
	const verb = report.kind === "pull" ? "Pull" : "Push";
	if (report.outcome === "blocked") {
		const copies = report.blockingCopies.length;
		return copies > 0
			? `${verb} stopped: ${plural(copies, "conflict")} to resolve first. See sync report.`
			: `${verb} stopped: ${report.message ?? ""}`;
	}
	if (report.outcome !== "done") return report.message ?? `${verb} finished.`;

	const parts: string[] = [];
	if (report.updated.length) parts.push(`${report.updated.length} ${report.kind === "pull" ? "updated" : "uploaded"}`);
	if (report.deleted.length) parts.push(`${report.deleted.length} deleted`);
	if (report.conflicts.length) parts.push(plural(report.conflicts.length, "conflict"));
	if (report.keptEdited.length) parts.push(`${report.keptEdited.length} kept`);
	if (report.skipped.length) parts.push(`${report.skipped.length} skipped`);
	const summary = parts.length ? parts.join(", ") : "no file changes";
	return `${report.kind === "pull" ? "Pulled" : "Pushed"}: ${summary}. See sync report.`;
}

export function reportMarkdown(report: SyncReport, when: Date): string {
	const title = report.kind === "pull" ? "Pull" : "Push";
	const lines: string[] = [
		`# GitHub sync report`,
		"",
		`Last run: **${title}** at ${when.toLocaleString()}.`,
		"",
		"This note is rewritten after every Pull or Push and is never uploaded to GitHub.",
		"",
	];

	if (report.message) lines.push(`> ${report.message}`, "");

	if (report.blockingCopies.length) {
		section(lines, "Conflicts to resolve before pushing", report.blockingCopies.map((p) => link(p)));
	}
	if (report.conflicts.length) {
		lines.push(
			"## Conflicts",
			"",
			"Both the vault and GitHub changed these files. Your copy wasn't touched. GitHub's version was saved beside it. " +
				"Merge them by hand, then delete the conflict copy. Push is blocked until every conflict copy is gone.",
			"",
			...report.conflicts.map((c) => `- ${link(c.path)}: GitHub's version is in ${link(c.copy)}`),
			"",
		);
	}
	section(
		lines,
		report.kind === "pull" ? "Updated from GitHub" : "Uploaded to GitHub",
		report.updated.map((u) => `${link(u.path)}${u.merged ? " (merged with your changes)" : ""}`),
	);
	section(
		lines,
		report.kind === "pull" ? "Deleted (deleted on GitHub)" : "Deleted on GitHub",
		report.deleted.map((p) => `\`${p}\``),
	);
	section(
		lines,
		"Kept because it was edited on the other side",
		report.keptEdited.map((k) => `${link(k.path)}: ${k.reason}`),
	);
	section(
		lines,
		"Skipped",
		report.skipped.map((s) => `\`${s.path}\`: ${s.reason}`),
	);

	if (report.commit) lines.push(`Commit: \`${report.commit.slice(0, 7)}\``, "");
	return lines.join("\n");
}

function section(lines: string[], heading: string, items: string[]) {
	if (items.length === 0) return;
	lines.push(`## ${heading}`, "", ...items.map((i) => (i.startsWith("- ") ? i : `- ${i}`)), "");
}

function link(path: string): string {
	// Wikilinks can't contain these characters; fall back to plain code text.
	if (/[[\]|#^]/.test(path)) return `\`${path}\``;
	return `[[${path}]]`;
}

function plural(n: number, word: string): string {
	return `${n} ${word}${n === 1 ? "" : "s"}`;
}
