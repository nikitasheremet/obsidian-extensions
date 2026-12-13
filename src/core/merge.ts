import { diff3Merge } from "node-diff3";

export type MergeResult = { clean: true; text: string } | { clean: false };

/**
 * Three-way line merge. Line endings are normalised to `\n` first, so a file that
 * only differs in CRLF vs LF doesn't produce a conflict. If the vault's copy used
 * CRLF, the merged text is written back with CRLF.
 */
export function mergeText(base: string, local: string, remote: string): MergeResult {
	const useCrlf = local.includes("\r\n");
	const norm = (s: string) => s.replace(/\r\n/g, "\n");
	const regions = diff3Merge(norm(local).split("\n"), norm(base).split("\n"), norm(remote).split("\n"), {
		excludeFalseConflicts: true,
	});
	const lines: string[] = [];
	for (const region of regions) {
		if (region.conflict) return { clean: false };
		lines.push(...region.ok);
	}
	const text = lines.join("\n");
	return { clean: true, text: useCrlf ? text.replace(/\n/g, "\r\n") : text };
}
