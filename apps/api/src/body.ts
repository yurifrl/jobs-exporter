// Reading a request's body with a cap, for the routes that take one from
// outside the contract's size checks: the study routes (app.ts) and the
// agents' webhook (hooks.ts).

/**
 * The request with its body read, or null when the body is over `max`
 * bytes. A Content-Length over the cap is refused unread; otherwise the body
 * is read only up to the cap, whatever the header claims.
 */
export async function capBody(
	request: Request,
	max: number,
): Promise<Request | null> {
	const declared = Number(request.headers.get("content-length") ?? "");
	if (Number.isFinite(declared) && declared > max) return null;
	if (!request.body) return request;
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > max) {
			await reader.cancel();
			return null;
		}
		chunks.push(value);
	}
	return new Request(request, { body: Buffer.concat(chunks) });
}
