import { useEffect, useState } from "react";
import { Alert, Button, Checkbox, Input, Modal, Space, Typography } from "antd";
import { fetchJson, sendJson } from "../lib/api.js";
import { errorMessage } from "../../../errors.js";
import type { Copy } from "../lib/i18n.js";
import { AdminPage } from "../components/AdminPage.js";
import { ErrorBanner } from "../components/common.js";
import "./AdminKbaPage.css";

interface Question {
  question: string;
  hint: string;
}

interface KbaConfig {
  enabled: boolean;
  configured: boolean;
  questions: Question[];
  updatedAt?: string;
  updatedBy?: string;
}

const emptyQuestion = (): Question => ({ question: "", hint: "" });

/** 管理中心「访问验证」：设置 3 个知识与提示，答案只存哈希。 */
export function AdminKbaPage({ copy }: { copy: Copy }) {
  const [enabled, setEnabled] = useState(false);
  const [questions, setQuestions] = useState<Question[]>([emptyQuestion(), emptyQuestion(), emptyQuestion()]);
  const [answers, setAnswers] = useState<string[]>(["", "", ""]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [modal, modalContextHolder] = Modal.useModal();

  useEffect(() => {
    let active = true;
    fetchJson<KbaConfig>("/api/ops/admin/kba", copy)
      .then((config) => {
        if (!active) return;
        setEnabled(config.enabled);
        setQuestions([0, 1, 2].map((index) => config.questions[index] ?? emptyQuestion()));
      })
      .catch((cause: unknown) => { if (active) setError(errorMessage(cause)); });
    return () => { active = false; };
  }, [copy]);

  async function save(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await sendJson<KbaConfig>("/api/ops/admin/kba", {
        enabled,
        questions: questions.map((item, index) => ({ ...item, answer: answers[index] ?? "" })),
      }, copy, "PUT");
      setEnabled(result.enabled);
      setAnswers(["", "", ""]);
      setNotice(copy.kbaAdminSaved);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  function reset(): void {
    modal.confirm({
      title: copy.kbaAdminResetConfirm,
      okText: copy.kbaAdminReset,
      onOk: async () => {
        try {
          const result = await sendJson<KbaConfig>("/api/ops/admin/kba", {}, copy, "DELETE");
          setEnabled(result.enabled);
          setQuestions([emptyQuestion(), emptyQuestion(), emptyQuestion()]);
          setAnswers(["", "", ""]);
          setNotice(copy.kbaAdminSaved);
        } catch (cause) {
          setError(errorMessage(cause));
        }
      },
    });
  }

  return (
    <AdminPage title={copy.kbaAdminTitle} description={copy.kbaAdminHint}>
      {modalContextHolder}
      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <Alert type="success" showIcon message={notice} /> : null}
      <div className="kba-admin">
        <Checkbox checked={enabled} onChange={(event) => setEnabled(event.target.checked)}>
          {copy.kbaAdminEnabled}
        </Checkbox>
        {questions.map((item, index) => (
          <div className="kba-admin-question" key={index}>
            <Typography.Text strong>{copy.kbaAdminQuestion.replace("{index}", String(index + 1))}</Typography.Text>
            <Input
              value={item.question}
              placeholder={copy.kbaAdminQuestionPlaceholder}
              onChange={(event) => setQuestions((current) => {
                const next = [...current];
                next[index] = { ...(next[index] ?? emptyQuestion()), question: event.target.value };
                return next;
              })}
            />
            <Input
              value={item.hint}
              placeholder={copy.kbaAdminHintPlaceholder}
              onChange={(event) => setQuestions((current) => {
                const next = [...current];
                next[index] = { ...(next[index] ?? emptyQuestion()), hint: event.target.value };
                return next;
              })}
            />
            <Input.Password
              value={answers[index] ?? ""}
              placeholder={copy.kbaAdminAnswerPlaceholder}
              onChange={(event) => setAnswers((current) => {
                const next = [...current];
                next[index] = event.target.value;
                return next;
              })}
            />
          </div>
        ))}
        <Space>
          <Button type="primary" loading={busy} onClick={() => void save()}>{copy.kbaAdminSave}</Button>
          <Button danger onClick={reset}>{copy.kbaAdminReset}</Button>
        </Space>
      </div>
    </AdminPage>
  );
}
