# Interviews, debriefs, stories and CV probes (ST6)

This file is for the parts of a run that deal with interviews: the user's debriefs, their story bank and the questions their CV invites. The design is `docs/designs/study-st6.md` (sections 4, 5, 6 and 10). Everything is in English.

Debriefs, interview rows and stories are the user's own data. You read them, tag, pick and draft within the rules below, and you never write them as if they were theirs.

## Reading debriefs and interview rows

- `study_listDebriefs` (no filter, or `{ submissionId }`): each debrief has the round `kind`, the day held, a note, and its questions with `outcome` (nailed, shaky, blanked) and the topic slug, `null` when untagged.
- `study_listTopics` and `study_home` show each interview row with `at`, `kind` and `covers`.
- A question the user was asked in a real round is the strongest demand evidence there is. It outranks the posting, as a recruiter's mail does.
- Never treat a report from an outside site (Glassdoor, Reddit, Blind, a question list) as a question asked. Reported interview questions from outside sites are not collected at all: do not search for them and do not store them.

## Tagging untagged questions

For each question whose topic is `null`:

1. Call `study_suggestTopics { text }` with the question's text. It is a word match, not AI; it can miss.
2. Prefer an existing slug from `study_listTopics` and `demand.md`. Tag it with `study_tagQuestion { questionId, topic }`. The app refuses a question that already has a tag (`already_tagged`): leave it alone. A tag never changes the text or the outcome. A question's ID stays the same when the user edits the debrief (questions are updated in place by position; only questions they remove from the end go), and your tag stays yours while they keep its topic.
3. Only when no existing topic fits, create one with `study_setDemand`: a new slug and title, and the question's own text as the quote for that debrief's submission. The question is the user's own report, so it is a true quote. Then tag the question with the new slug.
4. A question that is not about a study topic (small talk, "why this company") stays untagged. Do not force it.

## CV evidence for a topic

A claim on the CV lowers the topic's gap a little, and is what an interviewer will dig into.

1. Read the items with `cv_listItems`. Use only items with `contentBy: user` that a CV version picks; the app refuses an item no CV picks (`cv_item_unused`). An item Claude wrote is not their claim.
2. For a topic you are touching, add `cv: [{ cvItemId, quote }]` (up to 10) to its entry in `study_setDemand`. The quote is copied exactly from that item's current text, after whitespace is collapsed, and is a phrase: at least 15 characters and 3 words. Check each quote against the text before sending.
3. `cv` is replaced whole, like `demand`: send every entry the topic should keep.
4. No item shows the topic: send no `cv`. Never stretch an item to fit.

## Interview kind and covers

`study_setInterview { submissionId, at, kind?, covers? }`:

- Set `kind` and `covers` only from a calendar event or a recruiter's mail that says it ("a 45 minute technical round on Kubernetes and incident response"). Put the words that say so in the report, with where they came from.
- `covers` is what the mail or event lists, in its words. Never add topics you think the round will cover.
- No evidence, no kind, no covers, no date. The rule for `at` in step 2 of `SKILL.md` stands.

## The probes step

A probe is a question an interviewer may ask about one line of the user's CV, with a list of what a strong answer contains. The CV is not a source of technical fact, so a probe is not a card.

1. Pick the CV versions: the one attached to each active submission, or the default version when none is attached. `cv_getVersion` gives the picked items.
2. For each picked bullet (and experience, project, highlight or summary) that has `contentBy: user` and no live probe in `study_listProbes`, write one to three probes. Most recent experience first. At most 15 probes in a day, all callers together; the app refuses more (`probe_cap`).
3. Write each probe by the rules below, then run the fresh-agent check, then send them with `study_addProbes { probes: [{ cvItemId, question, points }] }` (up to 15, all or nothing). On `probes_refused`, read every problem, fix them, send again; at most two resends.
4. **Stale probes:** `study_listProbes { stale: "yes" }` lists probes whose CV line changed. For each one, write a new probe for the line as it is now (same rules, same check), add it, then `study_retireProbe { id }` the old one. Never retire a probe without adding its replacement unless the line is gone or no longer fits a probe.

