# Submission manager, sixth version (SM6): agent jobs

Status: design, written 2026-11-22. Builds on SM1 to SM5. Decisions: S13, S14, S44 in `.agents/plans/SUBMISSION-MANAGER.md`.

## What it adds

An **agent** is one YAML file: its instructions, the operations it may call, and the other agents it may call. An **agent run** executes that file on the app's own Temporal worker and leaves a record: what it was asked, each step it took, and its answer. ax is not used yet (S44).

An agent has no power of its own. It calls the same operations the chat calls, as an AI caller, so every rule already built holds: what it writes is marked `ai`, it cannot overwrite what the user typed (S40), profile entries it adds wait for their review (S18), and it cannot submit or send (S27, S43).

## Choices made by the design's author

- **The loop lives in the workflow.** One model call is one activity; one operation call is one activity; calling another agent is a child workflow. A run therefore survives a worker restart and shows up in Temporal like every other workflow in the app.
- **Tools are the API's operations, called over HTTP** by the worker with the caller name `agent` (a new `startedBy` value, treated like `chat` and `mcp` everywhere: refused by `attendedOnly`, origin `ai`, S40 and S18 protections on).
- **The model comes from the chat's configuration** (`ANTHROPIC_API_KEY` and the chat's default model); a file may name another model id. Tests use the AI SDK's mock model, as the chat's tests do.
- **Agent files live in `agents/` at the repository root**, one file per agent, read at start and on each `agents.list`. A file that does not validate is listed with its error and cannot run.
- **A switch** (S14): `AGENTS_ENABLED`, off by default. Off: `agents.list` and `agents.get` still work, so the chat or Claude Code can read an agent's instructions and do the same task itself from the same definition (S13); `agents.run` answers `PRECONDITION_FAILED`.
- **Limits per run**: `maxSteps` from the file (default 12, at most 40), depth of agents calling agents at most 3, and an agent cannot call itself directly or through another. A tool result longer than 20,000 characters is cut with a note.
- **Limits on fan-out and cost** (added after review, because third-party text in a posting, a form or a mail can steer a run): at most **8 tool calls are run per model reply** (each of the others is answered to the model as "too many tool calls in one step"); at most **10 child runs in the whole tree** of a top-level run (counted in the database from the root down, at the moment a child would start, so a child of a child counts against the same 10; the refusal is an outcome the model reads and starts no run); at most **3 top-level runs in the state `running`** at once (`agents.run` answers `TOO_MANY_REQUESTS`, reason `too_many_runs`; counted and inserted under one lock, and a child run of a running run does not count as another run); and a **ceiling on the tokens one run uses**, input plus output over every model call, set by `AGENT_MAX_TOKENS` on the worker (default 400000): when a model reply that still asks for tools takes the total past it, the run fails with the ceiling as its error (a final answer is still delivered). The numbers are constants of `loop.ts`.
- **No JSON columns.** A run's inputs are rows. A step row keeps short text summaries, not payloads.

## The agent file

```yaml
name: field-filler            # must equal the file name, [a-z0-9-]+
description: Fill a submission's fields from the personal data store
inputs:
  submissionId: { type: number, description: The submission to fill, required: true }
model: default                # or a model id
maxSteps: 12
tools:                        # operation names from the contract
  - submissions.get
  - submissions.suggestions
  - submissions.setFields
  - profile.list
agents:                       # other agent files this one may call
  - answer-writer
instructions: |
  You fill the fields of one job application ...
```

- `inputs` types: `text`, `number`, `yes_no`. They are given to the model as a first message of `name: value` lines.
- `tools`: each must be an existing operation that is not `attendedOnly`. An unknown or attended operation makes the file invalid.
- `agents`: each becomes a tool named `agent_<name>` whose inputs are that agent's `inputs`, and whose result is that agent's final answer.
- The run's answer is the model's last text.

## Package `packages/agents` (`@exporter/agents`)

Imports no other `@exporter/*` package. It offers: reading and validating agent files (`definition.ts`, with the `yaml` package and Zod), the run tables and their store, and the pure loop step (`loop.ts`: given the messages so far and a model reply, what to do next), so the workflow stays thin.

### Tables

`agent_runs`: `id`; `agent` (name); `status` (`running`, `done`, `failed`, `cancelled`); `answer` (text, null); `error` (text, null); `parent_run_id` (self reference, set null); `submission_id` (plain integer, null; set when an input is named `submissionId`; foreign key set null in the hand-written migration); `started_by`; `workflow_id`; `steps` (count); `input_tokens`, `output_tokens`; `started_at`, `finished_at`.

