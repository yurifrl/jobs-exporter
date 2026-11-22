# Sources design: review items and suggested fixes

From the adversarial review of the Sources page design (raw layer, postings as a view, global filters, per-source overrides, TTL). Each item has one suggested fix. Comment on any you disagree with; the rest I'll take as accepted.

## Data loss

1. **Open jobs on Greenhouse, Lever, Ashby, Himalayas and Jobicy are never "seen again"**, because those plugins skip jobs older than the last fetch. The 7-day TTL would delete them while they are still open.
   - **Fix:** full-list sources re-read their whole list on every fetch, and each job still listed gets its "last seen" updated. A job then expires 7 days after it leaves the site.

2. **The first TTL sweep would delete most of the 28,000 existing rows**, paid LinkedIn ones included.
   - **Fix:** when the change ships, set "last seen" to that day for every existing row, so nothing expires in the first 7 days. Build the keep flag in the same change.

3. **A row that expires and is fetched again comes back as a new posting**: new ID, classified again, counted as new.
   - **Fix:** on expiry, delete the content but keep a small marker (source, source ID, date). A row that returns reuses its ID and is not shown as new.

4. **A posting you are drafting an application for can expire.** The TTL exception only starts once a submission exists.
   - **Fix:** starting a draft counts as "keep". The submission manager also stores its own copy of the description.

5. **Deleting raw rows deletes their classifications**, so paid classifier work is redone if the row returns.
   - **Fix:** covered by item 3: the marker keeps the classification result.

## Matching

6. **With remote as a LinkedIn-only field, on-site and hybrid jobs from Greenhouse, Lever and Ashby become postings.**
   - **Fix:** put a "workplace" rule back on the global filter (remote only by default). LinkedIn receives it as its remote field; the other sources are matched on it locally.

7. **Max age 1 day drops many full-list jobs**, which are often more than a day old when first fetched.
   - **Fix:** max age only limits what paid sources are asked for. Full-list rows are matched on title and workplace alone; the TTL handles ageing.

8. **Max age is only checked when a link is made**, so old postings never leave the view.
   - **Fix:** follows from item 7: age stops being a matching rule. Postings leave when their raw row expires.

9. **LinkedIn results that fail the title match are paid for, hidden, then deleted after 7 days.**
   - **Fix:** show them. A LinkedIn result always becomes a posting of the filter that fetched it, marked "loose match" when the title rule fails. The run still reports the count.

10. **"Remove postings" does not stick**: the next fetch links the same rows again.
    - **Fix:** removing a posting records a "dismissed" mark for that filter and row, and matching skips dismissed pairs.

11. **"Accept everything from this source" has no filter to link to**, and would send thousands of rows to the classifier.
    - **Fix:** make it a per-source filter with an empty title, which the link table can hold. The classifier skips postings that only an accept-all filter matched.

## Fetching and cost

12. **"Add as another search" clashes with today's rule** of one run and one "since" date per filter and source.
    - **Fix:** key runs and "since" by filter, source and custom set, so two location sets run side by side.

13. **After you edit a title or location, the next fetch still only asks for jobs newer than the last run.**
    - **Fix:** changing a title or a source's custom fields resets "since" for that fetch, so it goes back the full max age once.

14. **Filters × sources × custom sets, with uncapped overrides and no monthly ceiling, has no spending limit.**
    - **Fix:** require a monthly ceiling before any paid source can be switched on, and show "this month: used / ceiling" on the LinkedIn card. Overrides stay uncapped, as you asked, but count against the ceiling.

15. **The Apify plugins (LinkedIn, Wellfound) are refused on a schedule today**, so scheduled filters will not reach them.
    - **Fix:** no change now. The source card says "runs by hand only" until a real run confirms the provider respects the cap.

16. **A cap on Greenhouse means nothing**: it is free and downloads everything.
    - **Fix:** show the cap override only on sources that bill per result. The Greenhouse "cap 300" example in the mock is dropped.

17. **Per-filter "companies" contradicts "the source fetches its whole list regardless of filters".**
    - **Fix:** companies is a setting of the source (which companies it downloads), edited on its card. It is not a per-filter field.

## Model gaps

18. **TTL is set per filter, but applies to raw rows that two filters, or none, may share.**
    - **Fix:** one TTL setting for the whole page (default 7 days), removed from the filter form.

19. **Filters lose the on/off switch**, so pausing one means deleting it and its postings.
    - **Fix:** keep the switch. An off filter stops fetching and its postings are hidden, not unlinked.

20. **The AI's database user can still read raw rows through other tables** (payloads, links, classifications, jobs, runs).
    - **Fix:** give that user views only: postings, and filtered views of classifications and jobs. Remove its access to payloads and to the link table.
