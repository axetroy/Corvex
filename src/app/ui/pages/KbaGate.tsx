import { useState } from "react";
import { Button, Input, Typography } from "antd";
import { sendJson } from "../lib/api.js";
import { errorMessage } from "../../../errors.js";
import type { Copy } from "../lib/i18n.js";
import { ErrorBanner } from "../components/common.js";
import "./KbaGate.css";

interface Question {
  question: string;
  hint: string;
}

interface Props {
  copy: Copy;
  questions: Question[];
  onVerified: () => void;
}

/** 站点级知识问答门禁：在 GitLab OAuth 之前要求访客回答管理员设置的 3 个问题。 */
export function KbaGate({ copy, questions, onVerified }: Props) {
  const [answers, setAnswers] = useState<string[]>(() => questions.map(() => ""));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await sendJson("/api/auth/kba/verify", { answers }, copy, "POST");
      onVerified();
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
        <Button type="primary" block loading={busy} onClick={() => void submit()}>
          {busy ? copy.kbaSubmitting : copy.kbaSubmit}
        </Button>
      </div>
    </div>
  );
}
