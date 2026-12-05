import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Alert, Button, Table, Tag, Typography } from "antd";
import type { TableColumnsType } from "antd";
import { FiActivity, FiRefreshCw } from "react-icons/fi";
import { fetchJson } from "../lib/api.js";
import { errorMessage } from "../../../errors.js";
import { conversationsPath } from "../lib/routing.js";
import { formatDate, formatRelativeTime } from "../lib/format.js";
import type { Copy, Locale } from "../lib/i18n.js";
import type { ActiveConversation, ActiveConversationsResponse } from "../lib/types.js";
import { AdminPage } from "../components/AdminPage.js";
import { ErrorBanner } from "../components/common.js";
import { useVisibilityGatedInterval } from "../lib/useVisibilityGatedInterval.js";
import "./AdminActiveConversationsPage.css";

interface Props {
  copy: Copy;
  locale: Locale;
}

const refreshIntervalMs = 3_000;

/**
 * 「启动时间」单元格：自带 1s 时钟，只重渲这一小块相对时间/已运行时长，
 * 不再让整页 Table 每秒重渲（此前页面级 now state 每秒触发全表 reconcile）。
 */
function RelativeTime({ value, copy, locale }: { value: string; copy: Copy; locale: Locale }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  const started = Date.parse(value);
  const elapsedText = Number.isFinite(started)
    ? copy.adminActiveElapsed.replace("{seconds}", String(Math.max(0, Math.floor((now - started) / 1000))))
    : copy.invalidDate;
  return (
    <div className="admin-active-meta">
      <Typography.Text type="secondary" title={formatDate(value, copy, locale)}>
        {formatRelativeTime(value, copy, now)}
      </Typography.Text>
      <Typography.Text type="secondary">{elapsedText}</Typography.Text>
    </div>
  );
}

/** 管理中心「运行中会话」：重启前确认没有还在排队或执行的轮次。 */
export function AdminActiveConversationsPage({ copy, locale }: Props) {
  const [items, setItems] = useState<ActiveConversation[]>([]);
  const [generatedAt, setGeneratedAt] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [token, setToken] = useState(0);

  useEffect(() => {
    let active = true;
    fetchJson<ActiveConversationsResponse>("/api/ops/admin/active-conversations", copy)
      .then((result) => {
        if (!active) return;
        setItems(result.items ?? []);
        setGeneratedAt(result.generatedAt ?? "");
        setError("");
      })
      .catch((cause: unknown) => { if (active) setError(errorMessage(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [copy, token]);

  // 3s 数据轮询在后台标签页暂停，回前台补一次（相对时间/运行时长的 1s 刷新在 RelativeTime 叶子内）。
  useVisibilityGatedInterval(() => setToken((value) => value + 1), refreshIntervalMs, true);

  const columns: TableColumnsType<ActiveConversation> = useMemo(() => [
    {
      title: copy.adminActiveColumnStatus,
      dataIndex: "status",
      width: 100,
      render: (value: ActiveConversation["status"]) => (
        <Tag color={value === "running" ? "processing" : "warning"}>{copy.statuses[value]}</Tag>
      ),
    },
    {
      title: copy.adminActiveColumnConversation,
      dataIndex: "conversationId",
      width: 200,
      render: (value: string, item) => (
        <div className="admin-active-conversation">
          <Link to={conversationsPath(value)} title={value}>
            {item.title || value.slice(0, 8)}
          </Link>
          <Typography.Text type="secondary" code title={value}>{value.slice(0, 8)}</Typography.Text>
          {item.attemptCount > 1 ? (
            <Typography.Text type="secondary">{copy.adminActiveAttempt.replace("{count}", String(item.attemptCount))}</Typography.Text>
          ) : null}
        </div>
      ),
    },
    {
      title: copy.adminActiveColumnProject,
      dataIndex: "projectName",
      width: 160,
      render: (value: string, item) => (
        <div className="admin-active-meta">
          <Typography.Text title={value}>{value}</Typography.Text>
          <Typography.Text type="secondary" title={`${copy.adminActiveColumnBranch}: ${item.targetBranch}`}>
            {item.targetBranch}
          </Typography.Text>
        </div>
      ),
    },
    {
      title: copy.adminActiveColumnOwner,
      dataIndex: "ownerUsername",
      width: 110,
      render: (value: string) => <Typography.Text title={value}>{value || copy.none}</Typography.Text>,
    },
    {
      title: copy.adminActiveColumnRequest,
      dataIndex: "request",
      render: (value: string) => (
        <div className="admin-active-request" title={value}>{value || copy.none}</div>
      ),
    },
    {
      title: copy.adminActiveColumnStarted,
      dataIndex: "createdAt",
      width: 140,
      render: (value: string) => <RelativeTime value={value} copy={copy} locale={locale} />,
    },
  ], [copy, locale]);

  return (
    <AdminPage
      title={copy.adminActiveTitle}
      description={copy.adminActiveHint}
      actions={(
        <Button icon={<FiRefreshCw />} loading={loading} onClick={() => setToken((value) => value + 1)}>
          {copy.refresh}
        </Button>
      )}
    >
      {error ? <ErrorBanner message={error} /> : null}
      {items.length === 0 ? (
        <Alert
          className="admin-active-alert"
          type="success"
          showIcon
          icon={<FiActivity />}
          message={copy.adminActiveSafe}
          description={generatedAt ? formatDate(generatedAt, copy, locale) : undefined}
        />
      ) : (
        <Alert
          className="admin-active-alert"
          type="warning"
          showIcon
          icon={<FiActivity />}
          message={copy.adminActiveBusy.replace("{count}", String(items.length))}
          description={copy.adminActiveAutoRefresh}
        />
      )}
      <Table<ActiveConversation>
        className="admin-active-table"
        rowKey="turnId"
        size="small"
        loading={loading}
        dataSource={items}
        columns={columns}
        pagination={false}
        scroll={{ x: 900 }}
        locale={{ emptyText: copy.adminActiveSafe }}
      />
    </AdminPage>
  );
}
