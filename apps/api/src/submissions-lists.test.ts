// The contract repeats the submissions package's lists of values, because
// packages never import each other. The API imports both, so it checks they
// agree.

import { expect, test } from "bun:test";
import * as contract from "@exporter/contract";
import * as submissions from "@exporter/submissions";

test("the contract's submission values are the submissions package's", () => {
	expect(contract.STAGES).toEqual(submissions.STAGES);
	expect(contract.FIELD_TYPES).toEqual(submissions.FIELD_TYPES);
	expect(contract.APPLY_ACTIONS).toEqual(submissions.APPLY_ACTIONS);
	expect(contract.ORIGINS).toEqual(submissions.ORIGINS);
	expect(contract.MONEY_PERIODS).toEqual(submissions.MONEY_PERIODS);
	expect(contract.ATTEMPT_KINDS).toEqual(submissions.ATTEMPT_KINDS);
	expect(contract.ATTEMPT_DRIVERS).toEqual(submissions.ATTEMPT_DRIVERS);
	expect(contract.ATTEMPT_OUTCOMES).toEqual(submissions.ATTEMPT_OUTCOMES);
});
