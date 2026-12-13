import { App, PluginSettingTab, SecretComponent, Setting } from "obsidian";
import { GitHubClient } from "./core/github";
import { SyncPoint } from "./core/sync";
import { obsidianHttp } from "./obsidianIO";
import type GitHubVaultSyncPlugin from "./main";

export interface PluginSettings {
	/** The ID of the token in Obsidian's secret storage, not the token itself. */
	tokenSecretId: string;
	/** `owner/name` */
	repo: string;
	deviceName: string;
	/** One path per line. */
	ignoreList: string;
	syncPoint: SyncPoint | null;
	lastSync: { kind: "pull" | "push"; at: number } | null;
}

export const DEFAULT_SETTINGS: PluginSettings = {
	tokenSecretId: "",
	repo: "",
	deviceName: "",
	ignoreList: "",
	syncPoint: null,
	lastSync: null,
};

const TOKEN_URL = "https://github.com/settings/personal-access-tokens/new";

export class SettingsTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly plugin: GitHubVaultSyncPlugin,
	) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		const settings = this.plugin.settings;
		containerEl.empty();

		new Setting(containerEl).setName("GitHub connection").setHeading();

		const tokenDesc = createFragment((f) => {
			f.appendText("A fine-grained personal access token limited to one repo, with read and write access to ");
			f.createEl("strong", { text: "Contents" });
			f.appendText(". ");
			f.createEl("a", { text: "Create a token on GitHub", href: TOKEN_URL });
			f.appendText(". It's kept in Obsidian's secret storage, not in this plugin's settings file.");
		});
		new Setting(containerEl)
			.setName("Token")
			.setDesc(tokenDesc)
			.addComponent((el) =>
				new SecretComponent(this.app, el).setValue(settings.tokenSecretId).onChange(async (id) => {
					settings.tokenSecretId = id ?? "";
					await this.plugin.saveSettings();
					this.display();
				}),
			);

		const repoSetting = new Setting(containerEl).setName("Repository");
		this.fillRepoSetting(repoSetting);

		new Setting(containerEl).setName("Syncing").setHeading();

		new Setting(containerEl)
			.setName("Device name")
			.setDesc("Shown in commit messages, so you can tell which device pushed a change.")
			.addText((text) =>
				text
					.setPlaceholder("This device")
					.setValue(settings.deviceName)
					.onChange(async (value) => {
						settings.deviceName = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Ignored paths")
			.setDesc(
				"Files or folders that are never pulled or pushed, one per line. Hidden files and folders " +
					"(including the vault's config folder) are always ignored.",
			)
			.addTextArea((text) =>
				text
					.setPlaceholder("Private\nDrafts/scratch.md")
					.setValue(settings.ignoreList)
					.onChange(async (value) => {
						settings.ignoreList = value;
						await this.plugin.saveSettings();
					}),
			);

		const sp = settings.syncPoint;
		new Setting(containerEl)
			.setName("Last synced commit")
			.setDesc(
				sp
					? `${sp.commit.slice(0, 7)} on ${sp.branch} of ${sp.repo}.`
					: "None yet. Pull to start (or Push, if the repo is empty).",
			);
	}

	private fillRepoSetting(setting: Setting) {
		const settings = this.plugin.settings;
		const token = this.plugin.getToken();
		if (!token) {
			setting.setDesc("Choose a token first.");
			return;
		}
		setting.setDesc("Loading the repos this token can access…");
		new GitHubClient(obsidianHttp, token)
			.listRepos()
			.then(async (repos) => {
				if (repos.length === 0) {
					setting.setDesc("This token can't access any repos. Check its repository access on GitHub.");
					return;
				}
				if (repos.length === 1 && settings.repo !== repos[0]) await this.plugin.setRepo(repos[0]);
				setting.setDesc("The repo to pull from and push to. Changing it starts syncing afresh.");
				setting.addDropdown((dropdown) => {
					if (!settings.repo || !repos.includes(settings.repo)) dropdown.addOption("", "Choose a repo");
					for (const repo of repos) dropdown.addOption(repo, repo);
					dropdown.setValue(repos.includes(settings.repo) ? settings.repo : "");
					dropdown.onChange(async (value) => {
						await this.plugin.setRepo(value);
						this.display();
					});
				});
			})
			.catch((error: unknown) => {
				setting.setDesc(`Couldn't load repos: ${error instanceof Error ? error.message : String(error)}`);
			});
	}
}
