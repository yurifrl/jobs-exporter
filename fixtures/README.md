# Fixtures

Recorded provider payloads: the raw records a job-data provider returned for one capped call, exactly as received. They are real job postings.

* **Not committed.** This folder is git-ignored except for this file. Do not add a fixture to git, and do not copy one into a test, a document or a chat.
* **Recorded only when Yuri asks.** Each recording is a billed provider call. Building or changing the tool is not a request to record. `scripts/record-fixture.ts` refuses to run without a terminal and waits for a typed confirmation. That is friction, not a barrier: a program such as `script` or `expect` can fake a terminal and type the word. The real limit is the cap, which the script holds to at most 50 records per call.

## Recording one

```sh
BRIGHTDATA_API_TOKEN=... bun scripts/record-fixture.ts \
  --plugin linkedin.brightdata --title "<job title>" [--location "<place>"] \
  --remote <only|any> --cap <records> --max-age-days <days>
```

The token comes from the environment: run `task envs:op` to write the git-ignored `.env` from 1Password, and Bun loads it when the script runs from the repository root. Never put the token in a tracked file. `--cap` is required, has no default and may be at most 50. `--max-age-days` runs from 1 to 30; over 30 the plugin would send no date filter. The script prints the plugin, the exact request and the cap, then waits for the word `record`.

## Fetching a run that was already triggered

If polling times out, or polling or the download fails, the script prints the provider run ID and the command to fetch it. Do not trigger again: the run is billed once and may still finish. Fetch it instead:

```sh
BRIGHTDATA_API_TOKEN=... bun scripts/record-fixture.ts \
  --plugin linkedin.brightdata --snapshot <provider run ID>
```

This polls and downloads the existing run and triggers nothing. It still needs a terminal, the token and the word `record`. The run ID is also in the sidecar (`providerRunId`).

## Layout

```text
fixtures/<plugin>/<timestamp>.json       the raw records, a JSON array
fixtures/<plugin>/<timestamp>.meta.json  what was sent, the provider run ID,
                                         the record count, how long it took
```

The sidecar is written before the billed call, with status `triggering`, and updated as soon as the provider run ID is known. The provider's answer to the trigger is saved in it (token removed), so a run whose ID did not come back still leaves a trace. While polling, an unknown status, a network error or a server error is asked again until the 30-minute deadline; only the provider's own `failed` or `canceled` ends the run. A refusal such as a 401 or 404 stops polling, since asking again would not help, and prints the `--snapshot` command. A provider run is billed once; if polling or the download fails, fetch the same run with `--snapshot` instead of triggering a new one.
