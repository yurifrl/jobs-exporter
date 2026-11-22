// `schedules.list`: the Temporal Schedules the app keeps. See schedules.ts.

import type { Schedules } from "../schedules.ts";
import { os } from "./base.ts";

export function schedulesRouter(schedules: Schedules | undefined) {
	return {
		list: os.schedules.list.handler(async () =>
			schedules === undefined
				? { schedules: [], error: "Schedules are not set up in this process" }
				: schedules.list(),
		),
	};
}
