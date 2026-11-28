import { useEffect, useState } from "react";
import { Button, Input, Modal, Pagination, Select, Table, Tag, Typography } from "antd";
import type { TableColumnsType } from "antd";
import { fetchJson, sendJson } from "../lib/api.js";
import { downloadJson } from "../lib/download.js";
import { errorMessage } from "../../../errors.js";
import { formatDate } from "../lib/format.js";
import type { Copy, Locale } from "../lib/i18n.js";
import type { ConversationFeedback, ConversationFeedbackStatus } from "../lib/types.js";
import { AdminPage } from "../components/AdminPage.js";
import { ErrorBanner } from "../components/common.js";
import "./AdminFeedbackPage.css";

interface Props {
  copy: Copy;
  locale: Locale;
}

interface FeedbackPage {
  items: ConversationFeedback[];
  total: number;
}

const pageSize = 10;
const statuses: readonly ConversationFeedbackStatus[] = ["pending", "in_progress", "resolved"];

/** 管理中心「反馈」页：查看用户提交的 BUG、记录处理状态并导出对应会话。 */
export function AdminFeedbackPage({ copy, locale }: Props) {
  const [items, setItems] = useState<ConversationFeedback[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<ConversationFeedbackStatus | "">("");
  const [token, setToken] = useState(0);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<ConversationFeedback | undefined>();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ limit: String(pageSize), offset: String((page - 1) * pageSize) });
    if (status) query.set("status", status);
    fetchJson<FeedbackPage>(`/api/ops/admin/feedback?${query.toString()}`, copy)
      .then((result) => {
        if (!active) return;
        setItems(result.items ?? []);
        setTotal(result.total ?? 0);
      })
      .catch((cause: unknown) => active && setError(errorMessage(cause)));
    return () => { active = false; };
  }, [copy, page, status, token]);

  function statusLabel(value: ConversationFeedbackStatus): string {
    if (value === "in_progress") return copy.adminFeedbackStatusInProgress;
    if (value === "resolved") return copy.adminFeedbackStatusResolved;
    return copy.adminFeedbackStatusPending;
  }

  async function save(): Promise<void> {
    if (!selected || busy) return;
    setBusy(true);
    setError("");
    try {
      await sendJson(
        `/api/ops/admin/feedback/${encodeURIComponent(selected.id)}`,
        { status: selected.status, note },
        copy,
        "PATCH",
      );
      setSelected(undefined);
      setToken((value) => value + 1);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function exportConversation(item: ConversationFeedback): Promise<void> {
    setError("");
    try {
      await downloadJson(
        `/api/ops/admin/feedback/${encodeURIComponent(item.id)}/export`,
        `conversation-${item.conversationId.slice(0, 8)}.json`,
        copy,
      );
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  function openHandle(item: ConversationFeedback): void {
    setSelected(item);
    setNote(item.note);
  }

  const columns: TableColumnsType<ConversationFeedback> = [
    {
      title: copy.adminFeedbackColumnUser,
      dataIndex: "username",
      width: "12%",
      render: (value: string) => <Typography.Text copyable>{value}</Typography.Text>,
    },
    {
      title: copy.adminFeedbackColumnConversation,
      dataIndex: "conversationId",
      width: "14%",
      render: (value: string) => <Typography.Text code title={value}>{value.slice(0, 8)}</Typography.Text>,
    },
    {
      title: copy.adminFeedbackColumnTurn,
      dataIndex: "turnId",
      width: "12%",
      render: (value: string) => (value
        ? <Typography.Text code title={value}>{value.slice(0, 8)}</Typography.Text>
        : <Typography.Text type="secondary">{copy.none}</Typography.Text>),
    },
    {
      title: copy.adminFeedbackColumnContent,
      dataIndex: "content",
      width: "26%",
      render: (value: string) => <Typography.Text ellipsis title={value}>{value}</Typography.Text>,
    },
    {
      title: copy.adminFeedbackColumnStatus,
      dataIndex: "status",
      width: "10%",
      render: (value: ConversationFeedbackStatus) => (
        <Tag color={value === "resolved" ? "success" : value === "in_progress" ? "processing" : "default"}>
          {statusLabel(value)}
        </Tag>
      ),
    },
    {
      title: copy.adminFeedbackColumnCreated,
      dataIndex: "createdAt",
      width: "12%",
      render: (value: string) => <Typography.Text>{formatDate(value, copy, locale)}</Typography.Text>,
    },
    {
      title: copy.adminFeedbackColumnActions,
      key: "actions",
      width: "14%",
      render: (_value, item) => (
        <div className="admin-feedback-actions">
          <Button size="small" onClick={() => openHandle(item)}>{copy.adminFeedbackHandle}</Button>
          {item.conversationId ? (
            <Button size="small" type="link" onClick={() => void exportConversation(item)}>
              {copy.adminFeedbackExport}
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <AdminPage
      title={copy.adminFeedbackTitle}
      description={copy.adminFeedbackHint}
      actions={<Button size="small" onClick={() => setToken((value) => value + 1)}>{copy.refresh}</Button>}
    >
      {error ? <ErrorBanner message={error} /> : null}
      <div className="admin-feedback-filter">
        <Select<ConversationFeedbackStatus | "">
          value={status}
          onChange={(value) => { setStatus(value); setPage(1); }}
          options={[
            { value: "", label: copy.adminFeedbackStatusFilterAll },
            ...statuses.map((value) => ({ value, label: statusLabel(value) })),
          ]}
          aria-label={copy.adminFeedbackColumnStatus}
        />
      </div>
      <Table<ConversationFeedback>
        className="admin-feedback-table"
        rowKey="id"
        size="small"
        columns={columns}
        dataSource={items}
        pagination={false}
        tableLayout="fixed"
        locale={{ emptyText: copy.adminFeedbackEmpty }}
      />
      <Pagination
        current={page}
        pageSize={pageSize}
        total={total}
        showSizeChanger={false}
        onChange={(next) => { setPage(next); }}
      />
      <Modal
        open={selected !== undefined}
        title={copy.adminFeedbackDetailTitle}
        okText={copy.adminFeedbackSave}
        cancelText={copy.feedbackCancel}
        confirmLoading={busy}
        onCancel={() => setSelected(undefined)}
        onOk={() => void save()}
      >
        {selected ? (
          <div className="admin-feedback-detail">
            <div className="admin-feedback-detail-meta">
              {copy.adminFeedbackColumnUser}: {selected.username}
              <br />
              {copy.adminFeedbackColumnConversation}: {selected.conversationId}
              <br />
              {copy.adminFeedbackColumnTurn}: {selected.turnId || copy.none}
            </div>
            <Typography.Paragraph className="admin-feedback-detail-content">{selected.content}</Typography.Paragraph>
            <Select<ConversationFeedbackStatus>
              className="admin-feedback-detail-status"
              value={selected.status}
              onChange={(value) => setSelected({ ...selected, status: value })}
              options={statuses.map((value) => ({ value, label: statusLabel(value) }))}
              aria-label={copy.adminFeedbackColumnStatus}
            />
            <Input.TextArea
              className="admin-feedback-detail-note"
              aria-label={copy.adminFeedbackNote}
              placeholder={copy.adminFeedbackNotePlaceholder}
              value={note}
              maxLength={2000}
              autoSize={{ minRows: 3, maxRows: 8 }}
              onChange={(event) => setNote(event.target.value)}
            />
          </div>
        ) : null}
      </Modal>
    </AdminPage>
  );
}
