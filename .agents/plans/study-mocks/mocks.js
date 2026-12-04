// Click-through behaviour for the Study mocks. No network, no dependencies.
(() => {
	const $ = (s, r = document) => r.querySelector(s);
	const $$ = (s, r = document) => [...r.querySelectorAll(s)];

	// Tab strip: on a phone the nav scrolls sideways; bring the current tab into view without moving the page.
	const nav = $(".topbar nav");
	const here = nav && $('[aria-current="page"]', nav);
	if (here && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = here.offsetLeft - (nav.clientWidth - here.offsetWidth) / 2;

	// Segmented controls (5 / 12 / 30 minutes on home).
	for (const seg of $$(".seg")) {
		seg.addEventListener("click", (e) => {
			const b = e.target.closest("button");
			if (!b) return;
			for (const x of $$("button", seg)) x.setAttribute("aria-pressed", String(x === b));
			const minutes = b.dataset.min;
			if (!minutes) return; // other segmented controls (library sort, view) handle themselves
			const label = $("[data-start-label]");
			if (label) label.textContent = `Start ${minutes} minutes`;
			const contains = $("[data-contains]");
			if (contains && b.dataset.contains) contains.innerHTML = b.dataset.contains;
		});
	}

	// Choice checks: any [data-check] holding .choice buttons, one with data-correct.
	function wireCheck(group, onAnswer) {
		group.addEventListener("click", (e) => {
			const c = e.target.closest(".choice");
			if (!c || group.classList.contains("answered")) return;
			answerCheck(group, c, onAnswer);
		});
	}
	function answerCheck(group, c, onAnswer) {
		group.classList.add("answered");
		for (const x of $$(".choice", group)) {
			if (x.hasAttribute("data-correct")) x.classList.add("right");
			else if (x === c) x.classList.add("wrong");
		}
		onAnswer?.(c.hasAttribute("data-correct"), c);
	}
	for (const g of $$("[data-check]")) if (!g.closest("[data-drill]") && !g.closest("[data-playlist]")) wireCheck(g);

	// JSON highlighting for the catalog.
	for (const pre of $$("pre.json")) {
		const esc = pre.textContent.replace(/&/g, "&amp;").replace(/</g, "&lt;");
		pre.innerHTML = esc.replace(/("(?:[^"\\]|\\.)*")(\s*:)?|\b(-?\d+(?:\.\d+)?|true|false|null)\b/g, (m, str, colon, num) => {
			if (str) return colon ? `<span class="k">${str}</span>${colon}` : `<span class="s">${str}</span>`;
			return `<span class="n">${num}</span>`;
		});
	}

	// Mini cards on the topic page flip on click.
	for (const m of $$(".mini")) m.addEventListener("click", () => m.classList.toggle("flipped"));

	// Explain-it-aloud recorder (fake): record, stop, then the rubric ticks.
	const rec = $(".rec-btn");
	if (rec) {
		let t = 0;
		let timer = null;
		const time = $(".rec .time");
		const state = $(".rec .state");
		rec.addEventListener("click", () => {
			if (!timer) {
				rec.classList.add("on");
				state.textContent = "Recording. Click again to stop.";
				for (const li of $$(".rubric li")) li.classList.remove("hit");
				t = 0;
				timer = setInterval(() => {
					t++;
					time.textContent = `0:${String(t).padStart(2, "0")}`;
				}, 1000);
			} else {
				clearInterval(timer);
				timer = null;
				rec.classList.remove("on");
				state.textContent = "Checked against the rubric: 3 of 4 points heard.";
				$$(".rubric li").forEach((li, i) => {
					if (li.dataset.hit !== undefined) setTimeout(() => li.classList.add("hit"), 250 * (i + 1));
				});
			}
		});
	}

	// ---------------- Session player ----------------
	const player = $("#player");
	if (player && window.SESSION) {
		const items = window.SESSION;
		const segs = $(".segments");
		const stage = $(".stage");
		const meta = $("[data-meta]");
		let i = 0;
		segs.innerHTML = items.filter((x) => x.type !== "end").map(() => "<i></i>").join("");
		const total = items.length - 1;

		function render() {
			const it = items[i];
			$$("i", segs).forEach((s, k) => {
				s.className = k < i ? "done" : k === i ? "now" : "";
			});
			meta.innerHTML = it.type === "end" ? "<span>Done</span><span></span>" : `<span>Item ${i + 1} of ${total}</span><span>${it.topic ?? ""}</span>`;
			const tpl = $(`#tpl-${it.type}`);
			stage.innerHTML = "";
			const node = tpl.content.firstElementChild.cloneNode(true);
			fill(node, it);
			stage.append(node);
			const focus = $("[data-autofocus]", node);
			focus?.focus();
		}
		function fill(node, it) {
			for (const el of $$("[data-f]", node)) {
				const v = it[el.dataset.f];
				if (v !== undefined) el.innerHTML = v;
			}
			if (it.type === "card") {
				const grades = $$(".grades button", node);
				it.next.forEach((n, k) => {
					$("span", grades[k]).textContent = n;
				});
				const face = $(".card-face", node);
				const flip = () => node.classList.add("flipped");
				face.addEventListener("click", flip);
				$(".flip-btn", node)?.addEventListener("click", flip);
				for (const g of grades) g.addEventListener("click", next);
				swipeToGrade(face, node, grades);
			}
			if (it.type === "choice") {
				const box = $(".choices", node);
				box.innerHTML = it.options
					.map(
						(o, k) =>
							`<button class="choice" ${k === it.correct ? "data-correct" : ""}><span class="k">${"ABCD"[k]}</span><span>${o}</span><span class="mark"></span></button>`,
					)
					.join("");
				wireCheck(node, () => {
					$("[data-continue]", node).hidden = false;
				});
			}
			if (it.type === "promql" || it.type === "numeric") {
				$("[data-run]", node).addEventListener("click", () => {
					node.classList.add("answered");
					$("[data-run]", node).hidden = true;
					$("[data-continue]", node).hidden = false;
				});
			}
			for (const b of $$("[data-next]", node)) b.addEventListener("click", next);
			for (const b of $$("[data-continue]", node)) b.addEventListener("click", next);
			for (const b of $$("[data-restart]", node))
				b.addEventListener("click", () => {
					i = 0;
					render();
				});
		}
		// Touch only: once the answer shows, swipe the card left for Again or right for Good. Taps still work.
		function swipeToGrade(face, node, grades) {
			let x0 = null;
			let dx = 0;
			face.addEventListener("pointerdown", (e) => {
				if (e.pointerType === "mouse" || !node.classList.contains("flipped")) return;
				x0 = e.clientX;
				dx = 0;
				face.classList.add("dragging");
			});
			face.addEventListener("pointermove", (e) => {
				if (x0 === null) return;
				dx = e.clientX - x0;
				face.style.transform = `translateX(${dx}px) rotate(${dx / 40}deg)`;
				face.dataset.swipe = dx < -40 ? "again" : dx > 40 ? "good" : "";
			});
			const end = () => {
				if (x0 === null) return;
				x0 = null;
				face.classList.remove("dragging");
				face.style.transform = "";
				delete face.dataset.swipe;
				if (dx < -70) grades[0].click();
				else if (dx > 70) grades[2].click();
			};
			face.addEventListener("pointerup", end);
			face.addEventListener("pointercancel", end);
		}
		function next() {
			if (i < items.length - 1) {
				i++;
				render();
			}
		}
		document.addEventListener("keydown", (e) => {
			if (e.target.tagName === "TEXTAREA" || e.metaKey || e.ctrlKey) return;
			const node = stage.firstElementChild;
			const it = items[i];
			if (it.type === "card") {
				if (e.key === " ") {
					e.preventDefault();
					node.classList.add("flipped");
				} else if (node.classList.contains("flipped") && "1234".includes(e.key)) next();
			} else if (it.type === "choice") {
				const k = "abcd".indexOf(e.key.toLowerCase());
				const k2 = "1234".indexOf(e.key);
				const idx = k >= 0 ? k : k2;
				if (idx >= 0 && !node.classList.contains("answered")) answerCheck(node, $$(".choice", node)[idx], () => ($("[data-continue]", node).hidden = false));
				else if (e.key === "Enter" && node.classList.contains("answered")) next();
			} else if (it.type === "clip") {
				if (e.key === "Enter") next();
				if (e.key.toLowerCase() === "s") next();
			} else if (it.type === "promql" || it.type === "numeric") {
				if (e.key === "Enter") {
					if (!node.classList.contains("answered")) $("[data-run]", node).click();
					else next();
				}
			}
		});
		const q = new URLSearchParams(location.search).get("i");
		if (q) i = Math.min(Number(q), items.length - 1);
		render();
		window.__session = { next, get index() { return i; }, total: items.length };
	}

	// ---------------- Incident drill ----------------
	const drill = $("[data-drill]");
	if (drill) {
		const steps = $$(".drill-step", drill);
		const hits = new Set();
		const log = $$(".timeline-log li");
		steps.forEach((step, k) => {
			wireCheck(step, (_ok, c) => {
				for (const h of (c.dataset.hits || "").split(" ").filter(Boolean)) hits.add(h);
				const cons = $(`.consequence[data-for="${c.dataset.key}"]`, step);
				cons.classList.add("shown");
				$("[data-continue]", step).hidden = false;
				if (log[k]) {
					log[k].classList.add("done");
					log[k].querySelector(".v").textContent = c.dataset.short;
				}
			});
			$("[data-continue]", step).addEventListener("click", () => {
				step.hidden = true;
				const nxt = steps[k + 1];
				if (nxt) nxt.hidden = false;
				else debrief();
				window.scrollTo({ top: drill.offsetTop - 80 });
			});
		});
		function debrief() {
			const d = $(".debrief");
			d.hidden = false;
			let n = 0;
			for (const li of $$(".rubric li", d)) {
				const hit = li.dataset.rule.split(" ").every((r) => hits.has(r));
				li.classList.toggle("hit", hit);
				if (hit) n++;
				li.querySelector(".r").textContent = hit ? li.dataset.yes : li.dataset.no;
			}
			$("[data-score]", d).textContent = n;
		}
		window.__drill = { hits };
	}

	// ---------------- Playlist block ----------------
	// Stops: questions at marked seconds of one clip, answered in order.
	const stopsBlock = $('[data-playlist="stops"]');
	if (stopsBlock) {
		const dots = $$("button.stop", stopsBlock);
		const qs = $$("[data-stop-q]", stopsBlock);
		const head = $(".head", stopsBlock);
		const result = $("[data-result]", stopsBlock);
		let frontier = 0;
		let score = 0;
		const show = (k) => {
			qs.forEach((q, j) => (q.hidden = j !== k));
			dots.forEach((d, j) => d.setAttribute("aria-current", String(j === k)));
		};
		const paint = () => {
			dots.forEach((d, j) => {
				const answered = qs[j].classList.contains("answered");
				d.classList.toggle("done", answered);
				d.classList.toggle("now", !answered && j === frontier);
				d.disabled = j > frontier;
			});
			head.style.left = frontier >= dots.length ? "100%" : dots[frontier].style.left;
		};
		qs.forEach((q, k) => {
			wireCheck(q, (ok) => {
				if (ok) score++;
				$("[data-continue]", q).hidden = k !== frontier;
				paint();
			});
			$("[data-continue]", q).addEventListener("click", () => {
				frontier++;
				paint();
				if (frontier < qs.length) show(frontier);
				else {
					qs.forEach((x) => (x.hidden = true));
					$("[data-score]", result).textContent = score;
					result.hidden = false;
				}
			});
		});
		dots.forEach((d, j) =>
			d.addEventListener("click", () => {
				if (j <= frontier) show(j);
			}),
		);
		show(0);
		paint();
	}

	// Per clip: answering both questions of the current clip finishes it and opens the next.
	const perClip = $('[data-playlist="per-clip"]');
	if (perClip) {
		const cur = $(".pl-item.now", perClip);
		const checks = $$("[data-check]", cur);
		let n = 0;
		let right = 0;
		for (const c of checks)
			wireCheck(c, (ok) => {
				n++;
				if (ok) right++;
				if (n < checks.length) return;
				cur.classList.replace("now", "done");
				$(".pl-state", cur).innerHTML = `<span class="badge pass">${right} of ${checks.length}</span>`;
				$(".pl-item.next .pl-state", perClip).innerHTML = '<span class="badge now">Ready to play</span>';
				$("[data-pl-progress]", perClip).textContent = "3 of 5 watched, 19 minutes left";
				$(".pl-progress .bar > i", perClip).style.width = "60%";
			});
	}

	// Plain: tick a clip as watched.
	for (const t of $$(".tick"))
		t.addEventListener("click", () => {
			const on = t.getAttribute("aria-pressed") !== "true";
			t.setAttribute("aria-pressed", String(on));
			t.closest(".pl-item").classList.toggle("watched", on);
		});
})();

