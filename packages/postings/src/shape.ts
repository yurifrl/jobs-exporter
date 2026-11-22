// The posting shape every plugin's `normalize` returns. See "Plugins" and
// "Data model" in docs/designs/exporter-v1.md. Plugins build it with the
// readers in `./readers/`, and `storeRecords` checks it before writing.

import { z } from "zod";

export const WORKPLACES = ["remote", "hybrid", "onsite", "unknown"] as const;
export type Workplace = (typeof WORKPLACES)[number];

/** `exact`: a full timestamp. `day`: a date only. `relative`: from an age such as "3 hours ago". */
export const DATE_PRECISIONS = ["exact", "day", "relative"] as const;
export type DatePrecision = (typeof DATE_PRECISIONS)[number];

const text = z.string().trim().min(1);

export const Posting = z
	.object({
		/** `linkedin`, `greenhouse`, ... The plugin's `source`. */
		source: text,
		/** The source's own ID for the posting, never the provider's. */
		sourcePostingId: text,
		/** The posting's page. */
		url: z.url({ protocol: /^https?$/ }),
		/** Where to apply, when the source gives it. */
		applyUrl: z.url({ protocol: /^https?$/ }).nullable(),
		title: text,
		company: text,
		/** As the source wrote it. */
		locationText: z.string().nullable(),
		workplace: z.enum(WORKPLACES),
		postedAt: z.date().nullable(),
		/** Null exactly when `postedAt` is null. */
		postedPrecision: z.enum(DATE_PRECISIONS).nullable(),
		/** Yearly amounts, in `payCurrency`. */
		payMin: z.number().int().nonnegative().nullable(),
		payMax: z.number().int().nonnegative().nullable(),
		/** ISO 4217 code, for example `USD` or `BRL`. */
		payCurrency: z
			.string()
			.regex(/^[A-Z]{3}$/)
			.nullable(),
		/** The original pay wording. */
		payText: z.string().nullable(),
		/** Plain text, never HTML. */
		description: z.string(),
	})
	.refine((p) => (p.postedAt === null) === (p.postedPrecision === null), {
		message: "postedAt and postedPrecision are both set or both null",
		path: ["postedPrecision"],
	})
	.refine(
		(p) => p.payMin === null || p.payMax === null || p.payMin <= p.payMax,
		{ message: "payMin is more than payMax", path: ["payMin"] },
	);

export type Posting = z.infer<typeof Posting>;
