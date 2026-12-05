# Using the console

Once you are signed in, the console opens on **Conversations**. This page tours the workspace and the day-to-day interactions. To set up the service and sign in, follow [Getting started](./guide).

## Start a conversation

Use the repository and branch pickers to start one: search projects by full path, then pick a branch. The server resolves and pins that branch's head SHA when a message is queued; conversations and their turns are stored in SQLite and one turn per conversation can run at a time.

If the branch moves before a queued turn starts, that turn ends as `stale`; send the message again to use the current revision.

## Report a bug

Click the robot button in the bottom-right corner to **Report a bug** from any page. On a conversation page it records the conversation ID and current turn; elsewhere it is submitted unbound. Administrators review reports at `#/admin/feedback`, update their handling status and download a redacted Markdown issue (`.md`) containing the context and every turn with its trajectory and execution records, ready to hand to an Agent.

## Workspace views

The workspace fills the viewport and offers several views:

- **Chat** — the Markdown transcript. Assistant replies fill in token by token while a turn runs, with the model's thinking and each tool call shown separately in a process block above the final reply. The conversation's system prompt appears as a collapsible block above the transcript, and every settled reply shows its copy action, generation speed, duration and producing model. Long conversations mount only the most recent messages by default; **Show earlier messages** at the top of the transcript expands the window, and jumping to an older turn from the turn navigator expands far enough to include it.
- **Activity records** (`records`) — the execution records of the turns in this conversation.
- **Trace** — one merged timeline of every turn's model, tool and context activity, switchable to a single turn. Context compaction and trimming notices carry bounded before/after snapshots.
- **Context** — a per-request inspection: window usage, a composition bar for system / tools / user / injected / assistant / tool-result tokens, a request timeline, a per-item browser with redacted previews and context events. Selecting a request updates every section; collection can be disabled in Settings → Budget.
- **Stats** — model usage and elapsed time for the whole conversation, with a per-turn breakdown.
- **Changes** — bounded per-file diffs of the conversation ref, with a turn filter and inline Monaco diff viewer.
- **Git** — a read-only commit graph of the project mirror, with the pinned SHA and saved conversation commits highlighted, expandable commit details and downloadable patches.
- **File panel** — a toggled side pane that browses the pinned worktree (falling back to GitLab files if the worktree has not been prepared), previews images and opens text files in a read-only code viewer.

## Composer and skills

The composer completes slash commands from the conversation skills configured by an administrator in **Settings → Skills**. A skill follows the [Agent Skills specification](https://agentskills.io/specification): a name, a description and a Markdown prompt template with optional `$ARGUMENTS`. Typing `/` shows the enabled skills in a scrollable list. The command name is replaced by the skill template before the request is sent, so a bare `/docs` still carries a complete instruction; these are **turn-local instructions to the model only** and never create tasks, change conversation state or publish to GitLab.

Bundled files stay verbatim in the skill directory and can be read through `skill://` URIs; `SKILL.md` may live in a subdirectory and is discovered recursively. The model sees a compact `<available_skills>` catalog (name, description and virtual location) and loads a full skill body with `read_file` when relevant — `disable-model-invocation: true` hides it from that catalog, `user-invocable: false` hides it from the `/` menu.

Personal skills live in the front-end **User settings** page (not the admin Settings): only you can see and edit them; on a name collision the global skill wins and yours stays available as `me:<name>` (`/me:<name>`). Use **Check updates** on either Skills page to re-download remote skills and compare hashes, then apply an update from the result list; local changes are flagged before overwrite. **Check consistency** reports lock/disk drift without restoring.

To import skills, choose **Import skills** in either the admin Skills page or User settings: upload a ZIP (max 10 MiB), or point at a GitHub repository, a GitLab project (using your signed-in token), or a direct HTTPS ZIP URL. Branch / tag / SHA is optional; leaving it empty uses the repository default branch. A preview lists every skill found in the source with all of them checked by default; uncheck the ones you do not want and confirm. Only the selected skills are written to disk; each keeps its source and content hash in the local lock file for later verification and offline restore.

## Queue, interject and checkpoints

The composer footer has a compact **+** attachment button and a visible **Add to queue** action: click it or press ⌘/Ctrl+Enter to save the message for the next turn instead of sending it now. Sending while a turn runs interjects into that turn by default; use **Add to queue** for the next turn.

Personal preferences also include **Keep question visible**, which pins the current question while you read long replies. Between turns, hover the checkpoint row to reveal **Restore checkpoint** (moves this conversation back to that state, discarding unpublished changes) and **Fork from here** (starts a new conversation from it). A running or queued turn shows a **Stop** button that cancels it.

The composer footer also has a per-user reasoning-level selector beside the model picker (`off` through `max`); it applies to the next turn and is disabled when an administrator turns reasoning off globally. User message bubbles stick to the top of the transcript while you read a long answer, including when you jump to a turn from the turn navigator, so you always see which question the reply answers.

Below the composer a compact context brief shows the latest request's window usage and token count; click it to open the **Context** tab.

## Next steps

- Read [What the agent can do](./capabilities) for the tools and write boundaries.
- Review every option in the [Configuration reference](./configuration).
- Follow [Runtime and operations](./operations) for deployment, backups and troubleshooting.