// The contract repeats the CV package's lists of values, because packages
// never import each other. The API imports both, so it checks they agree.

import { expect, test } from "bun:test";
import * as contract from "@exporter/contract";
import * as cv from "@exporter/cv";

test("the CV package's kinds and templates are the contract's", () => {
	expect(cv.KINDS).toEqual(contract.CV_KINDS);
	expect([...cv.TEMPLATE_NAMES]).toEqual([...contract.CV_TEMPLATES]);
});
