import { useEffect, useState } from "react";
import { Button, Input, Space, Typography } from "antd";
import { errorMessage } from "../../../errors.js";
import { kbaQuestionSignature, kbaResetOnSignatureChange } from "../lib/kbaGateState.js";
import type { Copy } from "../lib/i18n.js";
import { ErrorBanner } from "../components/common.js";
import "./KbaGate.css";

interface Question {
  id: string;
  question: string;
  hint: string;
}

interface Props {
  copy: Copy;
  questions: Question[];
  challenge: string;
  onVerified: () => void;
  /** 换一组随机题（重新抽题并更新 challenge）。 */
  onRefreshQuestions: () => Promise<void>;
}

/** 站点级知识问答门禁：在 GitLab OAuth 之前要求访客回答管理员设置的 3 个问题。 */
export function KbaGate({ copy, questions, challenge, onVerified, onRefreshQuestions }: Props) {
  const [answers, setAnswers] = useState<string[]>(() => questions.map(() => ""));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [retryAfter, setRetryAfter] = useState(0);
  // 换一组题后题目与 challenge 都变了：旧答案按 index 留着会必然答错并白耗失败额度。
  // 在 render 期同步派生状态（React 官方的 "adjusting state when props change" 模式），
  // 让输入框在换题后立即清空；限流倒计时是服务端状态，换题不解除，故保留。
  const signature = kbaQuestionSignature(questions, challenge);
  const [lastSignature, setLastSignature] = useState(signature);
  const reset = kbaResetOnSignatureChange(signature, lastSignature, questions.length);
  if (reset) {
    setLastSignature(reset.signature);
    setAnswers(reset.answers);
    setError(reset.error);
  }

  // 冷却期间显示倒计时，归零后自动恢复可提交状态。
  useEffect(() => {
    if (retryAfter <= 0) return;
    const timer = window.setInterval(() => setRetryAfter((current) => Math.max(0, current - 1)), 1_000);
    return () => window.clearInterval(timer);
  }, [retryAfter > 0]);

  async function submit(): Promise<void> {
    if (busy || retryAfter > 0) return;
    setBusy(true);
    setError("");
    try {
      // 直接读取结构化错误：429 带冷却秒数，403 带剩余尝试次数。
      const response = await fetch("/api/auth/kba/verify", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ answers, challenge }),
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
      if (response.ok) {
        onVerified();
        return;
      }
      let detail: { remaining?: number; retryAfterSeconds?: number } = {};
      try {
        detail = await response.json() as typeof detail;
      } catch {
        // 非 JSON 响应按普通失败处理。
      }
      if (response.status === 429 && detail.retryAfterSeconds) {
        setRetryAfter(detail.retryAfterSeconds);
        setError(copy.kbaLocked.replace("{seconds}", String(detail.retryAfterSeconds)));
      } else if (typeof detail.remaining === "number") {
        setError(copy.kbaWrongAttempts.replace("{count}", String(detail.remaining)));
      } else {
        setError(copy.kbaWrong);
      }
    } catch (cause) {
      setError(errorMessage(cause) + " — " + copy.kbaWrong);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="kba-gate">
      <div className="kba-gate-card">
        <Typography.Title level={3} className="kba-gate-title">{copy.kbaTitle}</Typography.Title>
        <Typography.Paragraph type="secondary">{copy.kbaDescription}</Typography.Paragraph>
        <Typography.Title level={5}>{copy.kbaHintTitle}</Typography.Title>
        {error ? <ErrorBanner message={error} /> : null}
        <div className="kba-gate-questions">
          {questions.map((item, index) => (
            <div className="kba-gate-question" key={`${item.question}-${index}`}>
              <Typography.Text strong>{index + 1}. {item.question}</Typography.Text>
              {item.hint ? (
                <div className="kba-gate-hint">
                  <span className="kba-gate-hint-label">{copy.kbaHintLabel}:</span> {item.hint}
                </div>
              ) : null}
              <Input
                value={answers[index] ?? ""}
                placeholder={copy.kbaAnswerPlaceholder}
                onChange={(event) => setAnswers((current) => {
                  const next = [...current];
                  next[index] = event.target.value;
                  return next;
                })}
                onPressEnter={() => void submit()}
              />
            </div>
          ))}
        </div>
        <Space style={{ width: "100%" }}>
          <Button type="primary" block loading={busy} disabled={retryAfter > 0} onClick={() => void submit()}>
            {retryAfter > 0
              ? copy.kbaLocked.replace("{seconds}", String(retryAfter))
              : busy ? copy.kbaSubmitting : copy.kbaSubmit}
          </Button>
          <Button block onClick={() => void onRefreshQuestions()} disabled={busy}>
            {copy.kbaRefreshQuestions}
          </Button>
        </Space>
      </div>
    </div>
  );
}
