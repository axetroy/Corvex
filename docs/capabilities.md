# What the agent can do

Conversations are uniformly read-write. Every tool is bound to the conversation's project and worktree, and all agent output is treated as untrusted. See [Architecture](./architecture) for the turn lifecycle and safety model.

## Files

Bounded read-only tools (`read_file`, `read_dir`, `tree`, `glob`, `stat`, `git_grep`, `search_text`) and bounded write tools (`write_file`, `edit_file`, `delete_file`, `move_file`, `copy_file`).

- `search_text` can include a numbered code frame with bounded surrounding lines for each match.
- Repository paths are relative; only trusted skill roots allow absolute paths.
- Edits are committed to a per-conversation ref (`refs/conversations/<id>`) in the local mirror, so they survive worktree cleanup; they are never pushed to a GitLab branch.

## Git

A pure Git-command tool set bound to this conversation's worktree and local mirror: `git_status`, `git_log`, `git_show`, `git_diff`, `git_branches`, `git_clone`, `git_branch`, `git_checkout`, `git_pull`, `git_sync`, `git_merge`, `git_commit`, `git_push`, `git_rebase`, `git_cherry_pick` and `git_revert`. No arbitrary URL/remote and no force option.

- End-of-turn saving writes a stash-like archive to `refs/conversations/<id>` so changes survive worktree cleanup; that archive is never published and carries a generic message.
- `git_commit` creates a formal commit from those saved changes with a real message you write (or generate from the diff if `message` is omitted) and returns its SHA; its parent skips the placeholder archive chain and the formal commit becomes the conversation ref and worktree HEAD, so the generic "Corvex conversation changes" message never appears in the Git graph or pushed history. Only formal commits may be pushed.
- `git_push` fast-forwards that SHA (or an explicit SHA) to a named remote branch — if `sha` is omitted, a formal commit with a generated message is created first — and a post-push hook clears both refs and advances the sync baseline.
- Saving detaches HEAD at the archive commit, so `git_rebase` / `git_merge` see a clean worktree. A local commit alone remains an unpublished change shown in Changes; pushing clears that list.
- Merge requests are never created by Git tools: when asked, check with `list_merge_requests` and call `create_merge_request` explicitly.
- Optional parameters: `git_log.ref` and `git_branches.remote` inspect updated `origin/*` refs after `git_sync`; `git_merge.mode=ff-only` keeps a published branch pushable without rewriting history; `git_show.statOnly` returns metadata and diffstat; `git_branch.startPoint` creates a branch at a visible ref; `git_cherry_pick.appendSource` records the source SHA; `git_push.newBranch` pushes rewritten history to a fresh branch. Force push is never offered.

## GitLab

Discovery and reads (project info, issues, merge requests, changes, commits, discussions) plus lifecycle and note tools for issues and merge requests. Write tools require explicit user intent, target the conversation's bound project, and mark irreversible or public actions (delete, merge, approve) in their descriptions.

## Commands and the web

When execution is enabled in **Settings → Execution**, conversations also get `run_command`: free commands run in the pinned worktree through the configured backend (a container sandbox in production, a local backend for development), bounded by command length, timeout and output limits. The Chat process block shows a live terminal and lets you stop a single command without cancelling the turn.

Skills can also declare fixed commands in `corvex-commands` frontmatter metadata; once enabled with `corvex-commands-enabled`, the model can call them through `run_skill_command`, which executes the declared string through the same backend with the same limits, redaction and terminal display. The model cannot supply the command text or interpolate user input into it.

`web_fetch`, enabled by default, is read-only and limited to public HTTP(S) hosts with private/reserved addresses always blocked. `web_search`, also on by default, uses several free backends ranked by a composite health score (keyless backends need no API key, optional keys raise the quota, and TinyFish/TinySearch requires an API key); queries are sent to the selected engine and rate-limited backends cool down. It can be switched off in Settings → Search, where the backend order and API keys are also managed.

Skills are trusted instruction directories, not an access-control boundary.

## Subagents

The model can delegate a self-contained investigation to a subagent with a fresh context through `spawn_subagent`. Subagents run with a narrowed tool set, cannot spawn further subagents, and return only a bounded report. See [Architecture](./architecture) for the delegation model and limits.

## Next steps

- Read [Architecture](./architecture) for the turn lifecycle and safety boundaries.
- Review every option in the [Configuration reference](./configuration).
- Follow [Runtime and operations](./operations) for deployment and troubleshooting.