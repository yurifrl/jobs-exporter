// Click-through behaviour for the Study mocks. No network, no dependencies.
(() => {
	const $ = (s, r = document) => r.querySelector(s);
	const $$ = (s, r = document) => [...r.querySelectorAll(s)];

	// Segmented controls (5 / 12 / 30 minutes on home).
	for (const seg of $$(".seg")) {
		seg.addEventListener("click", (e) => {
			const b = e.target.closest("button");
			if (!b) return;
			for (const x of $$("button", seg)) x.setAttribute("aria-pressed", String(x === b));
			const minutes = b.dataset.min;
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
	for (const g of $$("[data-check]")) if (!g.closest("[data-drill]")) wireCheck(g);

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
				$(".card-face", node).addEventListener("click", () => node.classList.add("flipped"));
				for (const g of grades) g.addEventListener("click", next);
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
				cons.style.display = "block";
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
})();
