import { useEffect, useState } from "react";
import { Button, Input, Typography } from "antd";
import { TbRobot } from "react-icons/tb";
import { fetchJson, sendJson } from "../lib/api.js";
import { errorMessage } from "../../../errors.js";
import type { Copy } from "../lib/i18n.js";
import type { ConversationDetail } from "../lib/types.js";
import "./FeedbackWidget.css";

interface Props {
  copy: Copy;
  /** 当前路由所在的会话；非会话页为空，此时反馈不绑定会话。 */
  conversationId?: string;
}

interface FeedbackContext {
  turnId: string;
  title: string;
}

/**
 * 全局 BUG 反馈入口：右下角机器人按钮展开上报面板。
 * 在会话页时读取当前会话的最后一轮并随反馈提交，便于管理员按会话导出完整轨迹。
 */
export function FeedbackWidget({ copy, conversationId }: Props) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [context, setContext] = useState<FeedbackContext | undefined>();
  const [loadingContext, setLoadingContext] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open || !conversationId) {
      setContext(undefined);
      return;
    }
    let active = true;
    setLoadingContext(true);
    fetchJson<ConversationDetail>(`/api/ops/conversations/${encodeURIComponent(conversationId)}`, copy)
      .then((detail) => {
        if (!active) return;
        const lastTurn = [...(detail.messages ?? [])]
          .reverse()
          .find((message) => message.role === "assistant" && message.turnId);
        setContext({ turnId: lastTurn?.turnId ?? "", title: detail.title ?? "" });
      })
      .catch((cause: unknown) => {
        if (active) setError(errorMessage(cause));
      })
      .finally(() => {
        if (active) setLoadingContext(false);
      });
    return () => { active = false; };
  }, [open, conversationId, copy]);

  async function submit(): Promise<void> {
    const content = text.trim();
    if (!content || busy) return;
    setBusy(true);
    setError("");
    try {
      const path = conversationId
        ? `/api/ops/conversations/${encodeURIComponent(conversationId)}/feedback`
        : "/api/ops/feedback";
      await sendJson(
        path,
        { content, ...(context?.turnId ? { turnId: context.turnId } : {}) },
        copy,
        "POST",
      );
      setText("");
      setSubmitted(true);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="feedback-widget">
      <section
        className={`feedback-widget-panel${open ? " is-open" : ""}`}
        aria-label={copy.feedbackTitle}
        aria-hidden={!open}
      >
        <div className="feedback-widget-heading">
          <span className="feedback-widget-heading-icon"><TbRobot aria-hidden="true" /></span>
          <Typography.Text strong>{copy.feedbackTitle}</Typography.Text>
          <button
            type="button"
            className="feedback-widget-close"
            aria-label={copy.feedbackClose}
            title={copy.feedbackClose}
            onClick={() => { setOpen(false); setSubmitted(false); setError(""); }}
          >
            ×
          </button>
        </div>
        <p className="feedback-widget-description">
          {conversationId ? copy.feedbackDescription : copy.feedbackDescriptionUnbound}
        </p>
        {conversationId ? (
          <div className="feedback-widget-context">
            <div className="feedback-widget-context-row">
              <span className="feedback-widget-context-label">{copy.feedbackContextConversation}</span>
              <Typography.Text className="feedback-widget-id" code title={conversationId}>
                {conversationId.slice(0, 8)}
              </Typography.Text>
              <span className="feedback-widget-context-title" title={context?.title ?? ""}>
                {context?.title ?? ""}
              </span>
            </div>
            <div className="feedback-widget-context-row">
              <span className="feedback-widget-context-label">{copy.feedbackContextTurn}</span>
              {loadingContext ? (
                <Typography.Text type="secondary">{copy.feedbackContextLoading}</Typography.Text>
              ) : context?.turnId ? (
                <Typography.Text className="feedback-widget-id" code title={context.turnId}>
                  {context.turnId.slice(0, 8)}
                </Typography.Text>
              ) : (
                <Typography.Text type="secondary">{copy.none}</Typography.Text>
              )}
            </div>
          </div>
        ) : (
          <p className="feedback-widget-context-empty">{copy.feedbackNoContext}</p>
        )}
        <Input.TextArea
          className="feedback-widget-input"
          aria-label={copy.feedbackContentLabel}
          placeholder={copy.feedbackContentPlaceholder}
          value={text}
          maxLength={2000}
          autoSize={{ minRows: 3, maxRows: 8 }}
          onChange={(event) => { setText(event.target.value); setSubmitted(false); }}
        />
        {error ? <div className="feedback-widget-error">{error}</div> : null}
        {submitted ? <div className="feedback-widget-success">{copy.feedbackSubmitted}</div> : null}
        <div className="feedback-widget-actions">
          <span className="feedback-widget-count">{text.length}/2000</span>
          <Button size="small" onClick={() => { setOpen(false); setSubmitted(false); }}>
            {copy.feedbackCancel}
          </Button>
          <Button
            size="small"
            type="primary"
            loading={busy}
            disabled={!text.trim()}
            onClick={() => void submit()}
          >
            {busy ? copy.feedbackSubmitting : copy.feedbackSubmit}
          </Button>
        </div>
      </section>
      <button
        type="button"
        className={`feedback-widget-button${open ? " is-open" : ""}`}
        aria-label={copy.feedbackOpen}
        aria-expanded={open}
        title={copy.feedbackOpen}
        onClick={() => { setOpen((value) => !value); setSubmitted(false); setError(""); }}
      >
        <TbRobot aria-hidden="true" />
      </button>
    </div>
  );
}
