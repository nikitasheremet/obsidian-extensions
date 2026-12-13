import { Notice, Plugin, TAbstractFile } from "obsidian";
import { GitHubClient } from "./core/github";
import { REPORT_PATH, isConflictCopy, parseIgnoreList } from "./core/paths";
import { noticeText, reportMarkdown } from "./core/report";
import { SyncReport, pull, push } from "./core/sync";
import { ObsidianVaultIO, obsidianHttp } from "./obsidianIO";
import { DEFAULT_SETTINGS, PluginSettings, SettingsTab } from "./settings";

type Kind = "pull" | "push";

export default class GitHubVaultSyncPlugin extends Plugin {
	settings: PluginSettings = { ...DEFAULT_SETTINGS };
	private running = false;
	private statusBar: HTMLElement | null = null;

	async onload() {
		await this.loadSettings();

		this.addRibbonIcon("arrow-down-to-line", "Pull from GitHub", () => void this.run("pull"));
		this.addRibbonIcon("arrow-up-from-line", "Push to GitHub", () => void this.run("push"));

		this.addCommand({
			id: "pull",
			name: "Pull",
			checkCallback: (checking) => {
				if (this.running) return false;
				if (!checking) void this.run("pull");
				return true;
			},
		});
		this.addCommand({
			id: "push",
			name: "Push",
			checkCallback: (checking) => {
				if (this.running) return false;
				if (!checking) void this.run("push");
				return true;
			},
		});

		this.addSettingTab(new SettingsTab(this.app, this));

		// The status bar only exists on desktop.
		this.statusBar = this.addStatusBarItem();
		this.statusBar.addClass("mod-clickable");
		this.registerDomEvent(this.statusBar, "click", () => void this.openReport());

		const refreshOnConflictCopy = (file: TAbstractFile, oldPath?: string) => {
			if (isConflictCopy(file.path) || (oldPath && isConflictCopy(oldPath))) this.updateStatusBar();
		};
		this.app.workspace.onLayoutReady(() => {
			this.updateStatusBar();
			this.registerEvent(this.app.vault.on("create", (f) => refreshOnConflictCopy(f)));
			this.registerEvent(this.app.vault.on("delete", (f) => refreshOnConflictCopy(f)));
			this.registerEvent(this.app.vault.on("rename", (f, oldPath) => refreshOnConflictCopy(f, oldPath)));
		});
	}

	async loadSettings() {
		this.settings = { ...DEFAULT_SETTINGS, ...((await this.loadData()) as Partial<PluginSettings> | null) };
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	getToken(): string | null {
		const id = this.settings.tokenSecretId;
		return id ? this.app.secretStorage.getSecret(id) : null;
	}

	/** Switching repos forgets the sync point (decision 10). */
	async setRepo(repo: string) {
		if (repo === this.settings.repo) return;
		this.settings.repo = repo;
		this.settings.syncPoint = null;
		await this.saveSettings();
	}

	private async run(kind: Kind) {
		const verb = kind === "pull" ? "Pull" : "Push";
		if (this.running) {
			new Notice("A pull or push is already running.");
			return;
		}
		const token = this.getToken();
		if (!token || !this.settings.repo) {
			new Notice(`${verb}: choose a GitHub token and repo in the plugin settings first.`);
			return;
		}

		this.running = true;
		const progress = new Notice(kind === "pull" ? "Pulling from GitHub…" : "Pushing to GitHub…", 0);
		try {
			const options = {
				github: new GitHubClient(obsidianHttp, token),
				vault: new ObsidianVaultIO(this.app),
				repo: this.settings.repo,
				configDir: this.app.vault.configDir,
				ignores: parseIgnoreList(this.settings.ignoreList),
				syncPoint: this.settings.syncPoint,
				deviceName: this.settings.deviceName,
			};
			const report = kind === "pull" ? await pull(options) : await push(options);
			await this.finish(report);
		} catch (error) {
			console.error(`GitHub Vault Sync: ${kind} failed`, error);
			new Notice(`${verb} failed: ${error instanceof Error ? error.message : String(error)}`, 10000);
		} finally {
			progress.hide();
			this.running = false;
		}
	}

	private async finish(report: SyncReport) {
		this.settings.syncPoint = report.syncPoint;
		if (report.outcome === "done" || report.outcome === "up-to-date" || report.outcome === "nothing-to-push") {
			this.settings.lastSync = { kind: report.kind, at: Date.now() };
		}
		await this.saveSettings();

		const now = new Date();
		await this.writeReport(reportMarkdown(report, now));

		const hasProblems = report.conflicts.length > 0 || report.blockingCopies.length > 0 || report.outcome === "blocked";
		const notice = new Notice(noticeText(report), hasProblems ? 10000 : 5000);
		notice.messageEl.addEventListener("click", () => void this.openReport());
		this.updateStatusBar();
	}

	private async writeReport(markdown: string) {
		const existing = this.app.vault.getFileByPath(REPORT_PATH);
		if (existing) await this.app.vault.modify(existing, markdown);
		else await this.app.vault.create(REPORT_PATH, markdown);
	}

	private async openReport() {
		if (this.app.vault.getFileByPath(REPORT_PATH)) await this.app.workspace.openLinkText(REPORT_PATH, "", false);
	}

	private updateStatusBar() {
		if (!this.statusBar) return;
		const conflicts = this.app.vault.getFiles().filter((f) => isConflictCopy(f.path)).length;
		const last = this.settings.lastSync;
		let text: string;
		if (conflicts > 0) {
			text = `⚠ ${conflicts} conflict${conflicts === 1 ? "" : "s"}`;
		} else if (last) {
			const when = new Date(last.at);
			const today = when.toDateString() === new Date().toDateString();
			const stamp = today
				? when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
				: when.toLocaleDateString([], { month: "short", day: "numeric" });
			text = `GitHub: ${last.kind === "pull" ? "pulled" : "pushed"} ${stamp}`;
		} else {
			text = "GitHub: not synced";
		}
		this.statusBar.setText(text);
		this.statusBar.setAttr("aria-label", "Open the GitHub sync report");
	}
}