`agent_run_inputs`: `id`; `run_id` (cascade); `name`; `value` (text).

`agent_run_steps`: `id`; `run_id` (cascade); `number`; `kind` (`model`, `tool`, `agent`); `name` (the operation or agent; null for `model`); `request` (text, at most 2,000 characters: the tool's input as text, or empty); `result` (text, at most 2,000 characters: the model's text, the tool's outcome, or the error); `ok` (boolean); `child_run_id` (null unless `agent`); `created_at`.

All three go wholly into `READONLY_EXCLUDED`.

## Worker

- Workflow `agentRun({runId, agent, depth})`: loads the definition (activity), then loops: activity `agentModelStep` (calls the model with the messages and the tool list), record the step; for each tool call, activity `agentCallOperation` (HTTP to the API with `x-exporter-started-by: agent`) or `executeChild(agentRun)` for an agent tool; append results; stop on a reply with no tool call, on `maxSteps`, on cancel, or on an activity that fails after its retries. Ends by writing the answer or the error.
- Model steps retry twice; operation calls do not retry writes (a failed call's error text goes back to the model as the tool's result).
- The worker gets the API's address from a setting (`API_URL`, default the local one `task dev` uses).

## Operations

| Operation | Route | Effect | Input | Output |
| --- | --- | --- | --- | --- |
| `agents.list` | `GET /agents` | read | none | `{enabled: boolean, agents: AgentSummary[]}` |
| `agents.get` | `GET /agents/{name}` | read | `{name}` | `AgentDefinition` (everything in the file, plus `valid` and `error`) |
| `agents.run` | `POST /agents/{name}/runs` | write | `{name, inputs: {name, value}[]}` | `AgentRun` (status `running`) |
| `agents.getRun` | `GET /agents/runs/{id}` | read | `{id}` | `AgentRun` with `steps` |
| `agents.listRuns` | `GET /agents/runs` | read | `{agent?, submissionId?, limit?}` | `{runs: AgentRun[]}` |
| `agents.cancelRun` | `POST /agents/runs/{id}/cancel` | write | `{id}` | `AgentRun` |

`agents.run` validates the inputs against the file, writes the run row and starts the workflow; it does not wait. It may be called from the page, the CLI, MCP and chat. An agent cannot call `agents.run` as a tool (it calls agents only through its `agents` list).

## Agents shipped

Five files, each small, as the first real uses:

- `field-filler`: fills a submission from the store with `fromProfile`, calls `answer-writer` for free-text questions with no stored answer, and ends with a list of what it filled, what it skipped and what is still empty.
- `answer-writer`: drafts one answer for one question, from the posting, the company record and stored answers; writes it into the field with an origin note; does not save it to the store.
- `cv-tailor`: copies a CV version for a submission, reorders and edits the copy for the posting without inventing experience, and ends with a summary of its changes. It does not attach the version.
- `company-brief`: writes interview preparation notes for a submission from the posting, the company record, the stage history and linked mail threads; saves them as the note of the newest stage row.
- `follow-up-writer`: writes a mail draft for a submission that has gone quiet; never sends.

## Page

- New tab **Agents**: the agents with their description, tools and whether the feature is on; a run form built from `inputs`; recent runs with status.
- Run detail: inputs, steps in order (model text, each call with its short request and result, child runs as links), the answer, and "Cancel" while running. It refreshes while the run is running.
- Submission detail: "Run an agent" (those with a `submissionId` input) and the submission's runs.

## MCP and chat instructions

Add: `agents_list` shows what agents exist; with the feature on, start one with `agents_run` and tell the user where to watch it; with it off, read the agent with `agents_get` and do the task yourself following its instructions and using only its tools.

## Phases

1. Package: definition reading and validation, tables, store, the pure loop step, with tests. Migrations and exclusions. `startedBy` value `agent` through contract, router gate and origin mapping, with tests that it is treated as an AI caller.
2. Worker: the two activities and the workflow, tested with the mock model and a fake operation caller (including: tool error goes back to the model; `maxSteps`; child agent; depth limit; cycle refused; cancel).
3. Contract and router for `agents.*`, with API tests (switch off; invalid file; attended tool in a file refused).
4. The five agent files, each validated by a test that loads the real `agents/` folder.
5. Page, prompts, settings, Dockerfiles (the worker image needs `agents/`), documents.

After each phase: `bun run typecheck`, `bun run lint`, `bun run test` with `TEST_DATABASE_URL` set to the throwaway server.
