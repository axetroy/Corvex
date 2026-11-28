import { useEffect, useState } from "react";
import { Input, Modal, Typography } from "antd";
import { FiGitBranch, FiRotateCcw } from "react-icons/fi";
import { fetchJson, sendJson } from "../lib/api.js";
import { errorMessage } from "../../../errors.js";
import type { Copy } from "../lib/i18n.js";
import "./ConversationCheckpointMarker.css";

interface Props {
  conversationId: string;
  turnId: string;
  copy: Copy;
  refreshToken?: number;
  onConversationChange?: (conversationId: string) => void;
  onChanged?: () => void;
}

interface Checkpoint {
  sha: string;
  parentSha: string;
  paths: string[];
}

/** 聊天时间线里的检查点标记：VSCode 风格的细线 + 还原/派生操作。 */
export function ConversationCheckpointMarker({
  conversationId, turnId, copy, refreshToken = 0, onConversationChange, onChanged,
}: Props) {
  const [checkpoint, setCheckpoint] = useState<Checkpoint | undefined>();
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [forkOpen, setForkOpen] = useState(false);
  const [forkMessage, setForkMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setCheckpoint(undefined);
    fetchJson<Checkpoint>(
      `/api/ops/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(turnId)}/checkpoint`,
      copy,
    ).then((result) => {
      if (active) setCheckpoint(result);
    }).catch(() => {
      if (active) setCheckpoint(undefined);
    });
    return () => { active = false; };
  }, [conversationId, turnId, copy, refreshToken]);

  async function restore(): Promise<void> {
    if (!checkpoint) return;
    setBusy(true);
    setError("");
    try {
      await sendJson(
        `/api/ops/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(turnId)}/restore`,
        { confirm: true }, copy, "POST",
      );
      setRestoreOpen(false);
      onChanged?.();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function fork(): Promise<void> {
    if (!forkMessage.trim()) return;
    setBusy(true);
    setError("");
    try {
      const created = await sendJson<{ conversationId: string }>(
        `/api/ops/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(turnId)}/fork`,
        { message: forkMessage }, copy, "POST",
      );
      setForkOpen(false);
      setForkMessage("");
      onChanged?.();
      onConversationChange?.(created.conversationId);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`conversation-checkpoint-marker${checkpoint ? "" : " is-idle"}`}>
      <span className="conversation-checkpoint-line" aria-hidden="true" />
      <span className="conversation-checkpoint-dot" aria-hidden="true" />
      <span className="conversation-checkpoint-line" aria-hidden="true" />
      {checkpoint ? (
        <>
          <span className="conversation-checkpoint-hover-content">
            <Typography.Text className="conversation-checkpoint-label">{copy.gitChangesRestore}</Typography.Text>
            <button
              type="button"
              className="conversation-checkpoint-action"
              aria-label={copy.gitChangesFork}
              title={copy.gitChangesFork}
              onClick={() => { setForkMessage(""); setForkOpen(true); }}
            >
              <FiGitBranch aria-hidden="true" />
            </button>
            <button
              type="button"
              className="conversation-checkpoint-action"
              aria-label={copy.gitChangesRestore}
              title={copy.gitChangesRestore}
              onClick={() => setRestoreOpen(true)}
            >
              <FiRotateCcw aria-hidden="true" />
            </button>
          </span>
          <span className="conversation-checkpoint-line is-tail" aria-hidden="true" />
          {error ? <Typography.Text type="danger" className="conversation-checkpoint-error">{error}</Typography.Text> : null}
        </>
      ) : null}

      <Modal
        open={restoreOpen}
        title={copy.restoreCheckpointTitle}
        okText={copy.gitChangesRestore}
        cancelText={copy.feedbackCancel}
        confirmLoading={busy}
        onCancel={() => setRestoreOpen(false)}
        onOk={() => void restore()}
      >
        <Typography.Text>
          {copy.restoreCheckpointConfirm.replace("{count}", String(checkpoint?.paths.length ?? 0))}
        </Typography.Text>
      </Modal>
      <Modal
        open={forkOpen}
        title={copy.forkConversationTitle}
        okText={copy.forkConversationSubmit}
        cancelText={copy.feedbackCancel}
        confirmLoading={busy}
        onCancel={() => setForkOpen(false)}
        onOk={() => void fork()}
      >
        <Input.TextArea
          value={forkMessage}
          onChange={(event) => setForkMessage(event.target.value)}
          placeholder={copy.forkConversationPlaceholder}
          autoSize={{ minRows: 3, maxRows: 8 }}
          maxLength={20_000}
          aria-label={copy.forkConversationPlaceholder}
        />
      </Modal>
    </div>
  );
}
