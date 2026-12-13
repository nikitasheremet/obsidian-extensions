// In-memory stand-ins for GitHub's REST API and an Obsidian vault.

import { base64ToBytes, bytesToBase64 } from "../src/core/base64";
import { HttpRequest, HttpResponse } from "../src/core/github";
import { gitBlobSha } from "../src/core/hash";
import { VaultFile, VaultIO } from "../src/core/sync";

type FlatTree = Map<string, { mode: string; sha: string }>;
interface Commit {
	tree: string;
	parents: string[];
	message: string;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

export class FakeGitHub {
	readonly repo = "me/notes";
	defaultBranch = "main";
	blobs = new Map<string, Uint8Array>();
	trees = new Map<string, FlatTree>();
	commits = new Map<string, Commit>();
	refs = new Map<string, string>();
	requests: HttpRequest[] = [];
	/** Called just before a branch update, to simulate someone else pushing in between. */
	beforeRefUpdate?: () => Promise<void>;
	private counter = 0;

	http = async (req: HttpRequest): Promise<HttpResponse> => {
		this.requests.push(req);
		const url = new URL(req.url);
		const path = decodeURIComponent(url.pathname);
		const body = req.body ? JSON.parse(req.body) : undefined;
		const ok = (data: unknown, status = 200) => ({ status, text: JSON.stringify(data) });
		const err = (status: number, message: string) => ({ status, text: JSON.stringify({ message }) });
		const base = `/repos/${this.repo}`;

		if (path === "/user/repos") return ok([{ full_name: this.repo }]);
		if (path === base) return ok({ full_name: this.repo, default_branch: this.defaultBranch });

		let m: RegExpMatchArray | null;
		if ((m = path.match(/\/git\/(?:ref|refs)\/heads\/(.+)$/))) {
			const branch = m[1];
			if (req.method === "GET") {
				if (this.refs.size === 0) return err(409, "Git Repository is empty.");
				const sha = this.refs.get(branch);
				return sha ? ok({ object: { sha } }) : err(404, "Not Found");
			}
			await this.beforeRefUpdate?.();
			const current = this.refs.get(branch);
			if (!current || !this.isAncestor(current, body.sha)) return err(422, "Update is not a fast forward");
			this.refs.set(branch, body.sha);
			return ok({ object: { sha: body.sha } });
		}
		if ((m = path.match(/\/git\/commits\/(\w+)$/))) {
			const commit = this.commits.get(m[1]);
			return commit ? ok({ tree: { sha: commit.tree } }) : err(404, "Not Found");
		}
		if (path.endsWith("/git/commits") && req.method === "POST") {
			if (this.refs.size === 0) return err(409, "Git Repository is empty.");
			return ok({ sha: this.addCommit(body.tree, body.parents, body.message) }, 201);
		}
		if ((m = path.match(/\/git\/trees\/(\w+)$/))) {
			const tree = this.trees.get(m[1]);
			if (!tree) return err(404, "Not Found");
			const entries = [...tree].map(([p, e]) => ({
				path: p,
				mode: e.mode,
				type: "blob",
				sha: e.sha,
				size: this.blobs.get(e.sha)!.length,
			}));
			return ok({ truncated: false, tree: entries });
		}
		if (path.endsWith("/git/trees") && req.method === "POST") {
			if (this.refs.size === 0) return err(409, "Git Repository is empty.");
			const tree: FlatTree = new Map(this.trees.get(body.base_tree) ?? []);
			for (const e of body.tree) {
				if (e.sha === null) tree.delete(e.path);
				else tree.set(e.path, { mode: e.mode, sha: e.sha });
			}
			return ok({ sha: this.addTree(tree) }, 201);
		}
		if ((m = path.match(/\/git\/blobs\/(\w+)$/))) {
			const blob = this.blobs.get(m[1]);
			return blob ? ok({ content: bytesToBase64(blob), encoding: "base64" }) : err(404, "Not Found");
		}
		if (path.endsWith("/git/blobs") && req.method === "POST") {
			if (this.refs.size === 0) return err(409, "Git Repository is empty.");
			return ok({ sha: await this.addBlob(base64ToBytes(body.content)) }, 201);
		}
		if ((m = path.match(/\/compare\/(\w+)\.\.\.(\w+)$/))) {
			const [, from, to] = m;
			if (!this.commits.has(from)) return err(404, "Not Found");
			if (from === to) return ok({ status: "identical" });
			if (this.isAncestor(from, to)) return ok({ status: "ahead" });
			if (this.isAncestor(to, from)) return ok({ status: "behind" });
			return ok({ status: "diverged" });
		}
		if ((m = path.match(/\/contents\/(.+)$/)) && req.method === "PUT") {
			const sha = await this.addBlob(base64ToBytes(body.content));
			const branch = body.branch ?? this.defaultBranch;
			const parent = this.refs.get(branch);
			const tree: FlatTree = new Map(parent ? this.trees.get(this.commits.get(parent)!.tree) : []);
			tree.set(m[1], { mode: "100644", sha });
			const commit = this.addCommit(this.addTree(tree), parent ? [parent] : [], body.message);
			this.refs.set(branch, commit);
			return ok({ commit: { sha: commit } }, 201);
		}
		return err(404, `Fake GitHub has no route for ${req.method} ${path}`);
	};

