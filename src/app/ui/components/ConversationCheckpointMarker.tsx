import { useEffect, useState } from "react";
import { useVisibilityGatedInterval } from "../lib/useVisibilityGatedInterval.js";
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
  onConversationChange?: (conversationId: string) => void;
  onChanged?: () => void;
}

interface Checkpoint {
  sha: string;
  parentSha: string;
  paths: string[];
}

/** 两轮之间的检查点操作：平时隐藏，鼠标移到这一行才浮出。 */
export function ConversationCheckpointMarker({
  conversationId, turnId, copy, onConversationChange, onChanged,
}: Props) {
  const [checkpoint, setCheckpoint] = useState<Checkpoint | undefined>();
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [forkOpen, setForkOpen] = useState(false);
  const [forkMessage, setForkMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // 切换轮次时才清空；定时刷新必须保留已有检查点，否则弹窗会被卸载而自动关闭。
  useEffect(() => {
    setCheckpoint(undefined);
  }, [conversationId, turnId]);

  // 自持刷新节奏：外层历史气泡不再随 15s 轮询 token 重建，检查点自己按可见性轮询，
  // 合并进后台标签页时暂停、回到前台立即补一次。
  const [refreshToken, setRefreshToken] = useState(0);
  useVisibilityGatedInterval(() => setRefreshToken((value) => value + 1), 15_000, true);

  useEffect(() => {
    let active = true;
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

  if (!checkpoint) return null;

  return (
    <div className="conversation-checkpoint-marker">
      <div className="conversation-checkpoint-actions">
        <button
          type="button"
          className="conversation-checkpoint-button"
          title={copy.restoreCheckpointTitle}
          onClick={() => setRestoreOpen(true)}
        >
          <FiRotateCcw aria-hidden="true" />
          <span>{copy.gitChangesRestore}</span>
        </button>
        <button
          type="button"
          className="conversation-checkpoint-button"
          title={copy.forkConversationTitle}
          onClick={() => { setForkMessage(""); setForkOpen(true); }}
        >
          <FiGitBranch aria-hidden="true" />
          <span>{copy.gitChangesFork}</span>
        </button>
      </div>
      {error ? <Typography.Text type="danger" className="conversation-checkpoint-error">{error}</Typography.Text> : null}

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
          {copy.restoreCheckpointConfirm.replace("{count}", String(checkpoint.paths.length))}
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
