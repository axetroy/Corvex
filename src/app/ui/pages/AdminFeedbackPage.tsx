import { useEffect, useState } from "react";
import { Button, Input, Modal, Pagination, Select, Table, Tag, Typography } from "antd";
import type { TableColumnsType } from "antd";
import { FiEdit2, FiFileText, FiRefreshCw } from "react-icons/fi";
import { fetchJson, sendJson } from "../lib/api.js";
import { downloadFile } from "../lib/download.js";
import { errorMessage } from "../../../errors.js";
import { formatDate, formatRelativeTime } from "../lib/format.js";
import type { Copy, Locale } from "../lib/i18n.js";
import type { ConversationFeedback, ConversationFeedbackFilter, ConversationFeedbackStatus } from "../lib/types.js";
import { AdminPage } from "../components/AdminPage.js";
import { ErrorBanner, Panel } from "../components/common.js";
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
/** 默认只看未解决（待处理 + 处理中），已解决的反馈切到筛选项再看。 */
type FeedbackFilter = ConversationFeedbackFilter | "all";
const defaultFilter: FeedbackFilter = "unresolved";

/** 管理中心「反馈」页：查看用户提交的 BUG、记录处理状态并导出对应会话。 */
export function AdminFeedbackPage({ copy, locale }: Props) {
  const [items, setItems] = useState<ConversationFeedback[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<FeedbackFilter>(defaultFilter);
  const [token, setToken] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<ConversationFeedback | undefined>();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    const query = new URLSearchParams({ limit: String(pageSize), offset: String((page - 1) * pageSize) });
    if (status !== "all") query.set("status", status);
    fetchJson<FeedbackPage>(`/api/ops/admin/feedback?${query.toString()}`, copy)
      .then((result) => {
        if (!active) return;
        setItems(result.items ?? []);
        setTotal(result.total ?? 0);
      })
      .catch((cause: unknown) => active && setError(errorMessage(cause)))
      .finally(() => { if (active) setLoading(false); });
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

  async function downloadIssue(item: ConversationFeedback): Promise<void> {
    setError("");
    try {
      await downloadFile(
        `/api/ops/admin/feedback/${encodeURIComponent(item.id)}/export`,
        `feedback-${item.conversationId.slice(0, 8) || "global"}-${item.id.slice(0, 8)}.md`,
        copy,
        "text/markdown",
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
      width: "11%",
      render: (value: string) => <Typography.Text className="admin-feedback-user" title={value}>{value}</Typography.Text>,
    },
    {
      title: copy.adminFeedbackColumnConversation,
      dataIndex: "conversationId",
      width: "14%",
      render: (value: string) => (value
        ? <Typography.Text className="admin-feedback-id" code title={value}>{value.slice(0, 8)}</Typography.Text>
        : <Typography.Text type="secondary">{copy.none}</Typography.Text>),
    },
    {
      title: copy.adminFeedbackColumnTurn,
      dataIndex: "turnId",
      width: "14%",
      render: (value: string) => (value
        ? <Typography.Text className="admin-feedback-id" code title={value}>{value.slice(0, 8)}</Typography.Text>
        : <Typography.Text type="secondary">{copy.none}</Typography.Text>),
    },
    {
      title: copy.adminFeedbackColumnContent,
      dataIndex: "content",
      width: "20%",
      render: (value: string) => (
        <Typography.Paragraph className="admin-feedback-content" ellipsis={{ rows: 1, tooltip: value }}>
          {value.replace(/\s+/g, " ")}
        </Typography.Paragraph>
      ),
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
      width: "14%",
      render: (value: string) => (
        <span className="admin-feedback-time" title={formatDate(value, copy, locale)}>
          {formatRelativeTime(value, copy)}
        </span>
      ),
    },
    {
      title: copy.adminFeedbackColumnActions,
      key: "actions",
      width: "17%",
      render: (_value, item) => (
        <div className="admin-feedback-actions">
          <Button size="small" icon={<FiEdit2 />} onClick={() => openHandle(item)}>
            {copy.adminFeedbackHandle}
          </Button>
          {item.conversationId ? (
            <Button
              size="small"
              type="link"
              icon={<FiFileText />}
              title={copy.adminFeedbackIssue}
              aria-label={copy.adminFeedbackIssue}
              onClick={() => void downloadIssue(item)}
            />
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <AdminPage
      title={copy.adminFeedbackTitle}
      description={copy.adminFeedbackHint}
      actions={(
        <Button size="small" icon={<FiRefreshCw />} onClick={() => setToken((value) => value + 1)}>
          {copy.refresh}
        </Button>
      )}
    >
      {error ? <ErrorBanner message={error} /> : null}
      <Panel title={copy.adminFeedbackListTitle}>
        <div className="admin-feedback-toolbar">
          <Typography.Text type="secondary">
            {copy.adminFeedbackTotalTemplate.replace("{total}", String(total))}
          </Typography.Text>
          <Select<FeedbackFilter>
            className="admin-feedback-filter"
            value={status}
            onChange={(value) => { setStatus(value); setPage(1); }}
            options={[
              { value: "unresolved", label: copy.adminFeedbackStatusUnresolved },
              { value: "pending", label: copy.adminFeedbackStatusPending },
              { value: "in_progress", label: copy.adminFeedbackStatusInProgress },
              { value: "resolved", label: copy.adminFeedbackStatusResolved },
              { value: "all", label: copy.adminFeedbackStatusFilterAll },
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
          loading={loading}
          pagination={false}
          tableLayout="fixed"
          locale={{ emptyText: copy.adminFeedbackEmpty }}
        />
        <div className="admin-feedback-pagination">
          <Pagination
            current={page}
            pageSize={pageSize}
            total={total}
            showSizeChanger={false}
            onChange={(next) => { setPage(next); }}
          />
        </div>
      </Panel>
      <Modal
        open={selected !== undefined}
        title={copy.adminFeedbackDetailTitle}
        width={520}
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
              {copy.adminFeedbackColumnConversation}: {selected.conversationId || copy.none}
              <br />
              {copy.adminFeedbackColumnTurn}: {selected.turnId || copy.none}
            </div>
            <Typography.Paragraph className="admin-feedback-detail-content">{selected.content}</Typography.Paragraph>
            <div className="admin-feedback-detail-field">
              <span className="admin-feedback-detail-label">{copy.adminFeedbackColumnStatus}</span>
              <Select<ConversationFeedbackStatus>
                className="admin-feedback-detail-status"
                value={selected.status}
                onChange={(value) => setSelected({ ...selected, status: value })}
                options={statuses.map((value) => ({ value, label: statusLabel(value) }))}
                aria-label={copy.adminFeedbackColumnStatus}
              />
            </div>
            <div className="admin-feedback-detail-field is-column">
              <span className="admin-feedback-detail-label">{copy.adminFeedbackNote}</span>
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
          </div>
        ) : null}
      </Modal>
    </AdminPage>
  );
}
