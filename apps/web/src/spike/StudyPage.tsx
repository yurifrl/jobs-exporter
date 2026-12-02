/**
 * ST0 spike: the three study blocks drawn by json-render's React renderer from
 * a stored page (the fixture JSON in packages/blocks), styled with the app's
 * CSS tokens. Open with `#spike`.
 */
import {
	type CheckProps,
	catalog,
	checkNumeric,
	checkPage,
	type DeckProps,
} from "@exporter/blocks";
import stored from "@exporter/blocks/fixtures/page.json";
import {
	defineRegistry,
	JSONUIProvider,
	Renderer,
	useStateBinding,
} from "@json-render/react";
import { useState } from "react";
import "./spike.css";

function Why({ why }: { why: CheckProps["why"] }) {
	return (
		<span className={`why ${why.kind}`} title={why.ref}>
			{why.label}
		</span>
	);
}

/** The numeric check: the typed answer lives in json-render state; the check is the shared pure checker. */
function CheckBlock({
	props,
	emit,
}: {
	props: CheckProps;
	emit: (event: string) => void;
}) {
	const [typed, setTyped] = useStateBinding<string>(`/answers/${props.id}`);
	const [result, setResult] = useState<boolean | null>(null);
	const onCheck = () => {
		const verdict = checkNumeric(props.answer, typed ?? "");
		setResult(verdict);
		if (verdict !== null) emit("answer");
	};
	return (
		<section className={result === null ? "sb-block" : "sb-block answered"}>
			<header className="sb-head">
				<span className="sb-type">check · numeric</span>
				<Why why={props.why} />
			</header>
			<p className="sb-q">{props.prompt}</p>
			<form
				className="sb-numeric"
				onSubmit={(event) => {
					event.preventDefault();
					onCheck();
				}}
			>
				<input
					className={
						result === null ? "sb-val" : result ? "sb-val pass" : "sb-val fail"
					}
					inputMode="decimal"
					aria-label="Your answer"
					value={typed ?? ""}
					onChange={(event) => {
						setTyped(event.target.value);
						setResult(null);
					}}
				/>
				{props.answer.unit && (
					<span className="sb-unit">{props.answer.unit}</span>
				)}
				<button type="submit">Check</button>
				<span className="sb-verdict" aria-live="polite">
					{result === true && <span className="badge pass">Correct</span>}
					{result === false && <span className="badge fail">Not quite</span>}
				</span>
			</form>
			<div className="sb-explain">{props.explain}</div>
		</section>
	);
}

function DeckBlock({
	props,
	emit,
}: {
	props: DeckProps;
	emit: (event: string) => void;
}) {
	const [flipped, setFlipped] = useState<Record<string, boolean>>({});
	return (
		<section className="sb-block">
			<header className="sb-head">
				<span className="sb-type">deck · {props.cards.length} cards</span>
				<Why why={props.why} />
			</header>
			<div className="sb-cards">
				{props.cards.map((card) => (
					<button
						type="button"
						key={card.id}
						className={flipped[card.id] ? "sb-card flipped" : "sb-card"}
						aria-pressed={flipped[card.id] === true}
						onClick={() =>
							setFlipped((f) => ({ ...f, [card.id]: !f[card.id] }))
						}
					>
						<span className="q">{card.front}</span>
						<span className="a">{card.back}</span>
						{card.source && <span className="src">{card.source}</span>}
					</button>
				))}
			</div>
			<button type="button" className="sb-queue" onClick={() => emit("queue")}>
				Add to review queue
			</button>
		</section>
	);
}

const { registry, handlers } = defineRegistry(catalog, {
	components: {
		page: ({ props, children }) => (
			<article className="sb-page">
				<div className="sb-eyebrow">{props.ref}</div>
				<h1>{props.title}</h1>
				{children}
			</article>
		),
		summary: ({ props }) => (
			<section className="sb-block">
				<header className="sb-head">
					<span className="sb-type">summary</span>
					<Why why={props.why} />
				</header>
				<ul className="summary-lines">
					{props.lines.map((line) => (
						<li key={line}>{line}</li>
					))}
				</ul>
			</section>
		),
		check: ({ props, emit }) => <CheckBlock props={props} emit={emit} />,
		deck: ({ props, emit }) => <DeckBlock props={props} emit={emit} />,
	},
	actions: {
		recordAnswer: async (params) => {
			console.log("[app] recordAnswer", params);
		},
		queueCards: async (params) => {
			console.log("[app] queueCards", params);
		},
	},
});

export function StudyPage() {
	const result = checkPage(stored);
	if (!result.ok) {
		return (
			<pre>{result.errors.map((e) => `${e.path} ${e.message}`).join("\n")}</pre>
		);
	}
	return (
		<JSONUIProvider
			registry={registry}
			handlers={handlers(
				() => undefined,
				() => ({}),
			)}
		>
			<Renderer spec={result.page} registry={registry} />
		</JSONUIProvider>
	);
}
