// Minimal GitHub REST client: only the calls the plugin needs.
// HTTP goes through an injected function so the plugin can use Obsidian's
// `requestUrl` and the tests can use a fake GitHub.

import { base64ToBytes, bytesToBase64 } from "./base64";

export interface HttpRequest {
	url: string;
	method: "GET" | "POST" | "PATCH" | "PUT";
	headers: Record<string, string>;
	body?: string;
}
export interface HttpResponse {
	status: number;
	text: string;
}
export type HttpFn = (request: HttpRequest) => Promise<HttpResponse>;

export class GitHubError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
		this.name = "GitHubError";
	}
}

export interface RepoInfo {
	fullName: string;
	defaultBranch: string;
}

export interface TreeEntry {
	path: string;
	mode: string;
	sha: string;
	size: number;
}

/** A change for `createTree`: `sha: null` deletes the path. */
export interface TreeChange {
	path: string;
	mode: string;
	sha: string | null;
}

export type CompareStatus = "ahead" | "behind" | "identical" | "diverged" | "missing";

const API = "https://api.github.com";

export class GitHubClient {
	constructor(
		private readonly http: HttpFn,
		private readonly token: string,
	) {}

	/** Repos the token can reach, sorted by name. */
	async listRepos(): Promise<string[]> {
		const names: string[] = [];
		for (let page = 1; page <= 20; page++) {
			const batch = await this.json<{ full_name: string }[]>(
				"GET",
				`/user/repos?per_page=100&page=${page}&sort=full_name`,
			);
			names.push(...batch.map((r) => r.full_name));
			if (batch.length < 100) break;
		}
		return names.sort((a, b) => a.localeCompare(b));
	}

	async getRepo(fullName: string): Promise<RepoInfo> {
		const repo = await this.json<{ full_name: string; default_branch: string }>("GET", `/repos/${fullName}`);
		return { fullName: repo.full_name, defaultBranch: repo.default_branch };
	}

	/** The branch's latest commit, or null if the repo is empty or the branch doesn't exist. */
	async getBranchHead(fullName: string, branch: string): Promise<string | null> {
		const res = await this.request("GET", `/repos/${fullName}/git/ref/heads/${encodeURIComponent(branch)}`);
		if (res.status === 404 || res.status === 409) return null;
		return this.parse<{ object: { sha: string } }>(res).object.sha;
	}

	async getCommitTree(fullName: string, commitSha: string): Promise<string> {
		const commit = await this.json<{ tree: { sha: string } }>("GET", `/repos/${fullName}/git/commits/${commitSha}`);
		return commit.tree.sha;
	}

	/** Every file (blob) in a tree, recursively. Submodules and symlinks are left out. */
	async getTreeFiles(fullName: string, treeSha: string): Promise<TreeEntry[]> {
		const tree = await this.json<{
			truncated: boolean;
			tree: { path: string; mode: string; type: string; sha: string; size?: number }[];
		}>("GET", `/repos/${fullName}/git/trees/${treeSha}?recursive=1`);
		if (tree.truncated) {
			throw new GitHubError("The repository has too many files for GitHub to list in one go.", 0);
		}
		return tree.tree
			.filter((e) => e.type === "blob" && e.mode !== "120000")
			.map((e) => ({ path: e.path, mode: e.mode, sha: e.sha, size: e.size ?? 0 }));
	}

	async getBlob(fullName: string, blobSha: string): Promise<Uint8Array> {
		const blob = await this.json<{ content: string; encoding: string }>(
			"GET",
			`/repos/${fullName}/git/blobs/${blobSha}`,
		);
		if (blob.encoding !== "base64") throw new GitHubError(`Unexpected blob encoding ${blob.encoding}`, 0);
		return base64ToBytes(blob.content);
	}

	/** How `head` relates to `base`. "missing" if `base` no longer exists in the repo. */
	async compare(fullName: string, base: string, head: string): Promise<CompareStatus> {
		const res = await this.request("GET", `/repos/${fullName}/compare/${base}...${head}?per_page=1`);
		if (res.status === 404) return "missing";
		return this.parse<{ status: CompareStatus }>(res).status;
	}

	async createBlob(fullName: string, content: Uint8Array): Promise<string> {
		const blob = await this.json<{ sha: string }>("POST", `/repos/${fullName}/git/blobs`, {
			content: bytesToBase64(content),
			encoding: "base64",
		});
		return blob.sha;
	}

	async createTree(fullName: string, baseTree: string, changes: TreeChange[]): Promise<string> {
		const tree = await this.json<{ sha: string }>("POST", `/repos/${fullName}/git/trees`, {
			base_tree: baseTree,
			tree: changes.map((c) => ({ path: c.path, mode: c.mode, type: "blob", sha: c.sha })),
		});
		return tree.sha;
	}

	async createCommit(fullName: string, message: string, tree: string, parents: string[]): Promise<string> {
		const commit = await this.json<{ sha: string }>("POST", `/repos/${fullName}/git/commits`, {
			message,
			tree,
			parents,
		});
		return commit.sha;
	}

	/**
	 * Moves the branch to `sha`, only if that's a fast-forward.
	 * Returns false if the branch moved on in the meantime.
	 */
	async updateBranch(fullName: string, branch: string, sha: string): Promise<boolean> {
		const res = await this.request("PATCH", `/repos/${fullName}/git/refs/heads/${encodeURIComponent(branch)}`, {
			sha,
			force: false,
		});
		if (res.status === 422) return false;
		this.parse(res);
		return true;
	}

	/**
	 * Creates the first commit in an empty repo (the Git Data API doesn't work until
	 * a repo has one). Returns the new commit's ID.
	 */
	async createFirstFile(fullName: string, branch: string, path: string, content: Uint8Array, message: string) {
		const encodedPath = path.split("/").map(encodeURIComponent).join("/");
		const res = await this.json<{ commit: { sha: string } }>("PUT", `/repos/${fullName}/contents/${encodedPath}`, {
			message,
			content: bytesToBase64(content),
			branch,
		});
		return res.commit.sha;
	}

	private async json<T>(method: HttpRequest["method"], path: string, body?: unknown): Promise<T> {
		return this.parse<T>(await this.request(method, path, body));
	}

	private async request(method: HttpRequest["method"], path: string, body?: unknown): Promise<HttpResponse> {
		const headers: Record<string, string> = {
			Accept: "application/vnd.github+json",
			Authorization: `Bearer ${this.token}`,
			"X-GitHub-Api-Version": "2022-11-28",
		};
		if (body !== undefined) headers["Content-Type"] = "application/json";
		return this.http({
			url: API + path,
			method,
			headers,
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	}

	private parse<T>(res: HttpResponse): T {
		if (res.status >= 200 && res.status < 300) return (res.text ? JSON.parse(res.text) : {}) as T;
		throw new GitHubError(describeError(res), res.status);
	}
}

function describeError(res: HttpResponse): string {
	let apiMessage = "";
	try {
		apiMessage = (JSON.parse(res.text) as { message?: string }).message ?? "";
	} catch {
		// Not JSON; fall through to the generic message.
	}
	switch (res.status) {
		case 401:
			return "GitHub rejected the token. It may be wrong or expired.";
		case 403:
			return apiMessage.toLowerCase().includes("rate limit")
				? "GitHub's rate limit was reached. Try again later."
				: "The token doesn't have permission for this. It needs read and write access to the repo's contents.";
		case 404:
			return "The repo wasn't found, or the token can't access it.";
		default:
			return `GitHub returned an error (${res.status})${apiMessage ? `: ${apiMessage}` : ""}.`;
	}
}