// ======================================================================
// Modular home and library: one list of entries, two renderers (row, card).
// Stars are kept in localStorage so a star given on the home shows in the library.
// ======================================================================
(() => {
	const $ = (s, r = document) => r.querySelector(s);
	const $$ = (s, r = document) => [...r.querySelectorAll(s)];
	if (!$("[data-study-entries]")) return;

	const TODAY = "2026-12-04";
	const APPS = 14;
	const TOPICS = {
		promql: { name: "Prometheus and PromQL", demand: 9, mastery: 0.2 },
		otel: { name: "OpenTelemetry and tracing", demand: 7, mastery: 0.15 },
		k8s: { name: "Operating Kubernetes", demand: 11, mastery: 0.48 },
		cicd: { name: "CI/CD pipelines", demand: 10, mastery: 0.62 },
		ir: { name: "Incident response", demand: 8, mastery: 0.55 },
		slo: { name: "SLOs and error budgets", demand: 7, mastery: 0.7 },
		tf: { name: "Terraform", demand: 12, mastery: 0.88 },
		c6: { name: "C6 Bank", demand: 0, mastery: 0 },
	};
	const score = (t) => +(TOPICS[t].demand * (1 - TOPICS[t].mastery)).toFixed(1);
	const KINDS = {
		topic: { label: "Topic page", group: "topic", href: "topic.html" },
		cards: { label: "Card deck", group: "cards", href: "session.html" },
		check: { label: "Check", group: "check", href: "session.html?i=3" },
		exercise: { label: "Exercise", group: "exercise", href: "exercises.html" },
		drill: { label: "Incident drill", group: "drill", href: "drill.html" },
		diagram: { label: "Diagram", group: "diagram", href: "topic.html" },
		clip: { label: "Video clip", group: "video", href: "playlist.html" },
		playlist: { label: "Playlist", group: "video", href: "playlist.html" },
		reading: { label: "Reading", group: "reading", href: "topic.html" },
		warroom: { label: "War room", group: "prep", href: "company.html" },
		sheet: { label: "Night-before sheet", group: "prep", href: "company.html" },
	};
	const GROUPS = [
		["topic", "Topic pages"], ["cards", "Cards"], ["check", "Checks"], ["exercise", "Exercises"], ["drill", "Drills"],
		["diagram", "Diagrams"], ["video", "Videos"], ["reading", "Readings"], ["prep", "Interview prep"],
	];
	const demandWhy = (t) => `<b>${TOPICS[t].demand} of ${APPS}</b> applications`;
	const weakWhy = (t) => `mastery <b>${Math.round(TOPICS[t].mastery * 100)}%</b>`;

	// id, kind, sub, title, topic, summary, added, updated, minutes, state, extra
	const E = (id, kind, sub, title, topic, sum, added, min, state, x = {}) => ({ id, kind, sub, title, topic, sum, added, min, state, ...x });
	const ENTRIES = [
		E("drill-dark", "drill", "", "Datacenters going dark one by one", "ir", "Three zones of eu-west-1 fail one after another while traffic keeps shifting onto what is left. You decide when to shed load, when to freeze deploys and who tells customers.", "2026-12-04", 15, "new", { why: demandWhy("ir") }),
		E("otel-sql", "exercise", "SQL", "Find the slowest services in a spans table", "otel", "Write SQL over an OpenTelemetry spans table that returns the five services with the highest p95 duration for server spans in the last hour.", "2026-12-04", 8, "new", { why: weakWhy("otel"), whyk: "weak" }),
		E("otel-cards", "cards", "9 cards", "Span context, baggage and sampling", "otel", "The trace ID and span ID travel in the W3C traceparent header. Baggage is a separate header, and it is not a span attribute until you copy it onto one.", "2026-12-04", 5, "new", { why: weakWhy("otel"), whyk: "weak" }),
		E("otel-tail", "reading", "InfoQ passage", "Tail-based sampling in the Collector", "otel", "Head sampling decides at the root span, before anything is known. Tail sampling waits for the whole trace in the Collector, so it can keep every error, at the cost of holding traces in memory for the decision window.", "2026-12-04", 6, "new", { why: demandWhy("otel") }),
		E("c6-sheet", "sheet", "", "C6 Bank SRE: the night before", "c6", "One page for tomorrow: the four topics they ask about, your three strongest stories, and the questions to ask them at the end.", "2026-12-04", 4, "new", { why: "interview <b>tomorrow</b>", whyk: "interview" }),
		E("promql-topic", "topic", "", "Prometheus and PromQL", "promql", "Counters only go up, so you rate() them; histograms aggregate into quantiles across instances, summaries do not. Changed today: 3 cards on histogram_quantile.", "2026-11-26", 12, "due", { updated: "2026-12-04", due: 3, why: "<b>3 cards</b> due" }),
		E("k8s-probe", "exercise", "fix the manifest", "Readiness probe on the wrong port", "k8s", "The readinessProbe checks port 8080 but the container listens on 9090, so the Pod never becomes Ready and the Service has no endpoints.", "2026-12-03", 6, "new", { why: demandWhy("k8s"), never: true }),
		E("promql-window", "check", "choice", "Which rate() window for a 15 s scrape interval?", "promql", "rate() needs at least two samples in its range. With a 15 s scrape, use four times the interval or more: [1m], not [15s].", "2026-12-03", 1, "done", { why: weakWhy("promql"), whyk: "weak" }),
		E("k8s-operators", "playlist", "4 clips", "Kubernetes operators in production", "k8s", "Four FOSDEM clips on reconcile loops, finalizers, status conditions and upgrading CRDs without downtime.", "2026-12-03", 22, "progress", { progress: "2 of 4 watched · 11 min left", pct: 50, why: demandWhy("k8s") }),
		E("cicd-cache", "clip", "FOSDEM", "Cache keys that poison a CI pipeline", "cicd", "A cache keyed only on the branch restores stale dependencies after a lockfile change. Key it on the lockfile hash, with the branch as a fallback prefix.", "2026-12-03", 4, "new", { why: demandWhy("cicd") }),
		E("otel-topic", "topic", "", "OpenTelemetry and tracing", "otel", "Traces, metrics and logs share one context. The Collector receives, processes and exports, and sampling decides what you can afford to keep.", "2026-12-02", 18, "progress", { progress: "3 of 14 blocks", pct: 21, why: weakWhy("otel"), whyk: "weak" }),
		E("otel-diagram", "diagram", "", "One checkout request, traced through three services", "otel", "Parent and child spans from the gateway to checkout to payments, with the one slow database span that sets the p99.", "2026-12-02", 3, "new", { why: weakWhy("otel"), whyk: "weak" }),
		E("cicd-cards", "cards", "12 cards", "Build once, promote by digest", "cicd", "Build the image once and promote the same digest from staging to production. Rebuilding per environment ships something you never tested.", "2026-12-02", 6, "due", { due: 4, why: "<b>4 cards</b> due" }),
		E("cicd-bisect", "exercise", "shell", "Find the commit that broke the build with git bisect", "cicd", "Run git bisect run with the test script to find the first bad commit among 64 in six steps.", "2026-12-02", 7, "new", { why: demandWhy("cicd") }),
		E("ir-checkout", "drill", "", "Checkout latency page at 02:00", "ir", "p99 checkout latency pages after an evening deploy. Three decisions: roll back, scale out, or dig into the database. Scored on time to mitigate.", "2026-12-01", 12, "done", { why: demandWhy("ir") }),
		E("ir-postmortem", "reading", "InfoQ passage", "Blameless postmortems that change something", "ir", "Every action item needs an owner and a date. A postmortem without them is a story, not a fix.", "2026-12-01", 5, "done", { why: "C6 Bank asks this", whyk: "interview" }),
		E("slo-budget", "check", "numeric", "Error budget for 99.9% over 30 days", "slo", "0.1% of 30 days is 43.2 minutes: one full outage of that length, or the same budget spent slowly as partial errors.", "2026-12-01", 1, "done", { why: demandWhy("slo") }),
		E("tf-state", "cards", "10 cards", "Terraform state and locking", "tf", "Remote state with locking (S3 with use_lockfile, or the older DynamoDB table) stops two applies from writing the same state at once.", "2026-12-01", 5, "due", { due: 3, why: demandWhy("tf") }),
		E("k8s-topic", "topic", "", "Operating Kubernetes", "k8s", "Requests decide scheduling; limits decide CPU throttling and OOM kills. PodDisruptionBudgets decide how a node drain proceeds.", "2026-11-30", 20, "progress", { progress: "9 of 20 blocks", pct: 45, why: demandWhy("k8s") }),
		E("k8s-drain", "check", "order", "Put a safe node drain in order", "k8s", "Cordon the node, drain it (evictions respect PodDisruptionBudgets), do the maintenance, then uncordon.", "2026-11-30", 2, "new", { why: weakWhy("k8s"), whyk: "weak" }),
		E("promql-p99", "exercise", "PromQL", "p99 latency from a histogram", "promql", "histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket[5m]))). Sum the buckets by le first; never average quantiles.", "2026-11-30", 6, "progress", { progress: "1 of 3 parts passed", pct: 33, why: weakWhy("promql"), whyk: "weak" }),
		E("slo-burn", "clip", "FOSDEM", "Burn-rate alerts in four minutes", "slo", "Page when the 1 h burn rate is above 14.4 and the 5 m rate agrees: at that pace a 30-day budget loses 2% in an hour.", "2026-11-28", 4, "done", { why: demandWhy("slo") }),
		E("promql-diagram", "diagram", "", "The pull model: scrape, TSDB, rules, Alertmanager", "promql", "Prometheus scrapes targets, stores samples in its TSDB, evaluates recording and alerting rules, and sends firing alerts to Alertmanager, which groups, silences and routes them.", "2026-11-28", 3, "done", { why: demandWhy("promql") }),
		E("cicd-canary", "reading", "InfoQ passage", "Progressive delivery with canaries", "cicd", "Shift 5% of traffic to the new version, compare its error rate and latency with the baseline, then promote or roll back automatically.", "2026-11-28", 6, "new", { why: demandWhy("cicd") }),
		E("c6-room", "warroom", "", "C6 Bank war room", "c6", "Seven open C6 Bank roles: their interview stages, the topics they share, sample questions and your story bank.", "2026-11-27", 10, "progress", { progress: "3 topics left", pct: 64, why: "interview <b>tomorrow</b>", whyk: "interview" }),
		E("tf-topic", "topic", "", "Terraform", "tf", "Modules, remote state, plan and apply, and bringing drift and existing resources under management with import blocks instead of hand edits.", "2026-11-27", 14, "done", { updated: "2026-11-29", why: weakWhy("tf") }),
	];
	const byId = Object.fromEntries(ENTRIES.map((e) => [e.id, e]));
	const dateOf = (e) => e.updated ?? e.added;

	// ---------- stars ----------
	const STAR_KEY = "study-mocks-stars";
	let stars;
	try { stars = new Set(JSON.parse(localStorage.getItem(STAR_KEY)) ?? ["tf-state", "ir-postmortem", "promql-diagram"]); }
	catch { stars = new Set(["tf-state", "ir-postmortem", "promql-diagram"]); }
	const saveStars = () => { try { localStorage.setItem(STAR_KEY, JSON.stringify([...stars])); } catch {} };

	// ---------- text helpers ----------
	const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
	const days = (d) => Math.round((Date.parse(TODAY) - Date.parse(d)) / 86400000);
	const dm = (d, long) => { const [, m, day] = d.split("-"); return `${+day} ${long ? MONTHS[m - 1] : MONTHS[m - 1].slice(0, 3)}`; };
	const rel = (d) => (days(d) === 0 ? "today" : days(d) === 1 ? "yesterday" : dm(d));
	const when = (e) => (e.updated && e.updated > e.added ? `changed ${rel(e.updated)}` : `added ${rel(e.added)}`);
	const kindLabel = (e) => KINDS[e.kind].label + (e.sub ? ` · ${e.sub}` : "");
	const href = (e) => KINDS[e.kind].href;
	const startLabel = (e) => (e.state === "progress" ? "Continue" : e.state === "done" ? "Again" : "Start");
	const badge = (e) =>
		e.state === "new" ? `<span class="badge new">${e.never ? "Not tried" : "New"}</span>`
		: e.state === "due" ? `<span class="badge due">${e.due ? `${e.due} due` : "Due"}</span>`
		: e.state === "progress" ? `<span class="badge prog">In progress</span>`
		: `<span class="badge pass">Done</span>`;
	const why = (e) => (e.why ? `<span class="why ${e.whyk ?? ""}">${e.why}</span>` : "");

	const ICON = {
		star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.6l2.55 5.17 5.7.83-4.12 4.02.97 5.68L12 16.62l-5.1 2.68.97-5.68L3.75 9.6l5.7-.83z"/></svg>',
	};
	const starBtn = (e, cls = "") =>
		`<button type="button" class="ibtn star ${cls}" data-star="${e.id}" aria-pressed="${stars.has(e.id)}" aria-label="Star ${e.title}">${ICON.star}</button>`;

	// One row renderer for every list: the home's New, Hot and Starred, and the library.
	function row(e, o = {}) {
		const t = TOPICS[e.topic];
		const reason = o.rank
			? `<p class="e-reason">in <b>${t.demand} of ${APPS}</b> applications · mastery <b>${Math.round(t.mastery * 100)}%</b> · score ${score(e.topic)}</p>`
			: "";
		return `<li class="entry-row${o.rank ? " ranked" : ""}" data-id="${e.id}">
			${o.rank ? `<span class="e-rank">${o.rank}</span>` : ""}
			<div class="e-body">
				<div class="e-line"><span class="e-kind">${kindLabel(e)}</span>${o.badge === false ? "" : badge(e)}</div>
				<h3 class="e-title"><a href="${href(e)}">${e.title}</a></h3>
				${o.sum ? `<p class="e-sum">${e.sum}</p>` : ""}${reason}
				<div class="e-meta"><span class="topic-chip">${t.name}</span>${o.why ? why(e) : ""}<span>${when(e)}</span><span class="num">${e.min} min</span></div>
			</div>
			<a class="btn sm e-start" href="${href(e)}">${startLabel(e)}</a>
			${starBtn(e, "e-star")}
		</li>`;
	}
	function card(e, o = {}) {
		return `<article class="entry-card" data-id="${e.id}">
			<div class="e-top"><span class="e-kind">${kindLabel(e)}</span>${starBtn(e, "e-star")}</div>
			<h3 class="e-title"><a href="${href(e)}">${e.title}</a></h3>
			<p class="e-sub">${TOPICS[e.topic].name}${o.sum ? ` · ${when(e)}` : ""}</p>
			${e.pct ? `<div class="bar" aria-hidden="true"><i style="width:${e.pct}%"></i></div><p class="e-sub">${e.progress}</p>` : ""}
			${o.sum ? `<p class="e-sum">${e.sum}</p>` : ""}
			${why(e)}
			<div class="e-foot"><a class="btn sm" href="${href(e)}">${startLabel(e)}</a>${badge(e)}<span class="num">${e.min} min</span></div>
		</article>`;
	}

	// Star toggles anywhere: every button for that entry follows, and the Starred lists redraw.
	document.addEventListener("click", (ev) => {
		const b = ev.target.closest("[data-star]");
		if (!b) return;
		const id = b.dataset.star;
		stars.has(id) ? stars.delete(id) : stars.add(id);
		saveStars();
		for (const x of $$(`[data-star="${id}"]`)) x.setAttribute("aria-pressed", String(stars.has(id)));
		drawStarred();
		document.dispatchEvent(new CustomEvent("stars-changed"));
	});

	for (const x of $$("[data-star]")) x.setAttribute("aria-pressed", String(stars.has(x.dataset.star)));

	// ---------- home ----------
	const minutes =(ids) => ids.reduce((n, id) => n + byId[id].min, 0);
	for (const el of $$("[data-entries]")) {
		const ids = el.dataset.entries.split(/\s+/);
		const as = el.dataset.as ?? "row";
		el.innerHTML = ids.map((id, k) => (as === "card" ? card(byId[id]) : row(byId[id], { rank: as === "hot" ? k + 1 : 0 }))).join("");
	}
	for (const el of $$("[data-minutes-of]")) el.textContent = minutes(el.dataset.minutesOf.split(/\s+/));

	function drawStarred() {
		for (const box of $$("[data-starred]")) {
			const ids = ENTRIES.filter((e) => stars.has(e.id)).map((e) => e.id);
			const max = Number(box.dataset.starred) || 4;
			box.innerHTML = ids.length
				? `<ul class="entries">${ids.slice(0, max).map((id) => row(byId[id])).join("")}</ul>`
				: '<p class="empty-note">Nothing starred yet. Star any entry, here or in the Library, and it stays on this list until you unstar it.</p>';
			const mod = box.closest(".mod");
			if (!mod) continue;
			const act = $("[data-starred-action]", mod);
			if (act) { act.hidden = !ids.length; act.textContent = `Play starred · ${minutes(ids)} min`; }
			const more = $("[data-starred-more]", mod);
			if (more) more.textContent = ids.length > max ? `See all ${ids.length} starred` : "Open starred in the Library";
		}
	}
	drawStarred();

	for (const box of $$("[data-kind-tiles]")) {
		box.innerHTML = GROUPS.map(([g, name]) => {
			const list = ENTRIES.filter((e) => KINDS[e.kind].group === g);
			const fresh = list.filter((e) => days(dateOf(e)) <= 1).length;
			const due = list.filter((e) => e.state === "due").length;
			const sub = fresh ? `${fresh} new` : due ? `${due} due` : list.filter((e) => e.state === "done").length === list.length ? "all done" : "&nbsp;";
			return `<a href="library.html?kind=${g}"><b>${list.length}</b><span>${name}</span><small>${sub}</small></a>`;
		}).join("");
	}

	// Carousel: arrows scroll by one card, snap does the rest; position text follows the scroll.
	for (const mod of $$(".mod")) {
		const rail = $(".rail", mod);
		if (!rail) continue;
		const prev = $("[data-rail-prev]", mod);
		const next = $("[data-rail-next]", mod);
		const pos = $("[data-rail-pos]", mod);
		const step = () => rail.firstElementChild.getBoundingClientRect().width + parseFloat(getComputedStyle(rail).columnGap || 14);
		prev?.addEventListener("click", () => rail.scrollBy({ left: -step() }));
		next?.addEventListener("click", () => rail.scrollBy({ left: step() }));
		const paint = () => {
			const max = rail.scrollWidth - rail.clientWidth;
			if (prev) prev.disabled = rail.scrollLeft <= 2;
			if (next) next.disabled = rail.scrollLeft >= max - 2;
			if (pos) {
				const n = rail.children.length;
				const first = Math.round(rail.scrollLeft / step()) + 1;
				const seen = Math.min(n, Math.max(first, Math.floor((rail.scrollLeft + rail.clientWidth + 4) / step())));
				pos.textContent = first === seen ? `${first} of ${n}` : `${first}–${seen} of ${n}`;
			}
		};
		rail.addEventListener("scroll", paint, { passive: true });
		addEventListener("resize", paint);
		paint();
	}

	// Component menu, pin, hide, move; and the Edit home sheet that lists the same components.
	const mods = $(".mods");
	if (mods) {
		const params = new URLSearchParams(location.search);
		const all = () => $$(":scope > .mod", mods);
		const name = (m) => $("h2", m).firstChild.textContent.trim();
		const closeMenus = (except) => {
			for (const b of $$(".mod-menu-btn")) if (b !== except) { b.setAttribute("aria-expanded", "false"); b.nextElementSibling.hidden = true; }
		};
		const syncMenu = (m) => {
			const list = all();
			const i = list.indexOf(m);
			const menu = $(".mod-menu", m);
			$('[data-act="up"]', menu).disabled = i === 0;
			$('[data-act="down"]', menu).disabled = i === list.length - 1;
			$('[data-act="pin"]', menu).firstChild.textContent = m.classList.contains("pinned") ? "Unpin" : "Pin to top";
		};
		const setPinned = (m, on) => {
			m.classList.toggle("pinned", on);
			$(".pin", m)?.setAttribute("aria-pressed", String(on));
			$(".pinned-flag", m)?.remove();
			if (on) {
				$("h2", m).insertAdjacentHTML("beforeend", '<span class="pinned-flag">Pinned</span>');
				const lastPinned = all().filter((x) => x !== m && x.classList.contains("pinned")).pop();
				lastPinned ? lastPinned.after(m) : mods.prepend(m);
			}
			paintNote();
		};
		const setHidden = (m, off) => { m.hidden = off; paintNote(); };
		const note = $("[data-mods-note]");
		function paintNote() {
			if (!note) return;
			const hidden = all().filter((m) => m.hidden);
			note.hidden = !hidden.length;
			$("span", note).textContent = `${hidden.length} hidden: ${hidden.map(name).join(", ")}.`;
		}
		mods.addEventListener("click", (ev) => {
			const btn = ev.target.closest(".mod-menu-btn");
			const m = ev.target.closest(".mod");
			if (btn) {
				const open = btn.getAttribute("aria-expanded") !== "true";
				closeMenus(btn);
				btn.setAttribute("aria-expanded", String(open));
				btn.nextElementSibling.hidden = !open;
				if (open) syncMenu(m);
				return;
			}
			const pin = ev.target.closest(".pin");
			if (pin) { setPinned(m, pin.getAttribute("aria-pressed") !== "true"); pin.scrollIntoView({ block: "nearest" }); return; }
			const act = ev.target.closest("[data-act]");
			if (!act) return;
			const a = act.dataset.act;
			if (a === "up" && m.previousElementSibling) m.previousElementSibling.before(m);
			if (a === "down" && m.nextElementSibling) m.nextElementSibling.after(m);
			if (a === "pin") setPinned(m, !m.classList.contains("pinned"));
			if (a === "hide") setHidden(m, true);
			closeMenus();
			if (a !== "hide") $(".mod-menu-btn", m).focus();
		});
		document.addEventListener("click", (ev) => { if (!ev.target.closest(".mod-tools")) closeMenus(); });
		document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") { closeMenus(); closeSheet(); } });
		const startOpen = $("[data-menu-open]");
		if (startOpen && params.get("menu") !== "0") { const b = $(".mod-menu-btn", startOpen); b.setAttribute("aria-expanded", "true"); b.nextElementSibling.hidden = false; syncMenu(startOpen); }

		// Edit home
		const sheet = $(".sheet");
		const scrim = $(".scrim");
		const list = $(".edit-list", sheet);
		function openSheet() {
			closeMenus();
			list.innerHTML =
				'<li class="fixed"><span class="grip"></span><span class="nm">Start button<small>Always first: one click and you are studying</small></span><label class="switch"><input type="checkbox" role="switch" checked disabled aria-label="Start button, always on"><i></i></label></li>' +
				all().map((m, k) => `<li class="${m.hidden ? "off" : ""}" data-k="${k}"><span class="grip" title="Drag to reorder"></span><span class="nm">${name(m)}<small>${$(".mod-why", m).textContent}</small></span><label class="switch"><input type="checkbox" role="switch" ${m.hidden ? "" : "checked"} aria-label="Show ${name(m)}"><i></i></label></li>`).join("");
			sheet.hidden = scrim.hidden = false;
			sheet.focus();
		}
		function closeSheet() { if (sheet && !sheet.hidden) { sheet.hidden = scrim.hidden = true; $("[data-edit-home]").focus(); } }
		list.addEventListener("change", (ev) => {
			const li = ev.target.closest("li[data-k]");
			const m = all()[li.dataset.k];
			setHidden(m, !ev.target.checked);
			li.classList.toggle("off", !ev.target.checked);
		});
		$("[data-edit-home]").addEventListener("click", openSheet);
		scrim.addEventListener("click", closeSheet);
		for (const b of $$("[data-sheet-close]", sheet)) b.addEventListener("click", closeSheet);
		$("[data-sheet-reset]", sheet).addEventListener("click", () => { for (const m of all()) setHidden(m, false); openSheet(); });
		note?.querySelector("button").addEventListener("click", openSheet);
		if (params.get("edit") === "1") openSheet();
	}

	// ---------- library ----------
	const lib = $("[data-library]");
	if (!lib) return;
	const PAGE = 18;
	const p = new URLSearchParams(location.search);
	const S = {
		q: p.get("q") ?? "", kind: p.get("kind") ?? "all", topic: p.get("topic") ?? "all",
		starred: p.get("starred") === "1", fresh: p.get("new") === "1", since: p.get("since") ?? "",
		sort: p.get("sort") ?? "newest", view: p.get("view") ?? "list", shown: PAGE,
	};
	const out = $("[data-results]", lib);
	const status = $("[data-status]", lib);
	const kindChips = $("[data-kind-chips]", lib);
	const topicChips = $("[data-topic-chips]", lib);
	const chip = (key, val, label, n, on) => `<button type="button" class="chip" data-${key}="${val}" aria-pressed="${on}">${label}<span class="c">${n}</span></button>`;
	kindChips.innerHTML = '<span class="lbl">Kind</span>' + chip("kind", "all", "All kinds", ENTRIES.length, S.kind === "all") +
		GROUPS.map(([g, n]) => chip("kind", g, n, ENTRIES.filter((e) => KINDS[e.kind].group === g).length, S.kind === g)).join("");
	topicChips.innerHTML = '<span class="lbl">Topic</span>' + chip("topic", "all", "All topics", ENTRIES.length, S.topic === "all") +
		Object.entries(TOPICS).map(([k, t]) => chip("topic", k, t.name, ENTRIES.filter((e) => e.topic === k).length, S.topic === k)).join("");
	const search = $("input[type=search]", lib);
	search.value = S.q;

	const STATE_ORDER = { due: 0, progress: 1, new: 2, done: 3 };
	const hot = (e) => score(e.topic) + (e.topic === "c6" ? 6.5 : 0) + (e.state === "done" ? -4 : 0);
	function pick() {
		const q = S.q.trim().toLowerCase();
		let list = ENTRIES.filter((e) =>
			(S.kind === "all" || KINDS[e.kind].group === S.kind) &&
			(S.topic === "all" || e.topic === S.topic) &&
			(!S.starred || stars.has(e.id)) &&
			(!S.fresh || e.state === "new") &&
			(!S.since || dateOf(e) >= S.since) &&
			(!q || `${e.title} ${e.sum} ${TOPICS[e.topic].name} ${kindLabel(e)}`.toLowerCase().includes(q)));
		const cmp = {
			newest: (a, b) => dateOf(b).localeCompare(dateOf(a)),
			hot: (a, b) => hot(b) - hot(a),
			due: (a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || (b.due ?? 0) - (a.due ?? 0),
			shortest: (a, b) => a.min - b.min,
		}[S.sort];
		list = list.map((e, i) => [e, i]).sort(([a, i], [b, j]) => cmp(a, b) || i - j).map(([e]) => e);
		return list;
	}
	function dayHead(d, list) {
		const n = days(d);
		const label = n === 0 ? `Today · ${dm(d, true)}` : n === 1 ? `Yesterday · ${dm(d, true)}` : dm(d, true);
		const added = list.filter((e) => e.added === d).length;
		const changed = list.length - added;
		const sub = [added && `${added} added`, changed && `${changed} changed`].filter(Boolean).join(", ");
		return `<h2 class="day-head">${label}<small>${n === 0 ? "update run 06:10 · " : ""}${sub}</small></h2>`;
	}
	function draw() {
		const list = pick();
		const page = list.slice(0, S.shown);
		const grid = S.view === "grid";
		const item = (e) => (grid ? card(e, { sum: true }) : row(e, { sum: true, why: true }));
		const wrap = (items) => (grid ? items : `<ul class="entries">${items}</ul>`);
		let html = "";
		if (!list.length) {
			html = `<div class="lib-empty"><h3>Nothing matches</h3><p>No entry ${describe()}.</p><button type="button" class="btn" data-clear>Clear search and filters</button></div>`;
		} else if (S.sort === "newest") {
			const groups = [];
			for (const e of page) {
				const d = dateOf(e);
				if (!groups.length || groups.at(-1).d !== d) groups.push({ d, items: [] });
				groups.at(-1).items.push(e);
			}
			html = groups.map((g) => dayHead(g.d, g.items) + wrap(g.items.map(item).join(""))).join("");
		} else {
			html = wrap(page.map(item).join(""));
		}
		out.className = grid && list.length ? "lib-grid" : "lib-list";
		out.innerHTML = html;
		const left = list.length - page.length;
		$("[data-more]", lib).hidden = left <= 0;
		$("[data-more] button", lib).textContent = left > PAGE ? `Load ${PAGE} more · ${left} older` : `Load ${left} older entries`;
		const filtered = S.q || S.kind !== "all" || S.topic !== "all" || S.starred || S.fresh || S.since;
		status.innerHTML = `<span>Showing ${page.length} of ${list.length}${list.length !== ENTRIES.length ? ` (${ENTRIES.length} in all)` : " entries"}</span>` +
			(S.since ? `<span class="why">added since ${dm(S.since, true)}</span>` : "") +
			(filtered ? '<button type="button" data-clear>Clear filters</button>' : "");
	}
	function describe() {
		const parts = [];
		if (S.kind !== "all") parts.push(`in ${GROUPS.find(([g]) => g === S.kind)[1]}`);
		if (S.topic !== "all") parts.push(`about ${TOPICS[S.topic].name}`);
		if (S.q) parts.push(`contains “${S.q}”`);
		if (S.starred) parts.push("is starred");
		if (S.fresh) parts.push("is new");
		return parts.join(", ").replace(/, ([^,]*)$/, " and $1") || "is here yet";
	}
	function setPressed(sel, attr, val) { for (const b of $$(sel, lib)) b.setAttribute("aria-pressed", String(b.dataset[attr] === val)); }
	function syncControls() {
		setPressed("[data-kind]", "kind", S.kind);
		setPressed("[data-topic]", "topic", S.topic);
		setPressed("[data-sort]", "sort", S.sort);
		setPressed("[data-view]", "view", S.view);
		$("[data-toggle=starred]", lib).setAttribute("aria-pressed", String(S.starred));
		$("[data-toggle=fresh]", lib).setAttribute("aria-pressed", String(S.fresh));
		search.value = S.q;
	}
	lib.addEventListener("click", (ev) => {
		const b = ev.target.closest("button");
		if (!b || b.matches("[data-star]")) return;
		const d = b.dataset;
		if (d.kind) S.kind = d.kind;
		else if (d.topic) S.topic = d.topic;
		else if (d.sort) S.sort = d.sort;
		else if (d.view) S.view = d.view;
		else if (d.toggle) S[d.toggle] = !S[d.toggle];
		else if ("clear" in d) Object.assign(S, { q: "", kind: "all", topic: "all", starred: false, fresh: false, since: "" });
		else if (b.closest("[data-more]")) { S.shown += PAGE; draw(); return; }
		else return;
		S.shown = PAGE;
		syncControls();
		draw();
	});
	search.addEventListener("input", () => { S.q = search.value; S.shown = PAGE; draw(); });
	document.addEventListener("stars-changed", () => { if (S.starred) draw(); });
	syncControls();
	draw();
})();
