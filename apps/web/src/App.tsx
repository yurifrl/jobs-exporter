import { ROUND_KINDS, type RoundKind } from "@exporter/contract";
import { useEffect, useState } from "react";
import { Chat } from "./Chat.tsx";
import { Operations } from "./Operations.tsx";
import { AgentRunDetail } from "./pages/AgentRunDetail.tsx";
import { Agents } from "./pages/Agents.tsx";
import { Classifier } from "./pages/Classifier.tsx";
import { Companies } from "./pages/Companies.tsx";
import { Company } from "./pages/Company.tsx";
import { CvPage } from "./pages/cv/CvPage.tsx";
import { Insights } from "./pages/Insights.tsx";
import { PostingDetail } from "./pages/PostingDetail.tsx";
import { Postings } from "./pages/Postings.tsx";
import { Profile } from "./pages/Profile.tsx";
import { Runs } from "./pages/Runs.tsx";
import { Sources } from "./pages/Sources.tsx";
import { SubmissionDetail } from "./pages/SubmissionDetail.tsx";
import { Submissions } from "./pages/Submissions.tsx";
import { StudyCompany } from "./pages/study/StudyCompany.tsx";
import { StudyDebrief } from "./pages/study/StudyDebrief.tsx";
import { StudyDrill } from "./pages/study/StudyDrill.tsx";
import { StudyHome } from "./pages/study/StudyHome.tsx";
import { StudyLibrary } from "./pages/study/StudyLibrary.tsx";
import { StudyProbes } from "./pages/study/StudyProbes.tsx";
import { StudySession } from "./pages/study/StudySession.tsx";
import { StudySheet } from "./pages/study/StudySheet.tsx";
import { StudyStories } from "./pages/study/StudyStories.tsx";
import { StudyTopic } from "./pages/study/StudyTopic.tsx";
import { intParam, parseHash, useHash, type View } from "./route.ts";
import { Status } from "./Status.tsx";

const TEMPORAL_UI = "http://localhost:8233";

/** A whole number in a route segment (`#study/company/3`), or null. */
function idOf(segment: string | null): number | null {
	return segment !== null && /^\d+$/.test(segment) ? Number(segment) : null;
}

function isRoundKind(value: string): value is RoundKind {
	return (ROUND_KINDS as readonly string[]).includes(value);
}

const TABS: { view: View; label: string }[] = [
	{ view: "sources", label: "Sources" },
	{ view: "runs", label: "Runs" },
	{ view: "postings", label: "Postings" },
	{ view: "submissions", label: "Submissions" },
	{ view: "companies", label: "Companies" },
	{ view: "profile", label: "Profile" },
	{ view: "cv", label: "CV" },
	{ view: "study", label: "Study" },
	{ view: "agents", label: "Agents" },
	{ view: "insights", label: "Insights" },
	{ view: "classifier", label: "Classifier" },
	{ view: "tools", label: "Tools" },
];

const DETAIL_TABS: Partial<Record<View, View>> = {
	posting: "postings",
	submission: "submissions",
	company: "companies",
	agentrun: "agents",
};

export function App() {
	const route = parseHash(useHash());
	// A detail view belongs to the tab of its list.
	const tab: View = DETAIL_TABS[route.view] ?? route.view;
	// Tools stay mounted once opened, so the chat keeps its messages.
	const [toolsOpened, setToolsOpened] = useState(false);
	useEffect(() => {
		if (tab === "tools") {
			setToolsOpened(true);
		}
	}, [tab]);
	// On a narrow window the tabs scroll sideways: keep the current one in view.
	useEffect(() => {
		document
			.querySelector(`.tabs a[href="#${tab}"]`)
			?.scrollIntoView({ block: "nearest", inline: "center" });
	}, [tab]);

	// The session player is full screen: no header; Esc or ✕ returns to #study.
	if (route.view === "study" && route.part === "session") {
		const round = route.params.get("round");
		return (
			<StudySession
				minutes={Math.min(60, intParam(route.params, "minutes") ?? 12)}
				scope={{
					companyId: intParam(route.params, "companyId"),
					submissionId: intParam(route.params, "submissionId"),
					...(route.params.get("preset") === "mock"
						? { preset: "mock" as const }
						: {}),
					...(round !== null && isRoundKind(round) ? { round } : {}),
				}}
			/>
		);
	}
	// The night-before sheet prints alone: no header.
	const studyId = idOf(route.sub);
	if (route.view === "study" && route.part === "sheet" && studyId !== null) {
		return <StudySheet key={studyId} submissionId={studyId} />;
	}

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
				{route.view === "sources" && <Sources />}
				{route.view === "runs" && <Runs params={route.params} />}
				{route.view === "postings" && <Postings params={route.params} />}
				{route.view === "insights" && <Insights params={route.params} />}
				{route.view === "classifier" && <Classifier />}
				{route.view === "posting" && (
					<PostingDetail key={route.id} id={route.id} />
				)}
				{route.view === "submissions" && <Submissions params={route.params} />}
				{route.view === "submission" && (
					<SubmissionDetail key={route.id} id={route.id} sub={route.sub} />
				)}
				{route.view === "companies" && <Companies />}
				{route.view === "company" && <Company key={route.id} id={route.id} />}
				{route.view === "profile" && <Profile />}
				{route.view === "cv" && (
					<CvPage id={route.id} sub={route.sub} params={route.params} />
				)}
				{route.view === "study" &&
					(route.part === "company" && studyId !== null ? (
						<StudyCompany key={studyId} id={studyId} />
					) : route.part === "debrief" && studyId !== null ? (
						<StudyDebrief
							key={`${studyId}:${route.params.get("edit") ?? ""}`}
							submissionId={studyId}
							debriefId={
								/^\d+$/.test(route.params.get("edit") ?? "")
									? Number(route.params.get("edit"))
									: null
							}
						/>
					) : route.part === "stories" ? (
						<StudyStories />
					) : route.part === "probes" ? (
						<StudyProbes />
					) : route.part === "library" ? (
						<StudyLibrary />
					) : route.part === "topic" && route.sub !== null ? (
						<StudyTopic
							key={route.sub}
							slug={route.sub}
							block={route.params.get("block")}
						/>
					) : route.part === "drill" &&
						route.sub !== null &&
						route.params.get("block") ? (
						<StudyDrill
							key={`${route.sub}:${route.params.get("block")}`}
							slug={route.sub}
							block={route.params.get("block") ?? ""}
						/>
					) : (
						<StudyHome />
					))}
				{route.view === "agents" && <Agents chatId={route.id} />}
				{route.view === "agentrun" && (
					<AgentRunDetail key={route.id} id={route.id} />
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
