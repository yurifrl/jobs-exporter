import type { CvUpdateVersionInput } from "@exporter/contract";
import { type ReactNode, useState } from "react";
import { client } from "../../client.ts";
import { CvInPlace } from "./CvInPlace.tsx";
import { ItemRow, RoleBlock, SkillTag } from "./CvItemRow.tsx";
import { useSorting } from "./CvReorder.tsx";
import { SkillMarks } from "./CvReview.tsx";
import {
	type AddTarget,
	CvError,
	plural,
	useCollapsed,
	useCv,
	usedInLine,
	validWeight,
	WEIGHT_PROBLEM,
} from "./CvState.tsx";
import { TagFilter } from "./CvTags.tsx";

/** "This CV": one collapsible block per section, with the rows that edit what the CV picks. */
export function CvOutline() {
	const { cv, run, fail, startAdd, tagFilter, setTagFilter } = useCv();
	const sorting = useSorting();
	const of = (kind: string) => cv.items.filter((item) => item.kind === kind);
	const headers = of("header");
	const summaries = of("summary");
	const skills = of("skill");
	const roles = of("experience");
	const projects = of("project");
	const highlights = of("highlight");
	const bulletsIn = (parents: { id: number }[]) =>
		cv.items.filter(
			(item) =>
				item.kind === "bullet" && parents.some((p) => p.id === item.parentId),
		).length;

	const [focusedSkill, setFocusedSkill] = useState<number | null>(null);
	const focused = skills.find((skill) => skill.id === focusedSkill);

	const used = new Map<string, number>();
	for (const item of cv.items) {
		for (const tag of item.tags) {
			used.set(tag, (used.get(tag) ?? 0) + 1);
		}
	}
	const usedTags = [...used.entries()]
		.map(([tag, count]) => ({ tag, count }))
		.sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : 1));

	/** The "Add" button at the end of a list, which opens the search. */
	const addAtEnd = (
		kind: AddTarget["kind"],
		label = "Add",
		parent: AddTarget["parent"] = null,
	) => (
		<button
			type="button"
			className="cvx-small cvx-addend"
			onClick={() => startAdd({ kind, parent, anchor: null, place: "end" })}
		>
			{label}
		</button>
	);

	const setting = (
		key: "skillsTitle" | "projectsTitle" | "experienceTitle",
		label: string,
		value: string,
	) => (
		<span className="cvx-setting">
			<span>{label}</span>
			<CvInPlace
				className="boxed"
				value={value}
				label={label}
				onSave={(next) =>
					void run(`settings:${key}`, () =>
						client.cv.updateVersion({ id: cv.id, [key]: next }),
					)
				}
			/>
		</span>
	);

	return (
		<div className="cvx-stack">
			<div className="cvx-outline-head">
				<h2 className="cvx-coltitle">This CV</h2>
				<TagFilter
					tags={usedTags}
					on={tagFilter}
					onChange={setTagFilter}
					label={tagFilter.length > 0 ? "Showing rows with:" : "Tags:"}
				/>
			</div>
			<Block
				id="header"
				title="Header"
				count={`· ${plural(headers.length, "line")}`}
				defaultClosed
			>
				<div className="cvx-rows">
					{headers.length === 0 && (
						<div className="cvx-empty">No header lines in this CV.</div>
					)}
					{headers.map((item) => (
						<ItemRow
							key={item.id}
							item={item}
							sorting={sorting}
							field="text"
							label={item.title ?? ""}
						/>
					))}
				</div>
				<CvError where="order:header" />
				{addAtEnd("header")}
			</Block>

			<Block
				id="summary"
				title="Summary"
				count={`· ${plural(summaries.length, "item")}`}
			>
				<div className="cvx-rows">
					{summaries.length === 0 && (
						<div className="cvx-empty">No summary in this CV.</div>
					)}
					{summaries.map((item) => (
						<ItemRow
							key={item.id}
							item={item}
							sorting={sorting}
							field="text"
							multiline
						/>
					))}
				</div>
				<CvError where="order:summary" />
				{addAtEnd("summary")}
			</Block>

			<Block
				id="skills"
				title="Skills"
				count={`· ${plural(skills.length, "skill")}`}
				tools={
					<>
						{setting("skillsTitle", "Title in the CV", cv.skillsTitle)}
						<span className="cvx-setting">
							<span>Leave out below</span>
							<CvInPlace
								className="boxed cvx-weight-setting"
								number={{ min: 1, max: 10 }}
								value={String(cv.skillsMinWeight)}
								label="Leave out skills lighter than this weight"
								onSave={(next) => {
									if (!validWeight(next)) {
										fail("settings:skillsMinWeight", WEIGHT_PROBLEM);
										return;
									}
									void run("settings:skillsMinWeight", () =>
										client.cv.updateVersion({
											id: cv.id,
											skillsMinWeight: Number(next),
										} satisfies CvUpdateVersionInput),
									);
								}}
							/>
						</span>
					</>
				}
			>
				<CvError where="settings:skillsTitle" />
				<CvError where="settings:skillsMinWeight" />
				{/* biome-ignore lint/a11y/noStaticElementInteractions: it only learns which tag has the focus */}
				<div
					className="cvx-tags"
					onFocus={(event) => {
						const host = event.target.closest<HTMLElement>("[data-sortable]");
						setFocusedSkill(host ? Number(host.dataset.sortable) : null);
					}}
					onBlur={() => setFocusedSkill(null)}
				>
					{skills.map((item) => (
						<SkillTag
							key={item.id}
							item={item}
							sorting={sorting}
							minWeight={cv.skillsMinWeight}
						/>
					))}
					{skills.length === 0 && (
						<div className="cvx-empty">No skills in this CV.</div>
					)}
				</div>
				<div className="cvx-tagnote muted" hidden={skills.length === 0}>
					{focused
						? usedInLine(focused)
						: `The small number is the weight. Skills lighter than ${cv.skillsMinWeight} are left out of the CV and look faded. Open a skill's menu (…) for its id, tags and to duplicate it.`}
				</div>
				<CvError where="skills" />
				<CvError where="order:skill" />
				<SkillMarks items={skills} />
				{addAtEnd("skill")}
			</Block>

			<Block
				id="experience"
				title="Experience"
				count={`· ${plural(roles.length, "role")}, ${plural(bulletsIn(roles), "bullet")}`}
				tools={setting(
					"experienceTitle",
					"Title in the CV",
					cv.experienceTitle,
				)}
			>
				<CvError where="settings:experienceTitle" />
				<div className="cvx-roles">
					{roles.length === 0 && (
						<div className="cvx-empty">No roles in this CV.</div>
					)}
					{roles.map((item) => (
						<RoleBlock key={item.id} item={item} sorting={sorting} />
					))}
				</div>
				<CvError where="order:experience" />
				{addAtEnd("experience")}
			</Block>

			<Block
				id="projects"
				title="Projects"
				count={`· ${plural(projects.length, "project")}, ${plural(bulletsIn(projects), "bullet")}`}
				tools={setting("projectsTitle", "Title in the CV", cv.projectsTitle)}
			>
				<CvError where="settings:projectsTitle" />
				<div className="cvx-roles">
					{projects.length === 0 && (
						<div className="cvx-empty">No projects in this CV.</div>
					)}
					{projects.map((item) => (
						<RoleBlock key={item.id} item={item} sorting={sorting} />
					))}
				</div>
				<CvError where="order:project" />
				{addAtEnd("project")}
			</Block>

			{highlights.length > 0 && (
				<Block
					id="highlights"
					title="Highlights"
					count={`· ${plural(highlights.length, "item")}, not shown on the CV`}
				>
					<div className="cvx-rows">
						{highlights.map((item) => (
							<ItemRow
								key={item.id}
								item={item}
								sorting={sorting}
								field="title"
							/>
						))}
					</div>
					<CvError where="order:highlight" />
					{addAtEnd("highlight")}
				</Block>
			)}
		</div>
	);
}

/** A section: a panel that collapses, remembered between visits. */
function Block({
	id,
	title,
	count,
	defaultClosed = false,
	tools,
	children,
}: {
	id: string;
	title: string;
	count: string;
	defaultClosed?: boolean;
	tools?: ReactNode;
	children: ReactNode;
}) {
	const [closed, toggle] = useCollapsed(`block:${id}`, defaultClosed);
	return (
		<section className={`panel cvx-block ${closed ? "closed" : ""}`}>
			<div className="cvx-block-head">
				<button
					type="button"
					className="cvx-chev"
					aria-expanded={!closed}
					aria-label={`${closed ? "Expand" : "Collapse"} ${title}`}
					onClick={toggle}
				/>
				<h2>{title}</h2>
				<span className="muted small">{count}</span>
				<span className="cvx-grow" />
				{tools}
			</div>
			{!closed && <div className="cvx-block-body">{children}</div>}
		</section>
	);
}