	/** Someone else commits straight to GitHub. `null` deletes a file. */
	async commitFiles(files: Record<string, string | null>, message = "remote change"): Promise<string> {
		const head = this.refs.get(this.defaultBranch);
		const tree: FlatTree = new Map(head ? this.trees.get(this.commits.get(head)!.tree) : []);
		for (const [path, content] of Object.entries(files)) {
			if (content === null) tree.delete(path);
			else tree.set(path, { mode: "100644", sha: await this.addBlob(enc.encode(content)) });
		}
		const commit = this.addCommit(this.addTree(tree), head ? [head] : [], message);
		this.refs.set(this.defaultBranch, commit);
		return commit;
	}

	head(): string | undefined {
		return this.refs.get(this.defaultBranch);
	}

	/** The files on the default branch, as text. */
	files(): Record<string, string> {
		const head = this.head();
		if (!head) return {};
		const out: Record<string, string> = {};
		for (const [path, e] of this.trees.get(this.commits.get(head)!.tree)!) out[path] = dec.decode(this.blobs.get(e.sha));
		return out;
	}

	private async addBlob(bytes: Uint8Array): Promise<string> {
		const sha = await gitBlobSha(bytes);
		this.blobs.set(sha, bytes);
		return sha;
	}

	private addTree(tree: FlatTree): string {
		const sha = this.nextSha("tree");
		this.trees.set(sha, tree);
		return sha;
	}

	private addCommit(tree: string, parents: string[], message: string): string {
		const sha = this.nextSha("commit");
		this.commits.set(sha, { tree, parents, message });
		return sha;
	}

	private nextSha(kind: string): string {
		this.counter++;
		return `${kind === "tree" ? "a" : "c"}${String(this.counter).padStart(39, "0")}`;
	}

	private isAncestor(ancestor: string, of: string): boolean {
		const stack = [of];
		while (stack.length) {
			const sha = stack.pop()!;
			if (sha === ancestor) return true;
			stack.push(...(this.commits.get(sha)?.parents ?? []));
		}
		return false;
	}
}

export class MemoryVault implements VaultIO {
	files = new Map<string, Uint8Array>();

	constructor(initial: Record<string, string> = {}) {
		for (const [path, content] of Object.entries(initial)) this.set(path, content);
	}

	set(path: string, content: string) {
		this.files.set(path, enc.encode(content));
	}

	get(path: string): string | undefined {
		const bytes = this.files.get(path);
		return bytes ? dec.decode(bytes) : undefined;
	}

	text(): Record<string, string> {
		return Object.fromEntries([...this.files].map(([p, b]) => [p, dec.decode(b)]).sort());
	}

	async listFiles(): Promise<VaultFile[]> {
		return [...this.files].map(([path, bytes]) => ({ path, size: bytes.length }));
	}
	async read(path: string): Promise<Uint8Array> {
		const bytes = this.files.get(path);
		if (!bytes) throw new Error(`No such file: ${path}`);
		return bytes;
	}
	async write(path: string, data: Uint8Array): Promise<void> {
		this.files.set(path, data);
	}
	async remove(path: string): Promise<void> {
		this.files.delete(path);
	}
}
