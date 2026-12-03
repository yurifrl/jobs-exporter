// The queue in front of an exercise engine (ST5, §3 "Queue"): one job at a
// time, in arrival order, with at most `capacity` jobs held (the running one
// included), a longest wait, and a per-minute limit on the evaluations of
// limited calls (answers and runs; page gates are bounded by their own caps).
// A job that cannot be taken is refused with `EngineBusy` at once.
import { EngineBusy } from "@exporter/study";

export type QueueOptions = {
	/** Jobs held at once, the running one included. */
	capacity: number;
	/** The longest a job waits for its turn before it is refused. */
	waitMs: number;
	/** Evaluations of limited calls in any 60 s. */
	perMinute: number;
	now?: () => number;
};

export const QUEUE_DEFAULTS: QueueOptions = {
	capacity: 8,
	waitMs: 10_000,
	perMinute: 60,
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
	/** When each recent limited evaluation was counted. */
	private readonly counted: number[] = [];

	constructor(options: Partial<QueueOptions> = {}) {
		this.options = { ...QUEUE_DEFAULTS, ...options };
		this.now = options.now ?? Date.now;
	}

	/** Jobs held now, the running one included. */
	get size(): number {
		return this.waiting.length + (this.running ? 1 : 0);
	}

	/**
	 * Runs `task` in its turn. `evaluations` counts toward the per-minute
	 * limit when it is above zero.
	 */
	async schedule<T>(task: () => Promise<T>, evaluations = 0): Promise<T> {
		if (this.size >= this.options.capacity) {
			throw new EngineBusy(
				`engine_busy: ${this.size} exercises are already queued; try again shortly`,
			);
		}
		if (evaluations > 0) this.count(evaluations);
		// The running job hands its turn straight to the next, so no newcomer
		// can slip in between.
		if (this.running) await this.turn();
		else this.running = true;
		try {
			return await task();
		} finally {
			const next = this.waiting.shift();
			if (next) next.start();
			else this.running = false;
		}
	}

	private count(evaluations: number): void {
		const now = this.now();
		while (
			this.counted.length > 0 &&
			(this.counted[0] as number) <= now - 60_000
		)
			this.counted.shift();
		if (this.counted.length + evaluations > this.options.perMinute) {
			throw new EngineBusy(
				`engine_busy: at most ${this.options.perMinute} exercise queries a minute; try again shortly`,
			);
		}
		for (let i = 0; i < evaluations; i++) this.counted.push(now);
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
