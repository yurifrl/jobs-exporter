// Eligibility readers: where a posting hires (`readRemoteScope`) and whether
// it asks for a degree (`readDegree`). Both are worked out when a posting is
// stored (D64, proposed) so filters and SQL can use them.
//
// The rule from Yuri: a role is only treated as closed to Brazil when the
// posting says so plainly. A remote job board's location field ("USA",
// "Europe Only", "Canada, USA") is the board's hiring region, so it counts as
// plain. Free text counts only for strong phrases ("US only", "must reside in
// the United States"). When nothing says, the scope is `unknown`, which the
// "open to Brazil" filter keeps.

import type { Workplace } from "../shape.ts";

export const REMOTE_SCOPES = [
	"worldwide",
	"americas",
	"latam",
	"brazil-ok",
	"us-only",
	"eu-only",
	"other",
	"unknown",
] as const;
export type RemoteScope = (typeof REMOTE_SCOPES)[number];

/** The scopes the "open to Brazil" filter keeps. */
export const OPEN_TO_BRAZIL: readonly RemoteScope[] = [
	"worldwide",
	"americas",
	"latam",
	"brazil-ok",
	"unknown",
];

export const DEGREE_REQUIREMENTS = ["yes", "no", "unknown"] as const;
export type DegreeRequirement = (typeof DEGREE_REQUIREMENTS)[number];

export type ScopeInput = {
	locationText: string | null;
	workplace: Workplace;
	title?: string;
	description?: string;
};

type Region =
	| "remote"
	| "brazil"
	| "latam"
	| "americas"
	| "world"
	| "us"
	| "eu"
	| "other";

const BRAZIL =
	/\b(brazil|brasil|br|s[aã]o paulo|rio de janeiro|campinas|florian[oó]polis|belo horizonte|curitiba|porto alegre|recife|bras[ií]lia|s[aã]o jos[eé] dos campos|ribeir[aã]o preto)\b/;
const LATAM = /\b(latam|latin america|south america|am[eé]rica latina)\b/;
const AMERICAS = /\b(americas|western hemisphere)\b/;

/** Two-letter state codes: only a whole segment ("Seattle, WA") counts. */
const US_STATE_CODE =
	/^(al|ak|az|ar|ca|co|ct|de|fl|ga|hi|id|il|in|ia|ks|ky|la|me|md|ma|mi|mn|ms|mo|mt|ne|nv|nh|nj|nm|ny|nc|nd|oh|ok|or|pa|ri|sc|sd|tn|tx|ut|vt|va|wa|wv|wi|wy|dc)$/;

