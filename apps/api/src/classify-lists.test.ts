// The contract repeats the classifier's lists of values, because packages
// never import each other. The API imports both, so it checks they agree.

import { expect, test } from "bun:test";
import * as classify from "@exporter/classify";
import * as contract from "@exporter/contract";

test("the contract's classifier values are the classifier's (D69, proposed)", () => {
	expect(contract.BRAZIL_VERDICTS).toEqual(classify.BRAZIL_VERDICTS);
	expect(contract.DEGREE_LEVELS).toEqual(classify.DEGREE_LEVELS);
	expect(contract.HIRING_MODELS).toEqual(classify.HIRING_MODELS);
	expect(contract.SENIORITIES).toEqual(classify.SENIORITIES);
	expect(contract.ROLE_FAMILIES).toEqual(classify.ROLE_FAMILIES);
	expect(contract.REMOTE_SCOPES).toEqual(classify.REMOTE_SCOPES);
	expect(contract.WORKPLACES).toEqual(classify.WORKPLACES);
});
