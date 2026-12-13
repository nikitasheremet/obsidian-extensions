import { beforeEach, describe, expect, it } from "vitest";
import { GitHubClient } from "../src/core/github";
import { SyncPoint, SyncReport, pull, push } from "../src/core/sync";
import { FakeGitHub, MemoryVault } from "./fakes";

/** One device: a vault plus the sync point it remembers between runs. */
class Device {
	syncPoint: SyncPoint | null = null;
	constructor(
		readonly gh: FakeGitHub,
		readonly vault: MemoryVault,
		readonly ignores: string[] = [],
	) {}
	private opts() {
		return {
			github: new GitHubClient(this.gh.http, "token"),
			vault: this.vault,
			repo: this.gh.repo,
			configDir: ".obsidian",
			ignores: this.ignores,
			syncPoint: this.syncPoint,
			deviceName: "laptop",
			now: new Date(2026, 11, 13, 14, 2),
		};
	}
	async pull(): Promise<SyncReport> {
		const report = await pull(this.opts());
		this.syncPoint = report.syncPoint;
		return report;
	}
	async push(): Promise<SyncReport> {
		const report = await push(this.opts());
		this.syncPoint = report.syncPoint;
		return report;
	}
}

let gh: FakeGitHub;
beforeEach(() => {
	gh = new FakeGitHub();
});

/** A device that has already pulled `files` from GitHub. */
async function syncedDevice(files: Record<string, string>): Promise<Device> {
	await gh.commitFiles(files, "initial");
	const device = new Device(gh, new MemoryVault());
	await device.pull();
	return device;
}

