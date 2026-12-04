// `study.suggestTopics` (ST6): the app's suggestion of a topic for a debrief
// question. A pure word-overlap score between the question and each topic's
// slug words, title and demand quotes, stop words removed. No AI, so the
// suggestion stays mechanical and explainable: it returns the words matched.

/** At most this many topics come back. */
export const SUGGEST_MAX = 3;

const STOP_WORDS = new Set(
	`a an and are as at be but by can could did do does for from had has have how i if in into is it its me my of on or our so than that the their them then there these they this to us was we were what when where which who why will with would you your about after again all also any been before being between both each few further here just more most much no nor not now off once only other over own same should some such too under until up very via vs yet tell talk explain describe`.split(
		" ",
	),
);

/** The distinct content words of a text: lower case, letters and digits, stop words out. */
export function contentWords(text: string): string[] {
	const words = text
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
	return [...new Set(words)];
}

export type SuggestTopic = {
	slug: string;
	title: string;
	quotes: readonly string[];
};

export type Suggestion = { slug: string; title: string; matched: string[] };

/**
 * Up to 3 topics for a question, best first: a word of the slug or title
 * counts 2, a word only in a demand quote 1; ties by more words matched,
 * then slug. A topic matching no word is left out.
 */
export function suggestTopics(
	text: string,
	topics: readonly SuggestTopic[],
): Suggestion[] {
	const words = contentWords(text);
	const scored = topics.flatMap((topic) => {
		const strong = new Set([
			...contentWords(topic.slug.replaceAll("-", " ")),
			...contentWords(topic.title),
		]);
		const weak = new Set(topic.quotes.flatMap((q) => contentWords(q)));
		const matched = words.filter((w) => strong.has(w) || weak.has(w));
		if (matched.length === 0) return [];
		const score = matched.reduce((s, w) => s + (strong.has(w) ? 2 : 1), 0);
		return [{ slug: topic.slug, title: topic.title, matched, score }];
	});
	return scored
		.sort(
			(a, b) =>
				b.score - a.score ||
				b.matched.length - a.matched.length ||
				a.slug.localeCompare(b.slug),
		)
		.slice(0, SUGGEST_MAX)
		.map(({ score: _, ...s }) => s);
}
