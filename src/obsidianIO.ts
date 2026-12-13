// Connects the sync engine to Obsidian: the vault and HTTP.

import { App, TFile, normalizePath, requestUrl } from "obsidian";
import { HttpFn } from "./core/github";
import { VaultFile, VaultIO } from "./core/sync";

/** HTTP through Obsidian's `requestUrl`, which works on desktop and mobile without CORS issues. */
export const obsidianHttp: HttpFn = async (request) => {
	const res = await requestUrl({
		url: request.url,
		method: request.method,
		headers: request.headers,
		body: request.body,
		throw: false,
	});
	return { status: res.status, text: res.text };
};

export class ObsidianVaultIO implements VaultIO {
	constructor(private readonly app: App) {}

	async listFiles(): Promise<VaultFile[]> {
		return this.app.vault.getFiles().map((f) => ({ path: f.path, size: f.stat.size }));
	}

	async read(path: string): Promise<Uint8Array> {
		return new Uint8Array(await this.app.vault.readBinary(this.file(path)));
	}

	async write(path: string, data: Uint8Array): Promise<void> {
		const normalized = normalizePath(path);
		const buffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
		const existing = this.app.vault.getFileByPath(normalized);
		if (existing) {
			await this.app.vault.modifyBinary(existing, buffer);
			return;
		}
		await this.ensureFolder(normalized.split("/").slice(0, -1).join("/"));
		await this.app.vault.createBinary(normalized, buffer);
	}

	async remove(path: string): Promise<void> {
		// Respects the user's "Deleted files" preference (Obsidian trash, system trash or delete).
		await this.app.fileManager.trashFile(this.file(path));
	}

	private file(path: string): TFile {
		const file = this.app.vault.getFileByPath(normalizePath(path));
		if (!file) throw new Error(`File not found in the vault: ${path}`);
		return file;
	}

	private async ensureFolder(folder: string) {
		if (!folder) return;
		let current = "";
		for (const part of folder.split("/")) {
			current = current ? `${current}/${part}` : part;
			if (!this.app.vault.getAbstractFileByPath(current)) await this.app.vault.createFolder(current);
		}
	}
}