describe("pull", () => {
	it("downloads everything into an empty vault (new device)", async () => {
		await gh.commitFiles({ "a.md": "A\n", "folder/b.md": "B\n" });
		const device = new Device(gh, new MemoryVault());
		const report = await device.pull();
		expect(device.vault.text()).toEqual({ "a.md": "A\n", "folder/b.md": "B\n" });
		expect(report.updated.map((u) => u.path)).toEqual(["a.md", "folder/b.md"]);
		expect(device.syncPoint?.commit).toBe(gh.head());
	});

	it("reports an empty repo and doesn't set a sync point", async () => {
		const device = new Device(gh, new MemoryVault({ "a.md": "A" }));
		const report = await device.pull();
		expect(report.outcome).toBe("up-to-date");
		expect(device.syncPoint).toBeNull();
	});

	it("is up to date when GitHub hasn't moved", async () => {
		const device = await syncedDevice({ "a.md": "A\n" });
		expect((await device.pull()).outcome).toBe("up-to-date");
	});

	it("takes GitHub's change when only GitHub changed a file", async () => {
		const device = await syncedDevice({ "a.md": "one\n" });
		await gh.commitFiles({ "a.md": "two\n", "new.md": "new\n" });
		await device.pull();
		expect(device.vault.text()).toEqual({ "a.md": "two\n", "new.md": "new\n" });
	});

	it("leaves a vault-only edit alone for Push to upload", async () => {
		const device = await syncedDevice({ "a.md": "one\n", "b.md": "b\n" });
		device.vault.set("a.md", "mine\n");
		await gh.commitFiles({ "b.md": "b2\n" });
		await device.pull();
		expect(device.vault.get("a.md")).toBe("mine\n");
		expect(device.vault.get("b.md")).toBe("b2\n");
	});

	it("merges a .md file changed on both sides in different places", async () => {
		const device = await syncedDevice({ "a.md": "line 1\nline 2\nline 3\nline 4\nline 5\n" });
		device.vault.set("a.md", "line 1 (vault)\nline 2\nline 3\nline 4\nline 5\n");
		await gh.commitFiles({ "a.md": "line 1\nline 2\nline 3\nline 4\nline 5 (github)\n" });
		const report = await device.pull();
		expect(device.vault.get("a.md")).toBe("line 1 (vault)\nline 2\nline 3\nline 4\nline 5 (github)\n");
		expect(report.updated).toEqual([{ path: "a.md", merged: true }]);
		expect(report.conflicts).toEqual([]);
	});

	it("leaves the note alone and writes a conflict copy when the same lines changed", async () => {
		const device = await syncedDevice({ "note.md": "Buy milk\n" });
		device.vault.set("note.md", "Buy milk and eggs\n");
		await gh.commitFiles({ "note.md": "Buy oat milk\n" });
		const report = await device.pull();
		expect(device.vault.get("note.md")).toBe("Buy milk and eggs\n");
		expect(device.vault.get("note (conflict from GitHub).md")).toBe("Buy oat milk\n");
		expect(report.conflicts).toEqual([{ path: "note.md", copy: "note (conflict from GitHub).md" }]);
		// The sync point still moves forward (decision 6).
		expect(device.syncPoint?.commit).toBe(gh.head());
	});

	it("treats non-text files changed on both sides as conflicts, even .canvas", async () => {
		const device = await syncedDevice({ "board.canvas": '{"nodes":[1]}' });
		device.vault.set("board.canvas", '{"nodes":[1,2]}');
		await gh.commitFiles({ "board.canvas": '{"nodes":[1,3]}' });
		const report = await device.pull();
		expect(report.conflicts.map((c) => c.copy)).toEqual(["board (conflict from GitHub).canvas"]);
		expect(device.vault.get("board.canvas")).toBe('{"nodes":[1,2]}');
	});

	it("takes a non-text file from whichever side changed it", async () => {
		const device = await syncedDevice({ "img.png": "old" });
		await gh.commitFiles({ "img.png": "new" });
		await device.pull();
		expect(device.vault.get("img.png")).toBe("new");
	});

	it("deletes from the vault what GitHub deleted", async () => {
		const device = await syncedDevice({ "a.md": "A", "b.md": "B" });
		await gh.commitFiles({ "a.md": null });
		const report = await device.pull();
		expect(device.vault.text()).toEqual({ "b.md": "B" });
		expect(report.deleted).toEqual(["a.md"]);
	});

	it("keeps a vault edit when GitHub deleted the file", async () => {
		const device = await syncedDevice({ "a.md": "A" });
		device.vault.set("a.md", "edited");
		await gh.commitFiles({ "a.md": null });
		const report = await device.pull();
		expect(device.vault.get("a.md")).toBe("edited");
		expect(report.keptEdited.map((k) => k.path)).toEqual(["a.md"]);
		// ...and the next Push puts it back.
		await device.push();
		expect(gh.files()).toEqual({ "a.md": "edited" });
	});

	it("restores GitHub's edit when the vault deleted the file", async () => {
		const device = await syncedDevice({ "a.md": "A" });
		device.vault.files.delete("a.md");
		await gh.commitFiles({ "a.md": "edited on GitHub" });
		const report = await device.pull();
		expect(device.vault.get("a.md")).toBe("edited on GitHub");
		expect(report.keptEdited.map((k) => k.path)).toEqual(["a.md"]);
	});

	it("with no sync point, reports every differing file as a conflict and changes nothing else", async () => {
		await gh.commitFiles({ "same.md": "same", "differs.md": "github", "remote-only.md": "r" });
		const device = new Device(gh, new MemoryVault({ "same.md": "same", "differs.md": "vault", "local-only.md": "l" }));
		const report = await device.pull();
		expect(report.conflicts.map((c) => c.path)).toEqual(["differs.md"]);
		expect(device.vault.text()).toEqual({
			"differs (conflict from GitHub).md": "github",
			"differs.md": "vault",
			"local-only.md": "l",
			"remote-only.md": "r",
			"same.md": "same",
		});
	});

	it("treats a sync point that's no longer in the branch's history like a lost record", async () => {
		const device = await syncedDevice({ "a.md": "base\n" });
		// History rewritten: a new root commit that doesn't descend from the sync point.
		// With the stale sync point as base, the unchanged vault copy would be silently
		// overwritten; without a base it must be reported as a conflict instead.
		gh.refs.clear();
		await gh.commitFiles({ "a.md": "rewritten\n" });
		const report = await device.pull();
		expect(report.conflicts.map((c) => c.path)).toEqual(["a.md"]);
		expect(device.vault.get("a.md")).toBe("base\n");
	});

	it("never syncs hidden files, the config folder, the report or user-ignored paths", async () => {
		await gh.commitFiles({
			".gitignore": "x",
			".obsidian/app.json": "{}",
			"GitHub sync report.md": "old report",
			"Private/secret.md": "s",
			"public.md": "p",
		});
		const device = new Device(gh, new MemoryVault(), ["Private"]);
		await device.pull();
		expect(device.vault.text()).toEqual({ "public.md": "p" });
	});
});

