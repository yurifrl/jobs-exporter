// The study package's public surface: what `apps/api` uses (the router, its
// tests, the test database and the list checks). Everything else stays
// inside the package.
export { answer, runExercise } from "./attempts.ts";
export {
	addCards,
	type CardWithTopic,
	deleteCard,
	grade,
	listCards,
	resetProgress,
	retireCard,
} from "./cards.ts";
export {
	type DatasetWithUse,
	listDatasets,
	putDataset,
} from "./datasets.ts";
export {
	type InterviewRow,
	setDemand,
	setInterview,
	type TopicRow,
} from "./demand.ts";
export {
	type EngineBudget,
	EngineBusy,
	type Engines,
	EngineUnavailable,
	type ExerciseRun,
	prepareExercises,
	type SqlEngine,
	type SqlRun,
	type SqlStatement,
} from "./exercises.ts";
export {
	FIXTURE_DATASET,
	FIXTURE_DRILL_SOURCE,
	FIXTURE_DRILL_TOPIC,
	FIXTURE_ROOM,
	FIXTURE_SHELL_DATASET,
	FIXTURE_SOURCES,
	FIXTURE_SPEAKERS,
	FIXTURE_SQL_DATASET,
	FIXTURE_TOPICS,
	fixtureCards,
	fixtureDiagram,
	fixtureDrillCards,
	fixtureDrillPage,
	fixtureExercisePage,
	fixturePage,
	fixturePlaylists,
	fixtureReading,
} from "./fixtures.ts";
export { addFlag, type FlagWithTopic, listFlags } from "./flags.ts";
export {
	type ClipVideo,
	FOSDEM_SUBTITLES_FROM,
	fosdemMedia,
	fosdemMediaUrl,
	fosdemTalkUrl,
} from "./fosdem.ts";
export { RATINGS, type RatingName } from "./fsrs.ts";
export {
	home,
	minutesByDay,
	type TopicSummary,
	topicSummaries,
} from "./home.ts";
export {
	deletePage,
	getPage,
	patchPage,
	putPage,
	type StoredPage,
} from "./pages.ts";
export { progress } from "./progress.ts";
export { StudyNotFound, StudyRefusal, VersionConflict } from "./refusal.ts";
export { type Available, nextSession, type Session } from "./session.ts";
export { loadSnapshot, type Snapshot } from "./snapshot.ts";
export { listSources, putSources, type SourceRow } from "./sources.ts";
export {
	AI_CALLERS,
	ATTENDED,
	DATASET_KINDS,
	FLAG_RESOLUTIONS,
	SOURCE_TIERS,
	STAGES,
	STARTED_BY,
	studyAttempts,
	studyCards,
	studyDatasets,
	studyFlags,
	studyInterviews,
	studyPageRevisions,
	studyPages,
	studyReviews,
	studySources,
	studyTopics,
} from "./tables.ts";
export type { TrackedSubmission, Tracker } from "./tracker.ts";
export {
	type Cue,
	parseVtt,
	TRANSCRIPT_CHARS_MAX,
	TRANSCRIPT_CUES_MAX,
	windowCues,
} from "./transcript.ts";
