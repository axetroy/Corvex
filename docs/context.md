# Context management

Corvex keeps a conversation usable after it has produced far more text than the model's context window. It does this in layers rather than by a single truncation rule:

1. **Request budgets** bound how much earlier history and tool output are injected into one request.
2. **The context engine** folds older material into summaries the model itself writes.
3. **The SDK safety net** compacts near the physical window limit if the engine has not already done so.
4. **The rolling summary** preserves dropped conversation turns across requests.

The engine is selected with `agent.context_engine`.

## Engines

| Value | Behaviour |
|---|---|
| `acp-kernel` (default) | Proactive folding is delegated to [acp-kernel](https://github.com/ranxianglei/acp-kernel), a stateless compression library. Corvex owns model calls, persistence, tool registration and redaction. |
| `corvex` | Fallback: only the Pi SDK's near-window compaction remains active. No proactive folding, microcompaction or adaptive threshold. |

Switching the runtime setting applies to subsequent turns immediately; no restart or migration is required. Existing ACP state is invalidated automatically when the model or context window changes.

## How the ACP engine works

At the start of each turn, before history is injected into the Pi session, Corvex:

- reads the stored compression state and content cache for the conversation from `conversation_acp_state`;
- counts the real input tokens (falling back to a conservative estimate) and runs `core.processTurn()` once;
- injects a bounded context nudge when the kernel recommends folding, and registers the `compress`, `decompress`, `search_context` and `acp_status` tools for this turn.

When the model calls `compress`, the engine applies the fold with `core.applyCompression()`. Model-written summaries are redacted before being stored. A successful fold writes a native SDK `compaction` checkpoint and returns the same summary as `compactionSummary`, so the conversation runner can reuse it instead of asking the model to summarize the dropped turns again.

Compression state carries a model/window fingerprint. Forked conversations do not copy it; they rebuild the reference map from the copied history. All read-modify-write operations for one conversation are serialized by an in-process lock, so concurrent turns and subagents cannot overwrite each other. Kernel failures are fail-open: the original messages are sent unchanged.

## Related settings

These are runtime settings editable in the admin console under **Context governance** (also reachable from the regular Settings page in earlier builds). See [Configuration](./configuration.md) for full types and limits.

| Key | Purpose |
|---|---|
| `context_engine` | Choose `acp-kernel` or the `corvex` fallback. |
| `context_window` / `max_input_tokens` | Model window and hard input cap for one request. |
| `history_token_budget` | Token budget for earlier turns re-injected into a request. |
| `turn_tool_result_bytes` | Soft checkpoint for cumulative tool output within a turn. |
| `compaction_reserve_tokens` / `compaction_keep_recent_tokens` | Reserve for SDK compaction output and the verbatim recent tail it keeps. |
| `summary_enabled` | Persist a rolling summary of dropped history turns. |

`compaction_trigger_percent` and `compaction_dynamic_threshold` are retained for older installations and the A/B report; they no longer drive runtime compaction in either engine.

## Observability

The conversation **Context** panel shows, per request, window usage, estimated tokens, the SDK compaction threshold and cache hit rate. When `acp-kernel` is active it additionally shows the number of active summary blocks and the total tokens compressed. Context notices from folds appear in the timeline like other process events.

All summaries, notices and snapshots pass through the shared redaction and size bounds before they reach SQLite or the UI.

## Offline A/B comparison

`context-ab` replays decision logic over existing conversations without calling a model or modifying them:

```sh
pnpm start context-ab --config configs/config.yaml --min-turns 10 --limit 20 --output context-ab.md
```

It reports each conversation's estimated tokens, the static fallback threshold and its compaction decision, plus the ACP engine's context usage, nudge decision and compressible token count. Token counts come from persisted session entries when available, because those include tool results; older conversations fall back to stored message text. See [Operations](./operations.md) for other CLI commands.

## Safety boundaries

- Host absolute paths never reach the model; repository files use virtual `worktree://` paths.
- Summaries are treated as untrusted history data and are redacted before persistence.
- The SDK's near-window compaction and the physical window retry remain in place even with `acp-kernel` active.
- `acp-kernel` is MIT-licensed with an additional attribution requirement; see the [README](https://github.com/axetroy/Corvex#acknowledgements).