describe("push", () => {
	it("uploads vault changes and deletions as one commit", async () => {
		const device = await syncedDevice({ "a.md": "A", "b.md": "B", "c.md": "C" });
		device.vault.set("a.md", "A2");
		device.vault.set("new/d.md", "D");
		device.vault.files.delete("b.md");
		const before = gh.commits.size;
		const report = await device.push();
		expect(report.outcome).toBe("done");
		expect(gh.files()).toEqual({ "a.md": "A2", "c.md": "C", "new/d.md": "D" });
		expect(gh.commits.size).toBe(before + 1);
		expect(gh.commits.get(gh.head()!)!.message).toBe("Vault update: 3 files (laptop, 2026-12-13 14:02)");
		expect(device.syncPoint?.commit).toBe(gh.head());
		expect(report.updated.map((u) => u.path)).toEqual(["a.md", "new/d.md"]);
		expect(report.deleted).toEqual(["b.md"]);
	});

	it("says there's nothing to push when the vault matches", async () => {
		const device = await syncedDevice({ "a.md": "A" });
		expect((await device.push()).outcome).toBe("nothing-to-push");
	});

	it("refuses when GitHub has newer changes", async () => {
		const device = await syncedDevice({ "a.md": "A" });
		device.vault.set("a.md", "mine");
		await gh.commitFiles({ "b.md": "theirs" });
		const report = await device.push();
		expect(report.outcome).toBe("blocked");
		expect(report.message).toBe("GitHub has newer changes. Pull first, then Push.");
		expect(gh.files()).toEqual({ "a.md": "A", "b.md": "theirs" });
	});

	it("refuses when someone pushes between the check and the upload, without overwriting", async () => {
		const device = await syncedDevice({ "a.md": "A" });
		device.vault.set("a.md", "mine");
		gh.beforeRefUpdate = async () => {
			gh.beforeRefUpdate = undefined;
			await gh.commitFiles({ "a.md": "theirs" });
		};
		const before = device.syncPoint;
		const report = await device.push();
		expect(report.outcome).toBe("blocked");
		expect(gh.files()).toEqual({ "a.md": "theirs" });
		expect(device.syncPoint).toEqual(before);
	});

	it("refuses while any conflict copy exists, and works once it's deleted", async () => {
		const device = await syncedDevice({ "note.md": "Buy milk\n" });
		device.vault.set("note.md", "Buy milk and eggs\n");
		await gh.commitFiles({ "note.md": "Buy oat milk\n" });
		await device.pull();

		const blocked = await device.push();
		expect(blocked.outcome).toBe("blocked");
		expect(blocked.blockingCopies).toEqual(["note (conflict from GitHub).md"]);

		device.vault.set("note.md", "Buy oat milk and eggs\n");
		device.vault.files.delete("note (conflict from GitHub).md");
		expect((await device.push()).outcome).toBe("done");
		expect(gh.files()).toEqual({ "note.md": "Buy oat milk and eggs\n" });
	});

	it("refuses before this device has ever pulled from a non-empty repo", async () => {
		await gh.commitFiles({ "a.md": "A" });
		const device = new Device(gh, new MemoryVault({ "a.md": "mine" }));
		const report = await device.push();
		expect(report.outcome).toBe("blocked");
		expect(report.message).toContain("Pull first");
	});

	it("creates the first commit in an empty repo", async () => {
		const device = new Device(gh, new MemoryVault({ "a.md": "A", "b/c.md": "C", ".obsidian/app.json": "{}" }));
		const report = await device.push();
		expect(report.outcome).toBe("done");
		expect(gh.files()).toEqual({ "a.md": "A", "b/c.md": "C" });
		expect(device.syncPoint?.commit).toBe(gh.head());
		expect((await device.pull()).outcome).toBe("up-to-date");
	});

	it("keeps files in the repo that this device ignores", async () => {
		await gh.commitFiles({ ".gitignore": "x", "Private/p.md": "p", "a.md": "A" });
		const device = new Device(gh, new MemoryVault(), ["Private"]);
		await device.pull();
		device.vault.set("a.md", "A2");
		await device.push();
		expect(gh.files()).toEqual({ ".gitignore": "x", "Private/p.md": "p", "a.md": "A2" });
	});
});

describe("two devices", () => {
	it("syncs edits from one device to the other through GitHub", async () => {
		await gh.commitFiles({ "a.md": "one\ntwo\nthree\n" });
		const laptop = new Device(gh, new MemoryVault());
		const phone = new Device(gh, new MemoryVault());
		await laptop.pull();
		await phone.pull();

		phone.vault.set("a.md", "ONE\ntwo\nthree\n");
		await phone.push();

		laptop.vault.set("a.md", "one\ntwo\nTHREE\n");
		expect((await laptop.push()).outcome).toBe("blocked");
		await laptop.pull();
		expect(laptop.vault.get("a.md")).toBe("ONE\ntwo\nTHREE\n");
		expect((await laptop.push()).outcome).toBe("done");

		await phone.pull();
		expect(phone.vault.get("a.md")).toBe("ONE\ntwo\nTHREE\n");
	});
});
