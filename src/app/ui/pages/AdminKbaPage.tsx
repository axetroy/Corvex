import { useEffect, useState } from "react";
import { Alert, Button, Checkbox, Input, Modal, Space, Typography } from "antd";
import { fetchJson, sendJson } from "../lib/api.js";
import { errorMessage } from "../../../errors.js";
import { maxKbaQuestions, minKbaQuestions } from "../../../kba-constants.js";
import type { Copy } from "../lib/i18n.js";
import { AdminPage } from "../components/AdminPage.js";
import { ErrorBanner } from "../components/common.js";
import "./AdminKbaPage.css";

interface Question {
  id?: string;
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
const initialQuestions = (): Question[] => [emptyQuestion(), emptyQuestion(), emptyQuestion()];

/** 管理中心「访问验证」：维护题库（每次随机抽 3 题），答案只存哈希、不回显。 */
export function AdminKbaPage({ copy }: { copy: Copy }) {
  const [enabled, setEnabled] = useState(false);
  const [questions, setQuestions] = useState<Question[]>(initialQuestions);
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
        const loaded = config.questions ?? [];
        setQuestions(loaded.length ? loaded : initialQuestions());
        setAnswers(loaded.map(() => ""));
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
        questions: questions.map((item, index) => ({
          ...item, answer: answers[index] ?? "",
        })),
      }, copy, "PUT");
      setEnabled(result.enabled);
      const saved = result.questions ?? [];
      setQuestions(saved.length ? saved : initialQuestions());
      setAnswers(saved.map(() => ""));
      setNotice(copy.kbaAdminSaved);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  function addQuestion(): void {
    setQuestions((current) => [...current, emptyQuestion()]);
    setAnswers((current) => [...current, ""]);
  }

  function removeQuestion(index: number): void {
    setQuestions((current) => current.filter((_, position) => position !== index));
    setAnswers((current) => current.filter((_, position) => position !== index));
  }

  function reset(): void {
    modal.confirm({
      title: copy.kbaAdminResetConfirm,
      okText: copy.kbaAdminReset,
      onOk: async () => {
        try {
          const result = await sendJson<KbaConfig>("/api/ops/admin/kba", {}, copy, "DELETE");
          setEnabled(result.enabled);
          setQuestions(initialQuestions());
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
        <Typography.Text type="secondary">
          {copy.kbaAdminCount.replace("{count}", String(questions.length))}
        </Typography.Text>
        {questions.map((item, index) => (
          <div className="kba-admin-question" key={item.id ?? `new-${index}`}>
            <div className="kba-admin-question-head">
              <Typography.Text strong>{copy.kbaAdminQuestion.replace("{index}", String(index + 1))}</Typography.Text>
              <Button
                type="link"
                danger
                size="small"
                disabled={questions.length <= minKbaQuestions}
                onClick={() => removeQuestion(index)}
              >
                {copy.kbaAdminRemove}
              </Button>
            </div>
            <Input
              value={item.question}
              placeholder={copy.kbaAdminQuestionPlaceholder}
              onChange={(event) => setQuestions((current) => current.map((entry, position) =>
                position === index ? { ...entry, question: event.target.value } : entry))}
            />
            <Input
              value={item.hint}
              placeholder={copy.kbaAdminHintPlaceholder}
              onChange={(event) => setQuestions((current) => current.map((entry, position) =>
                position === index ? { ...entry, hint: event.target.value } : entry))}
            />
            <Input.Password
              value={answers[index] ?? ""}
              placeholder={copy.kbaAdminAnswerPlaceholder}
              onChange={(event) => setAnswers((current) => current.map((value, position) =>
                position === index ? event.target.value : value))}
            />
          </div>
        ))}
        <Space>
          <Button disabled={questions.length >= maxKbaQuestions} onClick={() => void addQuestion()}>
            {copy.kbaAdminAdd}
          </Button>
          <Button type="primary" loading={busy} onClick={() => void save()}>{copy.kbaAdminSave}</Button>
          <Button danger onClick={reset}>{copy.kbaAdminReset}</Button>
        </Space>
      </div>
    </AdminPage>
  );
}
