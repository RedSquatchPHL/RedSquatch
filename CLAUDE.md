# Instructions for Claude sessions

## Before touching anything that already exists
Before editing, running, publishing or deleting any existing workflow, Drive file, service or
data store, read `SYSTEMS.md` in the private repo `RedSquatchPHL/claude-context`. If it isn't in
your session, attach it first (cloud sessions: `add_repo`).

- Work data is off limits unless the user asks for it specifically.
- Ask what an existing system is for before changing it. Something that looks broken may be deliberate.
- Prefer read-only or dry runs first.

## This repo is public
Never commit secrets, tokens, webhook URLs, work folder names or work content here.

## Notes
- Merging to `master` triggers Coolify auto-deploys of the API and site.
- Update `SYSTEMS.md` (in `claude-context`) when you change an integration.