### Writing rule

- The question asks about their claim, the way an interviewer would: "You cut costs by 37%. How did you measure that?"
- Two to five points. Each says what a strong answer contains: a step to describe, a number to give, a trade-off to name, a limit to admit.
- A point never states a fact about the user: no number, tool, date or result that is not already in the CV line. Only they can answer the question.
- A technical sub-question ("how does a canary analysis decide to roll back?") is a fact with a primary source. It is a card or a check on the topic's page (`writing.md`), never a probe.

Good probe (CV line: "Cut the monthly cloud bill by 37% by rightsizing node pools"):

- Question: "You cut the cloud bill by 37%. How did you know the saving was real?"
- Points: "Say how you measured 37%: before and after, over what period", "Name what else changed in that period and how you ruled it out", "Say what you gave up, if anything, to get the saving".

Bad probe (same line):

- Point: "The cost was $40k a month." This states a fact about the user that is not on the CV line, so the point could be wrong, and they would be practising against it.
- Question: "How does the Kubernetes cluster autoscaler pick which node to remove?" This is a technical fact. It belongs on a card.

### Fresh-agent check

Before sending, spawn one fresh subagent. Give it each probe and the CV line it is about, and nothing else: no topic, no reasons. Ask it for each probe: "Does any point state a fact about the user rather than what a good answer covers? Is any question really a technical fact?" A yes to either: rewrite the probe, or drop it. Log why.

## The stories step

For each interview within 14 days (`at` from `study_home` or `study_listTopics`):

1. `profile_listStories { reviewed: "yes" }`. Only reviewed stories are the user's. A draft (`reviewed: false`) is never picked: the app refuses it (`story_unreviewed`).
2. Choose up to 3 and call `study_pickStories { submissionId, storyIds }`. Choose by:
   - the interview's `covers`, when set;
   - the round kind (a behavioural round wants ownership, conflict, failure; a hiring-manager round wants leadership and delivery; a technical round wants few stories);
   - the posting's own language about values, read from `postings_get` (what it says about ownership, ambiguity, customers).
3. Pick fewer, or none, when the reviewed stories do not fit. Never pick to fill the three. The interview row must exist (`interview_unknown` otherwise): do not create one to pick against.
4. Explain each pick in the report in one line: which story, which round, and the words it matched.

## Drafting stories

Only as a draft, only from the user's own words.

- The source is what they said in this conversation, or a debrief note they wrote. Nothing else: not the CV, not a posting, not your guess of what they might have done.
- `profile_setStory` writes it as a draft (`origin: ai`, not reviewed). Fill `originNote` with where the words came from ("The user, this chat, 4 Dec: the on-call story" or "debrief 12 note"). The app refuses a draft without it.
- At most 5 drafts created a day (deleting one does not give it back), and 20 waiting in all (`draft_cap`).
- You may edit or delete only your own unreviewed drafts (`story_not_draft` for anything else). Never overwrite the user's story.
- Keep their wording. Split it into situation, task, action and result without adding a detail they did not give. A part they did not give stays short and honest; if a part is missing, ask them instead of drafting.
- Tell the user the drafts are waiting for their review. They review them on the page.

## Limits

- Never invent a story, a question asked, an outcome, a round kind or a date.
- Never call `study.debrief`, `study.updateDebrief`, `study.deleteDebrief` or `profile.reviewStory`. MCP does not offer them; never reach them another way (CLI, HTTP).
- `study_tagQuestion` only on an untagged question.
- Never write a story's content except as a draft.
- Never treat an anecdotal report as a question asked, and never collect reported interview questions from outside sites.

## Report items

- Debriefs read (count, and which rounds).
- Questions tagged (the question, the topic, and whether the topic was new).
- CV evidence recorded (topic, item title).
- Interview kinds and covers set, each with the mail or event words and where they came from.
- Probes written and dropped (the dropped one, and the fresh agent's answer), stale probes rewritten.
- Stories picked, one line each on why.
- Drafts waiting for the user's review (title and `originNote`).
