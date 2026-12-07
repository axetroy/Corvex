import { useEffect, useState, type ReactNode } from "react";
import { Alert, Button, Card, Col, Progress, Row, Statistic, Typography } from "antd";
import {
  FiActivity, FiAlertCircle, FiBarChart2, FiClock,
  FiDatabase, FiDollarSign, FiMessageSquare, FiRefreshCw,
} from "react-icons/fi";
import { fetchJson } from "../lib/api.js";
import { errorMessage } from "../../../errors.js";
import type { Copy } from "../lib/i18n.js";
import { formatStorageBytes } from "../lib/storage.js";
import { formatTokenCount } from "../lib/format.js";
import type { ConversationTurnStatus } from "../../../model.js";
import type { OverviewResponse } from "../lib/types.js";
import { ErrorBanner, Loading } from "../components/common.js";
import { AdminPage } from "../components/AdminPage.js";
import "./AdminDashboard.css";

/** 指标卡：左侧彩色图标、右侧标签与大数字，底部可带一行辅助说明。 */
function MetricCard({
  icon,
  label,
  value,
  tone,
  note,
}: {
  icon: ReactNode;
  label: string;
  value: number;
  tone: "primary" | "blue" | "warning" | "danger";
  note?: string;
}) {
  return (
    <Card
      className="admin-dashboard-metric"
      size="small"
      styles={{
        root: { border: "1px solid var(--border-soft)", borderRadius: 10, background: "var(--bg-panel)" },
        body: { padding: 18 },
      }}
    >
      <div className="admin-dashboard-metric-top">
        <span className={`admin-dashboard-metric-icon admin-dashboard-metric-${tone}`}>{icon}</span>
        <Typography.Text type="secondary" className="admin-dashboard-metric-label">{label}</Typography.Text>
      </div>
      <div className="admin-dashboard-metric-value">{value.toLocaleString("en-US")}</div>
      {note ? <div className="admin-dashboard-metric-note">{note}</div> : null}
    </Card>
  );
}

const statusTones: Record<ConversationTurnStatus, string> = {
  queued: "var(--warning)",
  running: "var(--blue)",
  completed: "var(--success)",
  failed: "var(--danger)",
  timed_out: "var(--warning)",
  budget_exhausted: "var(--warning)",
  stale: "var(--purple)",
  cancelled: "var(--text-faint)",
};
const statusOrder: ConversationTurnStatus[] = [
  "running", "queued", "completed", "failed", "timed_out", "budget_exhausted", "stale", "cancelled",
];

