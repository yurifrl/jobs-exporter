// Store tests against a real Postgres (see testdb.ts). Skipped, with a
// message, when TEST_DATABASE_URL is not set.

import { describe, expect, it } from "vitest";
import { STEP_TEXT_LIMIT } from "./loop.ts";
import {
	addModelStep,
	addStep,
	countChildRuns,
	countRunning,
	createRun,
	createRunIfRoom,
	finishRun,
	getRun,
	listRuns,
	listSteps,
	workflowIdOf,
} from "./store.ts";
import { databaseUrl, useDatabase } from "./testdb.ts";

const NOW = new Date("2026-11-22T10:00:00Z");
const LATER = new Date("2026-11-22T10:05:00Z");

const NEW = {
	agent: "field-filler",
	startedBy: "page" as const,
	submissionId: 12,
	inputs: [{ name: "submissionId", value: "12" }],
};

describe.skipIf(!databaseUrl)("agent runs (Postgres)", () => {
	const state = useDatabase();

	it("records a run with its inputs and its workflow's ID", async () => {
		const run = await createRun(state.db, NEW, NOW);
		expect(run).toMatchObject({
			agent: "field-filler",
			status: "running",
			answer: null,
			error: null,
			parentRunId: null,
			submissionId: 12,
			startedBy: "page",
			workflowId: workflowIdOf(run.id),
			steps: 0,
			inputTokens: 0,
			outputTokens: 0,
			startedAt: NOW,
			finishedAt: null,
			inputs: [{ name: "submissionId", value: "12" }],
		});
		expect(run.workflowId).toBe(`agent-run-${run.id}`);
		expect(await getRun(state.db, run.id)).toEqual(run);
		expect(await getRun(state.db, 999)).toBeNull();
	});

	it("counts the child runs of a whole tree from any run in it, and none for a lone run", async () => {
		const root = await createRun(state.db, NEW, NOW);
		const other = await createRun(state.db, NEW, NOW);
		expect(await countChildRuns(state.db, root.id)).toBe(0);
		const a = await createRun(
			state.db,
			{ ...NEW, startedBy: "agent", parentRunId: root.id },
			NOW,
		);
		await createRun(
			state.db,
			{ ...NEW, startedBy: "agent", parentRunId: root.id },
			NOW,
		);
		const grand = await createRun(
			state.db,
			{ ...NEW, startedBy: "agent", parentRunId: a.id },
			NOW,
		);
		for (const id of [root.id, a.id, grand.id]) {
			expect(await countChildRuns(state.db, id)).toBe(3);
		}
		expect(await countChildRuns(state.db, other.id)).toBe(0);
		expect(await countChildRuns(state.db, 999)).toBe(0);
	});

	it("starts a top-level run only while fewer than the limit are running, children not counted", async () => {
		const first = await createRunIfRoom(state.db, NEW, NOW, 2);
		expect(first.ok).toBe(true);
		const second = await createRunIfRoom(state.db, NEW, NOW, 2);
		expect(second.ok).toBe(true);
		if (!first.ok || !second.ok) return;
		// A child of a running run is not another run at once.
		await createRun(
			state.db,
			{ ...NEW, startedBy: "agent", parentRunId: first.run.id },
			NOW,
		);
		expect(await countRunning(state.db)).toBe(2);
		const refused = await createRunIfRoom(state.db, NEW, NOW, 2);
		expect(refused).toEqual({ ok: false, running: 2 });
		expect(await listRuns(state.db)).toHaveLength(3);
		await finishRun(state.db, first.run.id, { status: "done" }, LATER);
		expect((await createRunIfRoom(state.db, NEW, NOW, 2)).ok).toBe(true);
	});

	it("never starts more runs than the limit when many ask at once", async () => {
		const results = await Promise.all(
			Array.from({ length: 8 }, () => createRunIfRoom(state.db, NEW, NOW, 3)),
		);
		expect(results.filter((r) => r.ok)).toHaveLength(3);
		expect(await countRunning(state.db)).toBe(3);
	});

	it("numbers the steps in order, counts model calls and tokens, and clips the texts", async () => {
		const run = await createRun(state.db, NEW, NOW);
		await addModelStep(
			state.db,
			run.id,
			{ text: "I will look.", inputTokens: 100, outputTokens: 20 },
			NOW,
		);
		await addStep(
			state.db,
			run.id,
			{
				kind: "tool",
				name: "submissions.get",
				request: '{"id":12}',
				result: "x".repeat(5000),
				ok: true,
			},
			NOW,
		);
		await addModelStep(
			state.db,
			run.id,
			{ text: "Done.", inputTokens: 150, outputTokens: 10 },
			LATER,
		);
		const steps = await listSteps(state.db, run.id);
		expect(steps.map((s) => [s.number, s.kind, s.name, s.ok])).toEqual([
			[1, "model", null, true],
			[2, "tool", "submissions.get", true],
			[3, "model", null, true],
		]);
		expect(steps[1]?.result).toHaveLength(STEP_TEXT_LIMIT);
		expect(await getRun(state.db, run.id)).toMatchObject({
			steps: 2,
			inputTokens: 250,
			outputTokens: 30,
		});
	});

	it("links a child run to its step and its parent", async () => {
		const parent = await createRun(state.db, NEW, NOW);
		const child = await createRun(
			state.db,
			{
				agent: "answer-writer",
				startedBy: "agent",
				parentRunId: parent.id,
				submissionId: 12,
				inputs: [],
			},
			NOW,
		);
		const step = await addStep(
			state.db,
			parent.id,
			{
				kind: "agent",
				name: "answer-writer",
				result: "an answer",
				ok: true,
				childRunId: child.id,
			},
			NOW,
		);
		expect(step.childRunId).toBe(child.id);
		expect(child.parentRunId).toBe(parent.id);
		await expect(
			addStep(
				state.db,
				parent.id,
				{ kind: "tool", result: "", ok: true, childRunId: child.id },
				NOW,
			),
		).rejects.toThrow();
	});

	it("finishes a run once; a later finish does not overwrite a cancel", async () => {
		const run = await createRun(state.db, NEW, NOW);
		const cancelled = await finishRun(
			state.db,
			run.id,
			{ status: "cancelled" },
			LATER,
		);
		expect(cancelled).toMatchObject({
			status: "cancelled",
			finishedAt: LATER,
			answer: null,
		});
		expect(
			await finishRun(
				state.db,
				run.id,
				{ status: "done", answer: "late" },
				LATER,
			),
		).toBeNull();
		expect(await getRun(state.db, run.id)).toMatchObject({
			status: "cancelled",
			answer: null,
		});
	});

	it("keeps the answer or the error of a finished run", async () => {
		const done = await createRun(state.db, NEW, NOW);
		await finishRun(
			state.db,
			done.id,
			{ status: "done", answer: "All set." },
			LATER,
		);
		const failed = await createRun(state.db, NEW, NOW);
		await finishRun(
			state.db,
			failed.id,
			{ status: "failed", error: "the model is not configured" },
			LATER,
		);
		expect(await getRun(state.db, done.id)).toMatchObject({
			status: "done",
			answer: "All set.",
			error: null,
		});
		expect(await getRun(state.db, failed.id)).toMatchObject({
			status: "failed",
			error: "the model is not configured",
		});
	});

	it("lists runs newest first, by agent or submission, with a limit", async () => {
		const a = await createRun(state.db, NEW, NOW);
		const b = await createRun(
			state.db,
			{ agent: "cv-tailor", startedBy: "chat", submissionId: 7, inputs: [] },
			NOW,
		);
		const c = await createRun(state.db, NEW, NOW);
		expect((await listRuns(state.db)).map((r) => r.id)).toEqual([
			c.id,
			b.id,
			a.id,
		]);
		expect(
			(await listRuns(state.db, { agent: "field-filler" })).map((r) => r.id),
		).toEqual([c.id, a.id]);
		expect(
			(await listRuns(state.db, { submissionId: 7 })).map((r) => r.id),
		).toEqual([b.id]);
		expect(await listRuns(state.db, { limit: 1 })).toHaveLength(1);
		expect((await listRuns(state.db))[2]?.inputs).toEqual([
			{ name: "submissionId", value: "12" },
		]);
	});

	it("deletes a run's inputs and steps with it, and keeps a child whose parent is deleted", async () => {
		const parent = await createRun(state.db, NEW, NOW);
		const child = await createRun(
			state.db,
			{ agent: "x", startedBy: "agent", parentRunId: parent.id, inputs: [] },
			NOW,
		);
		await addStep(
			state.db,
			parent.id,
			{ kind: "tool", result: "", ok: true },
			NOW,
		);
		await state.client.unsafe(`delete from agent_runs where id = ${parent.id}`);
		expect(await listSteps(state.db, parent.id)).toEqual([]);
		expect((await getRun(state.db, child.id))?.parentRunId).toBeNull();
	});

	it("refuses a status that is not allowed, and a finish time that does not match", async () => {
		const run = await createRun(state.db, NEW, NOW);
		await expect(
			state.client.unsafe(
				`update agent_runs set status = 'paused' where id = ${run.id}`,
			),
		).rejects.toThrow();
		await expect(
			state.client.unsafe(
				`update agent_runs set status = 'done' where id = ${run.id}`,
			),
		).rejects.toThrow();
	});
});
