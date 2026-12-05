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
	type ApplicationStudy,
	type AskedQuestion,
	type CompanyStudy,
	companyView,
	type SharedTopic,
} from "./company.ts";
export {
	type DatasetWithUse,
	listDatasets,
	putDataset,
} from "./datasets.ts";
export { dayBounds, dayOf } from "./day.ts";
export {
	type Debrief,
	type DebriefInput,
	type DebriefQuestion,
	deleteDebrief,
	impliedStage,
	loadDebriefs,
	recordDebrief,
	tagQuestion,
	updateDebrief,
} from "./debriefs.ts";
export {
	type InterviewRow,
	listTopicRows,
	setDemand,
	setInterview,
	type TopicRow,
} from "./demand.ts";
export {
	blockDates,
	buildEntries,
	type DatesCache,
	ENTRY_GROUPS,
	type Entry,
	homeParts,
	library,
} from "./entries.ts";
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
	type DebriefDue,
	home,
	minutesByDay,
	type Preview,
	type TopicSummary,
	topicSummaries,
} from "./home.ts";
export {
	getLayout,
	HOME_COMPONENTS,
	listStars,
	setLayout,
	star,
} from "./layout.ts";
export {
	deletePage,
	getPage,
	patchPage,
	putPage,
	type StoredPage,
} from "./pages.ts";
export type {
	BankStory,
	CvLibrary,
	CvLine,
	StoryBank,
} from "./ports.ts";
export {
	type LastPractice,
	lastPractice,
	pickStories,
	practice,
} from "./practice.ts";
export {
	addProbes,
	listProbes,
	PROBE_KINDS,
	type Probe,
	retireProbe,
} from "./probes.ts";
export { progress } from "./progress.ts";
export { StudyNotFound, StudyRefusal, VersionConflict } from "./refusal.ts";
export {
	type Available,
	MOCK_MINUTES,
	nextSession,
	type Session,
	type SessionScope,
} from "./session.ts";
export { loadSnapshot, type Snapshot } from "./snapshot.ts";
export { listSources, putSources, type SourceRow } from "./sources.ts";
export { type Suggestion, suggestTopics } from "./suggest.ts";
export {
	AI_CALLERS,
	ATTENDED,
	DATASET_KINDS,
	FLAG_RESOLUTIONS,
	OUTCOMES,
	type Outcome,
	ROUND_KINDS,
	type RoundKind,
	SOURCE_TIERS,
	STAGES,
	STARTED_BY,
	studyAttempts,
	studyCards,
	studyDatasets,
	studyDebriefQuestions,
	studyDebriefs,
	studyFlags,
	studyHomeLayout,
	studyInterviewStories,
	studyInterviews,
	studyPageRevisions,
	studyPages,
	studyPractice,
	studyProbes,
	studyReviews,
	studySources,
	studyStars,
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
