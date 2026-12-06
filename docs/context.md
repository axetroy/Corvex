# Context management

Corvex keeps a conversation usable after it has produced far more text than the model's context window. It does this in layers rather than by a single truncation rule:

1. **Request budgets** bound how much earlier history and tool output are injected into one request.
2. **ACP folding** turns older material into summaries the model itself writes.
3. **The SDK safety net** compacts near the physical window limit if folding has not already happened.
4. **The rolling summary** preserves dropped conversation turns across requests.

Proactive folding is handled by [acp-kernel](https://github.com/ranxianglei/acp-kernel), a stateless compression library. Corvex owns the model call, persistence, tool registration and redaction; there is no built-in replacement engine.

## How folding works

At the start of each turn, before history is injected into the Pi session, Corvex:

- reads the stored compression state and content cache for the conversation from `conversation_acp_state`;
- counts the real input tokens (falling back to a conservative estimate) and runs `core.processTurn()` once;
- injects a bounded context nudge when the kernel recommends folding, and registers the `compress`, `decompress`, `search_context` and `acp_status` tools for this turn.

When the model calls `compress`, the engine applies the fold with `core.applyCompression()`. Model-written summaries are redacted before being stored. A successful fold writes a native SDK `compaction` checkpoint and returns the same summary as `compactionSummary`, so the conversation runner can reuse it instead of asking the model to summarize the dropped turns again.

The nudge is a suggestion, so Corvex does not rely on the model obeying it. At the end of a turn, if a nudge shown earlier is still pending (the kernel only clears that marker when a fold lands or usage drops), or if context usage has reached the emergency line, the host writes the summary itself and applies one fold. The fold reuses the same `compress()` path, so it is redacted, persisted and turned into a `compaction` checkpoint exactly like a model-initiated one, and it surfaces as its own context notice. A failed fallback fold is logged and retried on the next turn.

Compression state carries a model/window fingerprint. Forked conversations do not copy it; they rebuild the reference map from the copied history. The pending-nudge marker lives in that same state, so restoring a checkpoint or switching model resets the fallback counter together with the compression state. All read-modify-write operations for one conversation are serialized by an in-process lock, so concurrent turns and subagents cannot overwrite each other. Kernel failures are fail-open: the original messages are sent unchanged.

## Related settings

These runtime settings are grouped under **Context governance** in the admin console, split into collapsible sections for budgets, compaction, hard limits and observability. See [Configuration](./configuration.md) for full types and limits.

| Group | Keys |
|---|---|
| Engine-independent budgets | `max_input_tokens`, `history_token_budget`, `turn_tool_result_bytes`, `auto_context_tune`, `agent_overflow_retry_attempts` |
| SDK safety net | `compaction_reserve_tokens`, `compaction_keep_recent_tokens` |
| History summary | `summary_enabled`, `daily_token_budget` |
| Limits | `git_tool_call_limit`, `task_max_rounds`, `task_max_output_tokens`, `task_max_rounds_hard`, `task_max_output_tokens_hard`, `max_tool_calls_hard` |
| Observability | `context_inspect_enabled`, `context_inspect_max_items`, `context_inspect_max_preview_chars` |

## Observability

The conversation **Context** panel shows, per request, window usage, estimated tokens, the SDK compaction threshold and cache hit rate. It also shows the number of active summary blocks and the total tokens compressed. Context notices from folds appear in the timeline like other process events.

All summaries, notices and snapshots pass through the shared redaction and size bounds before they reach SQLite or the UI.

## Offline context report

`context-report` runs the ACP decision logic over existing conversations without calling a model or modifying them:

```sh
pnpm start -- context-report --min-turns 10 --limit 20 --output context-report.md
```

It reports each conversation's estimated tokens, context usage, whether the kernel would nudge, the compressible token count and active block count. Token counts come from persisted session entries when available, because those include tool results; older conversations fall back to stored message text. See [Operations](./operations.md) for other CLI commands.

## Safety boundaries

- Host absolute paths never reach the model; repository files use virtual `worktree://` paths.
- Summaries are treated as untrusted history data and are redacted before persistence.
- The SDK's near-window compaction and the physical window retry remain in place.
- `acp-kernel` is MIT-licensed with an additional attribution requirement; see the [README](https://github.com/axetroy/Corvex#acknowledgements).