/** 管理后台首页：Ant Design Pro 风格的只读指标概览。 */
export function AdminDashboard({ copy }: { copy: Copy }) {
  const [data, setData] = useState<OverviewResponse>();
  const [error, setError] = useState("");
  const [token, setToken] = useState(0);

  useEffect(() => {
    let active = true;
    setError("");
    fetchJson<OverviewResponse>("/api/ops/overview", copy)
      .then((value) => { if (active) setData(value); })
      .catch((cause: unknown) => { if (active) setError(errorMessage(cause)); });
    return () => { active = false; };
  }, [copy, token]);

  if (error && !data) return <ErrorBanner message={error} />;
  if (!data) return <Loading>{copy.loading}</Loading>;

  const { counts } = data;
  const turnTotal = statusOrder.reduce((sum, status) => sum + counts[status], 0);
  // 上限针对单个 worktree，因此环图显示最大那个的占用，而不是所有 worktree 的总和。
  const capacityPercent = data.workspaceSizeLimitBytes > 0
    ? Math.min(100, Math.round((data.largestWorkspaceBytes / data.workspaceSizeLimitBytes) * 100))
    : 0;
  const queuedNote = data.oldestQueueAgeSeconds === null
    ? undefined
    : copy.adminDashboardOldestQueued.replace("{seconds}", String(data.oldestQueueAgeSeconds));

  const contextRows = Object.entries(copy.contextMetricLabels).map(([key, label]) => ({
    key,
    label,
    value: data.contextMetrics.find((metric) => metric.key === key)?.value ?? 0,
  }));

  const tokenPercent = data.dailyTokenBudget > 0
    ? Math.min(100, Math.round((data.dailyUsage.tokens / data.dailyTokenBudget) * 100))
    : null;
  const costPercent = data.dailyCostBudget > 0
    ? Math.min(100, Math.round((data.dailyUsage.costUsd / data.dailyCostBudget) * 100))
    : null;
  const hasBudget = tokenPercent !== null || costPercent !== null;

  return (
    <AdminPage
      title={copy.adminDashboardTitle}
      description={copy.adminDashboardHint}
      actions={(
        <Button icon={<FiRefreshCw />} onClick={() => setToken((value) => value + 1)}>
          {copy.refresh}
        </Button>
      )}
    >
      {error ? <Alert type="error" showIcon message={error} closable onClose={() => setError("")} /> : null}
      {data.workspaceOverLimitCount > 0 ? (
        <Alert type="warning" showIcon message={copy.adminStorageWorkspaceOverLimit} />
      ) : null}

      <Row gutter={[16, 16]}>
        <Col xs={24} sm={12} lg={6}>
          <MetricCard icon={<FiMessageSquare />} label={copy.adminDashboardConversations} value={data.conversationCount} tone="primary" />
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <MetricCard icon={<FiActivity />} label={copy.adminDashboardTurnsRunning} value={counts.running} tone="blue" />
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <MetricCard icon={<FiClock />} label={copy.adminDashboardTurnsQueued} value={counts.queued} tone="warning" note={queuedNote} />
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <MetricCard icon={<FiAlertCircle />} label={copy.adminDashboardTurnsFailed} value={counts.failed} tone="danger" />
        </Col>
      </Row>

      <Row gutter={[16, 16]}>
        <Col xs={24} lg={16}>
          <Card
            className="admin-dashboard-card"
            size="small"
            title={copy.adminDashboardTurnStatus}
            extra={<FiBarChart2 className="admin-dashboard-card-icon" />}
            styles={{
              root: { border: "1px solid var(--border-soft)", borderRadius: 10, background: "var(--bg-panel)" },
              body: { padding: 16 },
            }}
          >
            {turnTotal === 0 ? (
              <div className="admin-dashboard-empty">{copy.adminDashboardNoTurns}</div>
            ) : (
              <div className="admin-dashboard-statuses">
                {statusOrder.map((status) => {
                  const count = counts[status];
                  const percent = Math.round((count / turnTotal) * 100);
                  return (
                    <div className="admin-dashboard-status" key={status}>
                      <span className="admin-dashboard-status-label">{copy.statuses[status]}</span>
                      <span className="admin-dashboard-status-track">
                        <span
                          className="admin-dashboard-status-fill"
                          style={{ width: `${percent}%`, background: statusTones[status] }}
                        />
                      </span>
                      <span className="admin-dashboard-status-value">{count}</span>
                      <span className="admin-dashboard-status-percent">{percent}%</span>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </Col>
        <Col xs={24} lg={8}>
          <Card
            className="admin-dashboard-card"
            size="small"
            title={copy.adminDashboardCapacity}
            extra={<FiDatabase className="admin-dashboard-card-icon" />}
            styles={{
              root: { border: "1px solid var(--border-soft)", borderRadius: 10, background: "var(--bg-panel)" },
              body: { padding: 16 },
            }}
          >
            <div className="admin-dashboard-capacity">
              <Progress
                type="dashboard"
                size={120}
                percent={capacityPercent}
                strokeColor="var(--primary)"
                trailColor="var(--bg-inset)"
                format={() => `${capacityPercent}%`}
              />
              <div className="admin-dashboard-capacity-info">
                <div className="admin-dashboard-capacity-label">{copy.adminDashboardLargestWorkspace}</div>
                <div className="admin-dashboard-capacity-value">{formatStorageBytes(data.largestWorkspaceBytes)}</div>
                <div className="admin-dashboard-capacity-limit">
                  {copy.adminDashboardWorkspaceNote.replace("{limit}", formatStorageBytes(data.workspaceSizeLimitBytes))}
                </div>
                {data.workspaceOverLimitCount > 0 ? (
                  <div className="admin-dashboard-capacity-over">
                    {copy.adminDashboardOverLimit.replace("{count}", String(data.workspaceOverLimitCount))}
                  </div>
                ) : null}
              </div>
            </div>
            <div className="admin-dashboard-storage-summary">
              <div><span>{copy.adminStorageMirrorCount}</span><b>{data.mirrorCount}</b></div>
              <div><span>{copy.adminStorageMirrorSize}</span><b>{formatStorageBytes(data.mirrorTotalBytes)}</b></div>
              <div><span>{copy.adminStorageWorkspaceCount}</span><b>{data.workspaceCount}</b></div>
              <div><span>{copy.adminDashboardWorkspaceTotal}</span><b>{formatStorageBytes(data.workspaceTotalBytes)}</b></div>
            </div>
          </Card>
        </Col>
      </Row>

      <Row gutter={[16, 16]}>
        <Col xs={24} lg={12}>
          <Card
            className="admin-dashboard-card"
            size="small"
            title={copy.adminDashboardDailyUsage}
            extra={<FiDollarSign className="admin-dashboard-card-icon" />}
            styles={{
              root: { border: "1px solid var(--border-soft)", borderRadius: 10, background: "var(--bg-panel)" },
              body: { padding: 16 },
            }}
          >
            <div className="admin-dashboard-usage">
              <Statistic
                title={copy.adminDashboardTokensToday}
                value={formatTokenCount(data.dailyUsage.tokens)}
                suffix={tokenPercent !== null ? `/ ${formatTokenCount(data.dailyTokenBudget)} (${tokenPercent}%)` : undefined}
              />
              <Statistic
                title={copy.adminDashboardCostToday}
                value={data.dailyUsage.costUsd.toFixed(2)}
                prefix="$"
                suffix={costPercent !== null ? `/ ${data.dailyCostBudget.toFixed(2)} (${costPercent}%)` : undefined}
              />
            </div>
            {hasBudget ? (
              <div className="admin-dashboard-usage-bars">
                {tokenPercent !== null ? (
                  <Progress
                    percent={tokenPercent}
                    size="small"
                    strokeColor="var(--primary)"
                    trailColor="var(--bg-inset)"
                    format={() => copy.adminDashboardBudgetUsed.replace("{percent}", String(tokenPercent))}
                  />
                ) : null}
                {costPercent !== null ? (
                  <Progress
                    percent={costPercent}
                    size="small"
                    strokeColor="var(--warning)"
                    trailColor="var(--bg-inset)"
                    format={() => copy.adminDashboardBudgetUsed.replace("{percent}", String(costPercent))}
                  />
                ) : null}
              </div>
            ) : (
              <div className="admin-dashboard-usage-note">{copy.adminDashboardNoBudget}</div>
            )}
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card
            className="admin-dashboard-card"
            size="small"
            title={copy.adminDashboardContextMetrics}
            extra={<FiBarChart2 className="admin-dashboard-card-icon" />}
            styles={{
              root: { border: "1px solid var(--border-soft)", borderRadius: 10, background: "var(--bg-panel)" },
              body: { padding: 16 },
            }}
          >
            {contextRows.every((row) => row.value === 0) ? (
              <div className="admin-dashboard-empty">{copy.adminDashboardNoContextMetrics}</div>
            ) : (
              <div className="admin-dashboard-context-grid">
                {contextRows.map((row) => (
                  <div className="admin-dashboard-context-item" key={row.key}>
                    <span className="admin-dashboard-context-label">{row.label}</span>
                    <span className="admin-dashboard-context-value">{row.value.toLocaleString("en-US")}</span>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </Col>
      </Row>
    </AdminPage>
  );
}
