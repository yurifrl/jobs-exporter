import { useCallback, useEffect, useState } from "react";
import { client, describeError } from "./client.ts";

type State =
	| { kind: "loading" }
	| { kind: "ok"; reply: string; via: string; ms: number }
	| { kind: "error"; message: string; ms: number };

export function Status() {
	const [state, setState] = useState<State>({ kind: "loading" });

	const ping = useCallback(async () => {
		setState({ kind: "loading" });
		const started = performance.now();
		try {
			const { reply, via } = await client.ping({});
			setState({
				kind: "ok",
				reply,
				via,
				ms: Math.round(performance.now() - started),
			});
		} catch (error) {
			setState({
				kind: "error",
				message: describeError(error),
				ms: Math.round(performance.now() - started),
			});
		}
	}, []);

	useEffect(() => {
		void ping();
	}, [ping]);

	return (
		<section className="panel">
			<div className="panel-head">
				<h2>Status</h2>
				<button
					type="button"
					onClick={() => void ping()}
					disabled={state.kind === "loading"}
				>
					Ping
				</button>
			</div>
			{state.kind === "loading" && <p className="muted">Pinging…</p>}
			{state.kind === "ok" && (
				<p>
					<strong className="good">{state.reply}</strong> via {state.via}{" "}
					<span className="muted">({state.ms} ms)</span>
				</p>
			)}
			{state.kind === "error" && (
				<p>
					<strong className="bad">{state.message}</strong>{" "}
					<span className="muted">({state.ms} ms)</span>
				</p>
			)}
		</section>
	);
}