// Names found anywhere in a segment, as whole words.
const US_NAMES = [
	"us",
	"usa",
	"u\\.s\\.a?",
	"united states( of america)?",
	"america",
	"california",
	"texas",
	"new york",
	"florida",
	"washington",
	"colorado",
	"massachusetts",
	"illinois",
	"virginia",
	"georgia",
	"oregon",
	"arizona",
	"utah",
	"ohio",
	"michigan",
	"minnesota",
	"pennsylvania",
	"north carolina",
	"tennessee",
	"san francisco",
	"sf",
	"nyc",
	"chicago",
	"seattle",
	"austin",
	"boston",
	"los angeles",
	"denver",
	"atlanta",
	"charlotte",
	"miami",
	"dallas",
	"houston",
	"san antonio",
	"san diego",
	"san jose",
	"portland",
	"philadelphia",
	"minneapolis",
	"tampa",
	"salt lake city",
	"phoenix",
	"detroit",
	"nashville",
	"raleigh",
	"pittsburgh",
	"arlington",
	"boise",
	"bay area",
	"silicon valley",
	"palo alto",
	"mountain view",
	"menlo park",
	"sunnyvale",
	"brooklyn",
	"manhattan",
];
const EU_NAMES = [
	"europe",
	"eu",
	"european union",
	"emea",
	"uk",
	"u\\.k\\.",
	"gb",
	"united kingdom",
	"great britain",
	"england",
	"scotland",
	"wales",
	"ireland",
	"germany",
	"deutschland",
	"france",
	"spain",
	"portugal",
	"italy",
	"netherlands",
	"belgium",
	"luxembourg",
	"poland",
	"sweden",
	"norway",
	"denmark",
	"finland",
	"iceland",
	"austria",
	"switzerland",
	"ch",
	"hungary",
	"croatia",
	"greece",
	"romania",
	"serbia",
	"slovakia",
	"slovenia",
	"czechia",
	"czech republic",
	"bulgaria",
	"estonia",
	"latvia",
	"lithuania",
	"lt",
	"cyprus",
	"malta",
	"ukraine",
	"cet",
	"cest",
	"london",
	"berlin",
	"paris",
	"madrid",
	"barcelona",
	"lisbon",
	"porto",
	"amsterdam",
	"rotterdam",
	"dublin",
	"warsaw",
	"krakow",
	"munich",
	"m[uü]nchen",
	"hamburg",
	"frankfurt",
	"vienna",
	"z[uü]rich",
	"geneva",
	"stockholm",
	"copenhagen",
	"helsinki",
	"oslo",
	"prague",
	"budapest",
	"bucharest",
	"milan",
	"rome",
	"brussels?",
	"ghent",
	"vilnius",
	"riga",
	"tallinn",
	"harju maakond",
	"athens",
	"belgrade",
	"zagreb",
	"sofia",
	"kyiv",
	"edinburgh",
	"glasgow",
	"manchester",
	"cambridge",
];
const OTHER_NAMES = [
	"canada",
	"mexico",
	"australia",
	"new zealand",
	"nz",
	"india",
	"philippines",
	"singapore",
	"sg",
	"asia",
	"apac",
	"oceania",
	"uae",
	"united arab emirates",
	"israel",
	"japan",
	"jp",
	"south korea",
	"korea",
	"kr",
	"hong kong",
	"hk",
	"china",
	"cn",
	"taiwan",
	"tw",
	"thailand",
	"vietnam",
	"vn",
	"indonesia",
	"malaysia",
	"pakistan",
	"bangladesh",
	"sri lanka",
	"nigeria",
	"kenya",
	"south africa",
	"africa",
	"egypt",
	"turkey",
	"t[uü]rkiye",
	"saudi arabia",
	"qatar",
	"middle east",
	"north america",
	"namer",
	"argentina",
	"chile",
	"colombia",
	"peru",
	"uruguay",
	"paraguay",
	"bolivia",
	"ecuador",
	"venezuela",
	"costa rica",
	"heredia",
	"guatemala",
	"panama",
	"ontario",
	"quebec",
	"british columbia",
	"toronto",
	"vancouver",
	"montreal",
	"ottawa",
	"calgary",
	"sydney",
	"melbourne",
	"brisbane",
	"auckland",
	"kuala lumpur",
	"bangalore",
	"bengaluru",
	"hyderabad",
	"mumbai",
	"delhi",
	"pune",
	"chennai",
	"tokyo",
	"seoul",
	"shanghai",
	"beijing",
	"shenzhen",
	"guangzhou",
	"hangzhou",
	"qingdao",
	"yiwu",
	"ho chi minh city",
	"hanoi",
	"manila",
	"jakarta",
	"bali",
	"bangkok",
	"dubai",
	"tel aviv",
	"mexico city",
	"guadalajara",
	"buenos aires",
	"santiago",
	"bogot[aá]",
	"medell[ií]n",
	"lima",
	"montevideo",
];
const words = (names: readonly string[]) =>
	new RegExp(`(^|[^\\p{L}])(${names.join("|")})($|[^\\p{L}])`, "u");
const US_WORDS = words(US_NAMES);
const EU_WORDS = words(EU_NAMES);
const OTHER_WORDS = words(OTHER_NAMES);

/** Words that carry no place: "Remote - US" is "US", "USA Only" is "USA". */
const FILLER =
	/\b(only|remote|remote-friendly|fully|hybrid|on-?site|office|hq|based|time ?zones?|timezone|preferred|greater|metropolitan|metro|area|region|est|pst|cst|travel required)\b|[()[\]|]/g;

