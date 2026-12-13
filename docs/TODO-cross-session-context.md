# TODO: give Claude sessions shared context

**Problem (2026-12-13):** Each Claude session starts with no knowledge of what other sessions
built or why. An earlier session created the "WS-TODO" n8n workflows (work-folder action items
in Google Drive synced into RedSquatch). A later session saw them as an unknown, failing
workflow, edited one and dry-ran it against the work folders. No work file was written to,
but it was only caught because the dry run showed the writeback would have rebuilt files
from task lines only. The session had no way to know the folders were work content.

**Goal:** find an MCP server or other tool so a new session can see what exists, who/what owns
it, and what is off limits, before it touches anything.

## Candidates to look into
- **Memory / knowledge-graph MCP** (e.g. the reference `memory` server in
  modelcontextprotocol/servers): persistent facts shared across sessions.
- **Read other sessions' history:** the claude-code-remote tools `list_sessions` /
  `list_events` can read earlier sessions' transcripts. Not used so far. Would a session
  reliably find the right one?
- **n8n side:** `save_user_preference` (instance-level guardrails, e.g. "WS-TODO workflows touch
  WORK data; never edit or run without asking"), plus tags and workflow descriptions/notes
  marking work vs. personal.
- **Repo side:** a `CLAUDE.md` / `docs/SYSTEMS.md` listing each integration, its owner, what it
  reads and writes, and hard "do not touch" areas. Cheapest option; every session reads it.
- **Task or notes store** (e.g. Notion, Drive doc) that sessions are told to check first.

## Open questions
- Which of these loads automatically at session start, instead of relying on Claude to look?
- Can a guardrail also be enforced (permissions or hooks), not just written down?

## Interim rule
Before editing or running anything that already exists (workflows, Drive files, services),
ask what it is for and whether it touches work data.
