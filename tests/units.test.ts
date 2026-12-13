import { describe, expect, it } from "vitest";
import { base64ToBytes, bytesToBase64 } from "../src/core/base64";
import { gitBlobSha } from "../src/core/hash";
import { mergeText } from "../src/core/merge";
import { conflictCopyPath, isConflictCopy, isIgnored, isMergeableText, parseIgnoreList } from "../src/core/paths";
import { noticeText, reportMarkdown } from "../src/core/report";
import { commitMessage } from "../src/core/sync";

const enc = new TextEncoder();

describe("gitBlobSha", () => {
	it("matches git's own content IDs", async () => {
		expect(await gitBlobSha(new Uint8Array())).toBe("e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
		expect(await gitBlobSha(enc.encode("hello\n"))).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
	});
});

describe("base64", () => {
	it("round-trips binary data larger than one chunk", () => {
		const bytes = new Uint8Array(100_000).map((_, i) => (i * 7) % 256);
		expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
	});
	it("accepts GitHub's line-wrapped base64", () => {
		expect(new TextDecoder().decode(base64ToBytes("aGVs\nbG8="))).toBe("hello");
	});
});

describe("mergeText", () => {
	it("merges changes to different lines", () => {
		expect(mergeText("a\nb\nc\nd\n", "A\nb\nc\nd\n", "a\nb\nc\nD\n")).toEqual({ clean: true, text: "A\nb\nc\nD\n" });
	});
	it("reports a conflict for changes to the same line", () => {
		expect(mergeText("a\n", "b\n", "c\n")).toEqual({ clean: false });
	});
	it("accepts the same change made on both sides", () => {
		expect(mergeText("a\n", "b\n", "b\n")).toEqual({ clean: true, text: "b\n" });
	});
	it("ignores CRLF vs LF differences and keeps the vault's line endings", () => {
		expect(mergeText("a\nb\nc\n", "A\r\nb\r\nc\r\n", "a\nb\nC\n")).toEqual({ clean: true, text: "A\r\nb\r\nC\r\n" });
	});
});

describe("paths", () => {
	it("names conflict copies beside the original", () => {
		expect(conflictCopyPath("note.md")).toBe("note (conflict from GitHub).md");
		expect(conflictCopyPath("a/b/pic.png")).toBe("a/b/pic (conflict from GitHub).png");
		expect(conflictCopyPath("a.b/README")).toBe("a.b/README (conflict from GitHub)");
		expect(isConflictCopy("a/b/pic (conflict from GitHub).png")).toBe(true);
		expect(isConflictCopy("README (conflict from GitHub)")).toBe(true);
		expect(isConflictCopy("note.md")).toBe(false);
	});
	it("merges only .md and .txt", () => {
		expect(isMergeableText("a/Note.MD")).toBe(true);
		expect(isMergeableText("x.txt")).toBe(true);
		expect(isMergeableText("board.canvas")).toBe(false);
		expect(isMergeableText(".md")).toBe(false);
	});
	it("ignores hidden paths, the config dir, the report, conflict copies and user paths", () => {
		const ignores = parseIgnoreList("Private/\n  /Drafts  \n# comment\n\nsecret.md");
		expect(ignores).toEqual(["Private", "Drafts", "secret.md"]);
		for (const p of [".obsidian/app.json", "a/.hidden.md", "config/x.json", "GitHub sync report.md", "n (conflict from GitHub).md", "Private/x.md", "Drafts/y/z.md", "secret.md"]) {
			expect(isIgnored(p, "config", ignores), p).toBe(true);
		}
		for (const p of ["note.md", "PrivateNotes/x.md", "sub/secret.md", "configs/x.md"]) {
			expect(isIgnored(p, "config", ignores), p).toBe(false);
		}
	});
});

describe("report", () => {
	const base = {
		kind: "pull" as const,
		outcome: "done" as const,
		updated: [{ path: "a.md" }, { path: "b.md", merged: true }],
		deleted: ["old.md"],
		conflicts: [{ path: "n.md", copy: "n (conflict from GitHub).md" }],
		keptEdited: [],
		skipped: [],
		blockingCopies: [],
		syncPoint: null,
	};
	it("summarises a pull in one line", () => {
		expect(noticeText(base)).toBe("Pulled: 2 updated, 1 deleted, 1 conflict. See sync report.");
	});
	it("writes clickable links grouped by outcome", () => {
		const md = reportMarkdown(base, new Date(2026, 11, 13));
		expect(md).toContain("## Conflicts");
		expect(md).toContain("- [[n.md]]: GitHub's version is in [[n (conflict from GitHub).md]]");
		expect(md).toContain("- [[b.md]] (merged with your changes)");
		expect(md).toContain("- `old.md`");
	});
	it("explains a blocked push", () => {
		expect(noticeText({ ...base, kind: "push", outcome: "blocked", blockingCopies: ["x (conflict from GitHub).md"] })).toBe(
			"Push stopped: 1 conflict to resolve first. See sync report.",
		);
	});
});

describe("commitMessage", () => {
	it("uses the agreed format", () => {
		expect(commitMessage(1, "", new Date(2026, 0, 2, 3, 4))).toBe("Vault update: 1 file (This device, 2026-01-02 03:04)");
	});
});
