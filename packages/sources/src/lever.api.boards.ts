// The Lever sites this plugin reads, one request each per sync.
// Found 2026-11-22 by trying a list of remote-friendly tech companies' names
// against the public API; each answered with at least one job (31 sites,
// 2145 jobs then). A name that stops answering is skipped by the sync. To
// add a company, add its site name (jobs.lever.co/<site>); check it answers first.

/** `token` is the name in the API address; `name` is shown as the company. */
export const LEVER_BOARDS: readonly { token: string; name: string }[] = [
	{ token: "alloy", name: "Alloy" },
	{ token: "anchorage", name: "Anchorage" },
	{ token: "angellist", name: "Angellist" },
	{ token: "arcadia", name: "Arcadia" },
	{ token: "brilliant", name: "Brilliant" },
	{ token: "ciandt", name: "Ciandt" },
	{ token: "cloudinary", name: "Cloudinary" },
	{ token: "contentsquare", name: "Contentsquare" },
	{ token: "filevine", name: "Filevine" },
	{ token: "finch", name: "Finch" },
	{ token: "fly", name: "Fly" },
	{ token: "gopuff", name: "Gopuff" },
	{ token: "includedhealth", name: "Includedhealth" },
	{ token: "jumpcloud", name: "Jumpcloud" },
	{ token: "kavak", name: "Kavak" },
	{ token: "lyrahealth", name: "Lyrahealth" },
	{ token: "neon", name: "Neon" },
	{ token: "nium", name: "Nium" },
	{ token: "offchainlabs", name: "Offchainlabs" },
	{ token: "olo", name: "Olo" },
	{ token: "outreach", name: "Outreach" },
	{ token: "quantummetric", name: "Quantummetric" },
	{ token: "ro", name: "Ro" },
	{ token: "scaleway", name: "Scaleway" },
	{ token: "secureframe", name: "Secureframe" },
	{ token: "sonarsource", name: "Sonarsource" },
	{ token: "spotify", name: "Spotify" },
	{ token: "swile", name: "Swile" },
	{ token: "toptal", name: "Toptal" },
	{ token: "walkme", name: "Walkme" },
	{ token: "wealthfront", name: "Wealthfront" },
];
