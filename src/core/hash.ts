// Git's content ID for a file: SHA-1 of "blob <byte length>\0" followed by the bytes.
// Uses Web Crypto so it works on desktop and mobile.

export async function gitBlobSha(content: Uint8Array): Promise<string> {
	const header = new TextEncoder().encode(`blob ${content.length}\0`);
	const data = new Uint8Array(header.length + content.length);
	data.set(header, 0);
	data.set(content, header.length);
	const digest = await crypto.subtle.digest("SHA-1", data);
	return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
