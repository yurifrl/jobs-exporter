// The queue in front of an exercise engine (ST5, §3 "Queue"): one job at a
// time, in arrival order, with at most `capacity` jobs held (the running one
// included) and a longest wait. Two per-minute budgets count evaluations:
// the owner's (answers and runs from the page or the CLI) and the AI
// callers' (MCP, chat and agents: their answers, runs, page gates and
// dataset loads). AI callers hold at most `aiPlaces` places, so the owner
// always finds room and is never refused because of AI load. A budget is
// checked on arrival and counted when the job starts, so a wait that ends in
// a refusal costs nothing. A job that cannot be taken is refused with
// `EngineBusy`.
import { type EngineBudget, EngineBusy } from "@exporter/study";

export type QueueOptions = {
	/** Jobs held at once, the running one included. */
	capacity: number;
	/** The most places AI callers hold at once (half the capacity by default). */
	aiPlaces: number;
	/** The longest a job waits for its turn before it is refused. */
	waitMs: number;
	/** The owner's counted evaluations in any 60 s. */
	perMinute: number;
	/** AI callers' evaluations in any 60 s. */
	aiPerMinute: number;
	now?: () => number;
};

export const QUEUE_DEFAULTS: Omit<QueueOptions, "aiPlaces"> = {
	capacity: 8,
	waitMs: 10_000,
	perMinute: 60,
	aiPerMinute: 30,
};

type Waiting = {
	start: () => void;
	timer: ReturnType<typeof setTimeout>;
};

export class EngineQueue {
	private readonly options: QueueOptions;
	private readonly now: () => number;
	private running = false;
	private readonly waiting: Waiting[] = [];
	/** Places AI callers hold now, waiting or running. */
	private aiHeld = 0;
	/** When each recent counted evaluation started, per budget. */
	private readonly counted: Record<"owner" | "ai", number[]> = {
		owner: [],
		ai: [],
	};

	constructor(options: Partial<QueueOptions> = {}) {
		const capacity = options.capacity ?? QUEUE_DEFAULTS.capacity;
		this.options = {
			...QUEUE_DEFAULTS,
			aiPlaces: Math.floor(capacity / 2),
			...options,
		};
		this.now = options.now ?? Date.now;
	}

	/** Jobs held now, the running one included. */
	get size(): number {
		return this.waiting.length + (this.running ? 1 : 0);
	}

	/**
	 * Runs `task` in its turn. `budget` says whose per-minute budget its
	 * `evaluations` count toward ("none": not counted, the owner's places).
	 */
	async schedule<T>(
		task: () => Promise<T>,
		{
			budget = "none",
			evaluations = 0,
		}: { budget?: EngineBudget; evaluations?: number } = {},
	): Promise<T> {
		const ai = budget === "ai";
		if (this.size >= this.options.capacity)
			throw new EngineBusy(
				`engine_busy: ${this.size} exercises are already queued; try again shortly`,
			);
		if (ai && this.aiHeld >= this.options.aiPlaces)
			throw new EngineBusy(
				`engine_busy: AI callers already hold ${this.aiHeld} of the exercise engine's places; try again shortly`,
			);
		this.check(budget, evaluations);
		if (ai) this.aiHeld++;
		try {
			// The running job hands its turn straight to the next, so no
			// newcomer can slip in between.
			if (this.running) await this.turn();
			else this.running = true;
		} catch (error) {
			if (ai) this.aiHeld--;
			throw error;
		}
		try {
			this.check(budget, evaluations);
			if (budget !== "none")
				for (let i = 0; i < evaluations; i++)
					this.counted[budget].push(this.now());
			return await task();
		} finally {
			if (ai) this.aiHeld--;
			const next = this.waiting.shift();
			if (next) next.start();
			else this.running = false;
		}
	}

	/** Refuses when `evaluations` more would pass the budget's per-minute limit. */
	private check(budget: EngineBudget, evaluations: number): void {
		if (budget === "none" || evaluations <= 0) return;
		const counted = this.counted[budget];
		const now = this.now();
		while (counted.length > 0 && (counted[0] as number) <= now - 60_000)
			counted.shift();
		const limit =
			budget === "ai" ? this.options.aiPerMinute : this.options.perMinute;
		if (counted.length + evaluations > limit)
			throw new EngineBusy(
				budget === "ai"
					? `engine_busy: AI callers may run at most ${limit} exercise queries a minute; try again shortly`
					: `engine_busy: at most ${limit} exercise queries a minute; try again shortly`,
			);
	}

	private turn(): Promise<void> {
		return new Promise((resolve, reject) => {
			const entry: Waiting = {
				start: () => {
					clearTimeout(entry.timer);
					resolve();
				},
				timer: setTimeout(() => {
					const at = this.waiting.indexOf(entry);
					if (at >= 0) this.waiting.splice(at, 1);
					reject(
						new EngineBusy(
							`engine_busy: waited ${this.options.waitMs} ms for the exercise engine; try again shortly`,
						),
					);
				}, this.options.waitMs),
			};
			this.waiting.push(entry);
		});
	}
}
