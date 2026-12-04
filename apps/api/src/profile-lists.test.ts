// The contract repeats the profile package's lists of values (and the
// submissions package repeats them too), because packages never import each
// other. The API imports all three, so it checks they agree.

import { expect, test } from "bun:test";
import * as contract from "@exporter/contract";
import * as profile from "@exporter/profile";
import * as submissions from "@exporter/submissions";

test("the profile package's values are the contract's and the submissions package's", () => {
	expect(profile.FIELD_TYPES).toEqual(contract.FIELD_TYPES);
	expect(profile.FIELD_TYPES).toEqual(submissions.FIELD_TYPES);
	expect(profile.ORIGINS).toEqual(contract.ORIGINS);
	expect(profile.ORIGINS).toEqual(submissions.ORIGINS);
	expect(profile.MONEY_PERIODS).toEqual(contract.MONEY_PERIODS);
	expect(profile.MONEY_PERIODS).toEqual(submissions.MONEY_PERIODS);
	expect(profile.VALUE_PARTS).toEqual(submissions.VALUE_PARTS);
	// ST6: the story bank's competencies.
	expect([...profile.COMPETENCIES]).toEqual([...contract.COMPETENCIES]);
});
