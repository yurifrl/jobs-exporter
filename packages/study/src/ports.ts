// What the study package needs from the profile and the CV (ST6), given by
// the caller as `Tracker` is: the API implements them on `packages/profile`
// and `packages/cv`. The study package imports neither.

/** A story of the story bank, as the study package reads it. */
export type BankStory = {
	id: number;
	title: string;
	situation: string;
	task: string;
	action: string;
	result: string;
	competencies: string[];
	cvItemId: number | null;
	/** `ai` for a draft Claude wrote. */
	origin: "user" | "ai";
	originNote: string | null;
	/** False for an AI draft the user has not reviewed: never used as theirs. */
	reviewed: boolean;
	reviewedAt: Date | null;
	createdAt: Date;
	updatedAt: Date;
};

export type StoryBank = {
	/** These stories, reviewed or not; unknown IDs are left out. */
	stories(ids: number[]): Promise<BankStory[]>;
	/** Every reviewed story, by ID. */
	reviewed(): Promise<BankStory[]>;
};

/** One CV item as a probe or a topic's CV evidence reads it. */
export type CvLine = {
	id: number;
	slug: string;
	kind: string;
	/** The experience or project a bullet belongs to; null otherwise. */
	parentId: number | null;
	/** Order among the items of the same kind and parent. */
	position: number;
	title: string | null;
	text: string | null;
	/** `claude` until the user writes or accepts it: not their claim before. */
	contentBy: "user" | "claude";
	/** Whether any CV picks it (a settled pick, not one Claude proposed). */
	picked: boolean;
};

export type CvLibrary = {
	/** These items; unknown IDs are left out. */
	items(ids: number[]): Promise<CvLine[]>;
};

/** Neither port: no story and no CV item (the study tests, or a caller without them). */
export const NO_STORIES: StoryBank = {
	stories: async () => [],
	reviewed: async () => [],
};
export const NO_CV: CvLibrary = { items: async () => [] };

/** Lower case, whitespace collapsed: two texts that read the same compare equal. */
export function textKey(text: string): string {
	return text.trim().toLowerCase().replace(/\s+/g, " ");
}

/** A CV line's title and text as one string: what a probe was written against. */
export function lineText(line: Pick<CvLine, "title" | "text">): string {
	return [line.title, line.text].filter((t) => t).join("\n");
}
