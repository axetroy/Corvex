import { useEffect, useState } from "react";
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

/** 管理中心「运行中会话」：重启前确认没有还在排队或执行的轮次。 */
export function AdminActiveConversationsPage({ copy, locale }: Props) {
  const [items, setItems] = useState<ActiveConversation[]>([]);
  const [generatedAt, setGeneratedAt] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [token, setToken] = useState(0);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    let active = true;
    fetchJson<ActiveConversationsResponse>("/api/ops/admin/active-conversations", copy)
      .then((result) => {
        if (!active) return;
        setItems(result.items ?? []);
        setGeneratedAt(result.generatedAt ?? "");
        setError("");
        setNow(Date.now());
      })
      .catch((cause: unknown) => { if (active) setError(errorMessage(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [copy, token]);

  // 3s 数据轮询在后台标签页暂停，回前台补一次；1s 时钟只驱动相对时间文案。
  useVisibilityGatedInterval(() => setToken((value) => value + 1), refreshIntervalMs, true);
  useEffect(() => {
    const clock = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(clock);
  }, []);

  /** 已运行时长由开始时间推导；非法时间戳显示占位，不抛异常打断整页。 */
  function elapsed(item: ActiveConversation): string {
    const started = Date.parse(item.createdAt);
    if (!Number.isFinite(started)) return copy.invalidDate;
    return copy.adminActiveElapsed.replace("{seconds}", String(Math.max(0, Math.floor((now - started) / 1000))));
  }

  const columns: TableColumnsType<ActiveConversation> = [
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
      render: (value: string, item) => (
        <div className="admin-active-meta">
          <Typography.Text type="secondary" title={formatDate(value, copy, locale)}>
            {formatRelativeTime(value, copy, now)}
          </Typography.Text>
          <Typography.Text type="secondary">{elapsed(item)}</Typography.Text>
        </div>
      ),
    },
  ];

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
