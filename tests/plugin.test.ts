// Loads the real plugin class against a stubbed Obsidian API and the fake GitHub,
// to check the glue between Obsidian and the sync engine.

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HttpFn } from "../src/core/github";
import { FakeGitHub } from "./fakes";

const state = vi.hoisted(() => ({
	gh: null as unknown as { http: HttpFn },
	notices: [] as string[],
}));

vi.mock("obsidian", () => {
	class Notice {
		messageEl = { addEventListener: () => {} };
		constructor(message: string) {
			state.notices.push(message);
		}
		hide() {}
	}
	class Plugin {
		commands: { id: string }[] = [];
		data: unknown = null;
		statusText = "";
		constructor(
			public app: unknown,
			public manifest: unknown,
		) {}
		addRibbonIcon() {}
		addCommand(cmd: { id: string }) {
			this.commands.push(cmd);
		}
		addSettingTab() {}
		addStatusBarItem() {
			return {
				addClass: () => {},
				setAttr: () => {},
				setText: (t: string) => {
					this.statusText = t;
				},
			};
		}
		registerDomEvent() {}
		registerEvent() {}
		async loadData() {
			return this.data;
		}
		async saveData(d: unknown) {
			this.data = JSON.parse(JSON.stringify(d));
		}
	}
	class Stub {}
	return {
		Notice,
		Plugin,
		PluginSettingTab: Stub,
		Setting: Stub,
		SecretComponent: Stub,
		TFile: Stub,
		normalizePath: (p: string) => p,
		requestUrl: (req: Parameters<HttpFn>[0]) => state.gh.http(req),
	};
});

interface FakeFile {
	path: string;
	stat: { size: number };
	data: ArrayBuffer;
}

function fakeApp() {
	const files = new Map<string, FakeFile>();
	const folders = new Set<string>();
	const trashed: string[] = [];
	const put = (path: string, data: ArrayBuffer) => {
		const parent = path.split("/").slice(0, -1).join("/");
		if (parent && !folders.has(parent)) throw new Error(`Parent folder missing for ${path}`);
		const file = { path, stat: { size: data.byteLength }, data };
		files.set(path, file);
		return file;
	};
	const enc = new TextEncoder();
	const app = {
		files,
		folders,
		trashed,
		text: (path: string) => new TextDecoder().decode(files.get(path)?.data),
		secretStorage: { getSecret: (id: string) => (id === "gh" ? "secret-token" : null) },
		workspace: { onLayoutReady: (cb: () => void) => cb(), openLinkText: async () => {} },
		fileManager: {
			trashFile: async (f: FakeFile) => {
				files.delete(f.path);
				trashed.push(f.path);
				return true;
			},
		},
		vault: {
			configDir: ".obsidian",
			on: () => ({}),
			getFiles: () => [...files.values()],
			getFileByPath: (p: string) => files.get(p) ?? null,
			getAbstractFileByPath: (p: string) => files.get(p) ?? (folders.has(p) ? { path: p } : null),
			readBinary: async (f: FakeFile) => f.data,
			modifyBinary: async (f: FakeFile, data: ArrayBuffer) => void put(f.path, data),
			createBinary: async (p: string, data: ArrayBuffer) => {
				if (files.has(p)) throw new Error("File already exists.");
				return put(p, data);
			},
			createFolder: async (p: string) => {
				const parent = p.split("/").slice(0, -1).join("/");
				if (parent && !folders.has(parent)) throw new Error(`Parent folder missing for ${p}`);
				folders.add(p);
			},
			modify: async (f: FakeFile, text: string) => void put(f.path, enc.encode(text).buffer),
			create: async (p: string, text: string) => put(p, enc.encode(text).buffer),
		},
	};
	return app;
}

const lastNotice = () => state.notices[state.notices.length - 1];

describe("plugin", () => {
	let gh: FakeGitHub;
	beforeEach(() => {
		gh = new FakeGitHub();
		state.gh = gh;
		state.notices = [];
	});

	async function loadPlugin(app: ReturnType<typeof fakeApp>) {
		const { default: Plugin } = await import("../src/main");
		const plugin = new Plugin(app as never, {} as never);
		(plugin as unknown as { data: unknown }).data = { tokenSecretId: "gh", repo: gh.repo, deviceName: "laptop" };
		await plugin.onload();
		return plugin as unknown as {
			run(kind: string): Promise<void>;
			settings: { syncPoint: { commit: string } | null };
			statusText: string;
			commands: { id: string }[];
		};
	}

	it("pulls into nested folders, trashes deletions, writes the report and updates the status bar", async () => {
		await gh.commitFiles({ "a/b/c.md": "C", "gone.md": "G", "note.md": "Buy milk\n" });
		const app = fakeApp();
		const plugin = await loadPlugin(app);
		expect(plugin.commands.map((c) => c.id)).toEqual(["pull", "push"]);
		expect(plugin.statusText).toBe("GitHub: not synced");

		await plugin.run("pull");
		expect(app.text("a/b/c.md")).toBe("C");
		expect(plugin.settings.syncPoint?.commit).toBe(gh.head());
		expect(app.text("GitHub sync report.md")).toContain("## Updated from GitHub");

		// Create a conflict and a remote delete.
		app.files.set("note.md", { path: "note.md", stat: { size: 1 }, data: new TextEncoder().encode("Buy milk and eggs\n").buffer });
		await gh.commitFiles({ "note.md": "Buy oat milk\n", "gone.md": null });
		await plugin.run("pull");
		expect(app.trashed).toEqual(["gone.md"]);
		expect(app.text("note (conflict from GitHub).md")).toBe("Buy oat milk\n");
		expect(plugin.statusText).toBe("⚠ 1 conflict");
		expect(lastNotice()).toBe("Pulled: 1 deleted, 1 conflict. See sync report.");

		// Push is blocked until the copy is deleted; the report is never uploaded.
		await plugin.run("push");
		expect(lastNotice()).toBe("Push stopped: 1 conflict to resolve first. See sync report.");
		app.files.delete("note (conflict from GitHub).md");
		await plugin.run("push");
		expect(lastNotice()).toBe("Pushed: 1 uploaded. See sync report.");
		expect(gh.files()).toEqual({ "a/b/c.md": "C", "note.md": "Buy milk and eggs\n" });
		expect(plugin.statusText).toMatch(/^GitHub: pushed /);
	});

	it("shows GitHub's error in a notice when the token is rejected", async () => {
		state.gh = { http: async () => ({ status: 401, text: '{"message":"Bad credentials"}' }) };
		const plugin = await loadPlugin(fakeApp());
		vi.spyOn(console, "error").mockImplementation(() => {});
		await plugin.run("pull");
		expect(lastNotice()).toBe("Pull failed: GitHub rejected the token. It may be wrong or expired.");
	});
});
