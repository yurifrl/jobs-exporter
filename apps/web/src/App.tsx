import { useEffect, useState } from "react";
import { Chat } from "./Chat.tsx";
import { Operations } from "./Operations.tsx";
import { Classifier } from "./pages/Classifier.tsx";
import { Insights } from "./pages/Insights.tsx";
import { PostingDetail } from "./pages/PostingDetail.tsx";
import { Postings } from "./pages/Postings.tsx";
import { Runs } from "./pages/Runs.tsx";
import { Searches } from "./pages/Searches.tsx";
import { parseHash, useHash, type View } from "./route.ts";
import { Status } from "./Status.tsx";

const TEMPORAL_UI = "http://localhost:8233";

const TABS: { view: View; label: string }[] = [
	{ view: "searches", label: "Searches" },
	{ view: "runs", label: "Runs" },
	{ view: "postings", label: "Postings" },
	{ view: "insights", label: "Insights" },
	{ view: "classifier", label: "Classifier" },
	{ view: "tools", label: "Tools" },
];

export function App() {
	const route = parseHash(useHash());
	// The posting detail belongs to the Postings tab.
	const tab: View = route.view === "posting" ? "postings" : route.view;
	// Tools stay mounted once opened, so the chat keeps its messages.
	const [toolsOpened, setToolsOpened] = useState(false);
	useEffect(() => {
		if (tab === "tools") {
			setToolsOpened(true);
		}
	}, [tab]);

	return (
		<>
			<header className="top">
				<h1>exporter</h1>
				<nav className="tabs" aria-label="Views">
					{TABS.map(({ view, label }) => (
						<a
							key={view}
							href={`#${view}`}
							className={tab === view ? "tab active" : "tab"}
							aria-current={tab === view ? "page" : undefined}
						>
							{label}
						</a>
					))}
				</nav>
				<nav className="links-nav">
					<a href="/api/openapi.json">OpenAPI</a>
					<a href={TEMPORAL_UI} target="_blank" rel="noreferrer">
						Temporal UI
					</a>
				</nav>
			</header>
			<main>
				{route.view === "searches" && <Searches />}
				{route.view === "runs" && <Runs params={route.params} />}
				{route.view === "postings" && <Postings params={route.params} />}
				{route.view === "insights" && <Insights params={route.params} />}
				{route.view === "classifier" && <Classifier />}
				{route.view === "posting" && (
					<PostingDetail key={route.id} id={route.id} />
				)}
				{(tab === "tools" || toolsOpened) && (
					<div className="stack" hidden={tab !== "tools"}>
						<Status />
						<Operations />
						<Chat />
					</div>
				)}
			</main>
		</>
	);
}