function segmentRegion(segment: string): Region | null {
	if (BRAZIL.test(segment)) return "brazil";
	if (LATAM.test(segment)) return "latam";
	if (AMERICAS.test(segment)) return "americas";
	if (/\b(anywhere|worldwide|world ?wide|global|the world)\b/.test(segment)) {
		return "world";
	}
	const place = segment
		.replace(/\bremote-/g, "remote ")
		.replace(FILLER, " ")
		.replace(/\s+/g, " ")
		.trim();
	if (place === "") return /\bremote\b/.test(segment) ? "remote" : null;
	if (US_STATE_CODE.test(place)) return "us";
	// "North America" names the US too, but also Canada and Mexico.
	if (/\b(north|central) america\b/.test(place)) return "other";
	if (US_WORDS.test(place)) return "us";
	if (EU_WORDS.test(place)) return "eu";
	if (OTHER_WORDS.test(place)) return "other";
	return null;
}

/** The scope a location field gives on its own, or null when it names nothing known. */
export function locationScope(locationText: string | null): RemoteScope | null {
	if (!locationText) return null;
	const text = locationText
		.normalize("NFC")
		.toLowerCase()
		// Flag emoji and other symbols.
		.replace(/[^\p{L}\p{N}\s,;/.&()'-]/gu, " ");
	const segments = text
		.split(/,|;|\/|\band\b|&|\s-\s|\bor\b/)
		.map((s) => s.trim())
		.filter((s) => s !== "");
	const regions = new Set<Region>();
	for (const segment of segments) {
		const region = segmentRegion(segment);
		if (region) regions.add(region);
	}
	if (regions.has("brazil")) return "brazil-ok";
	if (regions.has("latam")) return "latam";
	if (regions.has("americas")) return "americas";
	if (regions.has("world")) return "worldwide";
	// "Remote" alone says nothing about where; "Remote, USA" is the USA.
	regions.delete("remote");
	if (regions.size === 0) return null;
	if (regions.size === 1 && regions.has("us")) return "us-only";
	if (regions.size === 1 && regions.has("eu")) return "eu-only";
	return "other";
}

const NEAR = "[^.;\\n]{0,80}";
/** Free text that opens the role to Brazil or Latin America, not company boilerplate. */
const TEXT_OPENS = new RegExp(
	`(open to|hiring (in|from|across)|candidates (in|from|based in|located in)|talent (in|from|based in)|(must|should) be (based|located) in|residing in|anywhere in)${NEAR}\\b(?<place>brazil|brasil|latam|latin america|south america)\\b`,
);
const TEXT_WORLDWIDE =
	/\b(work from anywhere|anywhere in the world|hire (from )?anywhere|fully remote,? (from )?anywhere|100% remote,? worldwide|remote[- ]first,? worldwide|location[- ]independent)\b/;
const US_NAME = "(the )?(us|u\\.s\\.a?\\.?|usa|united states( of america)?)";
const TEXT_US_ONLY = [
	/\b(us|u\.s\.|usa|united states)[- ](only|based only)\b/,
	new RegExp(
		`\\b(must|need to|required to) (be )?(be based|be located|reside|live|be residing|be living|currently reside|currently live)${NEAR}\\b(in|within) ${US_NAME}\\b`,
	),
	new RegExp(
		`\\b(only|exclusively) (open to|accepting|hiring|considering)${NEAR}\\b(in|from) ${US_NAME}\\b`,
	),
	new RegExp(
		`\\b(must|need to) be (legally )?(authorized|eligible) to work in ${US_NAME}\\b`,
	),
	/\bu\.?s\.? citizen(s|ship)? (is )?(only|required)\b/,
	/\b(can ?not|unable to|do not|don't|will not) (hire|consider|accept)[^.;\n]{0,40}outside (of )?(the )?(us|u\.s\.|usa|united states)\b/,
];
const EU_NAME =
	"(the )?(eu|e\\.u\\.|europe|european union|uk|u\\.k\\.|united kingdom|emea)";
const TEXT_EU_ONLY = [
	/\b(eu|europe|uk|emea)[- ]only\b/,
	new RegExp(
		`\\b(must|need to|required to) (be )?(be based|be located|reside|live|be residing|currently reside)${NEAR}\\b(in|within) ${EU_NAME}\\b`,
	),
	new RegExp(`\\bright to work in ${EU_NAME}\\b`),
];

/**
 * Where a posting hires. A location field that names a region decides. When
 * it names none, or says worldwide, the text decides: a phrase opening the
 * role to Brazil or Latin America, then strong US-only or Europe-only
 * phrases, then worldwide wording. A non-remote posting outside Brazil and
 * the US is `other` or `eu-only`.
 */
export function readRemoteScope(input: ScopeInput): RemoteScope {
	const text = `${input.title ?? ""}\n${input.description ?? ""}`
		.toLowerCase()
		.replaceAll(/[’‘`]/g, "'");
	const fromLocation = locationScope(input.locationText);

	let scope: RemoteScope;
	const opens = text.match(TEXT_OPENS)?.groups?.place;
	if (fromLocation !== null && fromLocation !== "worldwide") {
		scope = fromLocation;
	} else if (opens !== undefined) {
		scope = /^bra[sz]il$/.test(opens) ? "brazil-ok" : "latam";
	} else if (TEXT_US_ONLY.some((p) => p.test(text))) {
		scope = "us-only";
	} else if (TEXT_EU_ONLY.some((p) => p.test(text))) {
		scope = "eu-only";
	} else if (fromLocation === "worldwide" || TEXT_WORLDWIDE.test(text)) {
		scope = "worldwide";
	} else {
		scope = "unknown";
	}

	const remote = input.workplace === "remote" || input.workplace === "unknown";
	if (!remote && scope !== "brazil-ok" && scope !== "us-only") {
		return scope === "eu-only" ? "eu-only" : "other";
	}
	return scope;
}

const DEGREE =
	"(degree|bachelor'?s?|master'?s?|ph\\.?\\s?d|b\\.?\\s?s\\.?c?|b\\.?\\s?a\\.?|m\\.?\\s?s\\.?c?|bsc|msc|diploma|university|college)";
/** A degree is optional or can be replaced by experience. */
const DEGREE_OPTIONAL = [
	/\bno (college |university )?degree (is )?(required|necessary|needed)\b/,
	/\bdegrees? (is |are )?not (required|necessary|needed|mandatory)\b/,
	/\b(without|don't need|do not need|no need for) a (college |university )?degree\b/,
	new RegExp(
		`\\b${DEGREE}[^.;\\n]{0,120}\\bor\\b[^.;\\n]{0,40}\\bequivalent\\b`,
	),
	new RegExp(
		`\\b${DEGREE}[^.;\\n]{0,80}\\b(or|and/or) (relevant|related|comparable|practical|professional|work|industry) experience\\b`,
	),
	/\bequivalent (practical |work |professional |industry |relevant )?experience\b/,
	new RegExp(
		`\\b${DEGREE}[^.;\\n]{0,60}\\b(preferred|a plus|nice to have|is a bonus|bonus points|helpful|desirable)\\b`,
	),
	/\b(self[- ]taught|bootcamp grads?|non[- ]traditional backgrounds?)\b/,
];
const DEGREE_REQUIRED = [
	/\b(bachelor'?s?|master'?s?|ph\.?\s?d\.?|undergraduate|graduate) degree\b/,
	/\b(bs|ba|ms|bsc|msc|b\.s\.|m\.s\.) (degree )?in (computer science|engineering|cs|mathematics|math|information|a related|related|software|electrical|statistics|physics)\b/,
	/\bdegree in (computer science|engineering|cs|mathematics|math|information|a related|related|software|electrical|statistics|physics|business|finance|economics)\b/,
	/\b(university|college) degree\b/,
	/\b(requires?|must have|required:?)\s+(a |an )?(bachelor|master|degree)/,
];

/**
 * Whether the description asks for a degree: `no` when it says a degree is
 * optional or experience can replace it, `yes` when it asks for one,
 * `unknown` otherwise.
 */
export function readDegree(description: string): DegreeRequirement {
	const text = description.toLowerCase().replaceAll(/[’‘`]/g, "'");
	if (DEGREE_OPTIONAL.some((p) => p.test(text))) return "no";
	if (DEGREE_REQUIRED.some((p) => p.test(text))) return "yes";
	return "unknown";
}
