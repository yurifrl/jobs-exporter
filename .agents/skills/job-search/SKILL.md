---
name: job-search
description: Placeholder. This skill will be used when the context is job search — finding job postings, querying the local jobs database, comparing roles, and working on applications. It will work through the exporter app's MCP server (and its CLI and API). Not implemented yet.
---

# Job search

Placeholder. Nothing here works yet.

This skill will teach an agent to use the exporter app:

- **MCP server**: named tools (for example "search roles", "get job") and a read-only SQL tool over the local jobs database.
- **CLI and API**: the same operations, generated from one definition.
- **Workflow**: search a role, read what came back, judge fit against the profile, prepare an application.

To be written once v1 of the app exists. The plan is in `.agents/plans/PLAN.md`.

The previous skill (live Bright Data searches, a stopgap `sync.py` fetcher, Yuri's profile and eligibility rules, the LinkedIn and browser rules) is kept for reference in `docs/legacy/job-searching-skill/`. Carry its rules over when this skill is written.
