import { useCallback, useEffect, useState } from "react";
import { Button, Checkbox, Input, Modal, Select, Table, Tag, Typography } from "antd";
import type { TableColumnsType } from "antd";
import { FiPlus, FiRefreshCw } from "react-icons/fi";
import { fetchJson, sendJson } from "../lib/api.js";
import { errorMessage } from "../../../errors.js";
import type { Copy } from "../lib/i18n.js";
import { AdminPage } from "../components/AdminPage.js";
import { ErrorBanner, Panel } from "../components/common.js";
import "./SubagentDefinitionsPage.css";

interface Props {
  copy: Copy;
}

interface Definition {
  name: string;
  description: string;
  systemPrompt: string;
  allowedTools: string[];
  writable?: boolean;
  source: "builtin" | "custom";
  updatedAt?: string;
}

interface Draft {
  name: string;
  description: string;
  systemPrompt: string;
  allowedTools: string[];
  writable: boolean;
}

const emptyDraft: Draft = { name: "", description: "", systemPrompt: "", allowedTools: [], writable: false };

/** 管理后台的自定义子代理定义：只能从内置工具并集里挑选，写权限还要落在 writer 集合内。 */
export function SubagentDefinitionsPage({ copy }: Props) {
  const [items, setItems] = useState<Definition[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [token, setToken] = useState(0);
  const [editing, setEditing] = useState<Draft | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<Definition | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    fetchJson<{ items: Definition[] }>("/api/ops/admin/subagents", copy)
      .then((result) => setItems(result.items ?? []))
      .catch((cause: unknown) => setError(errorMessage(cause)))
      .finally(() => setLoading(false));
  }, [copy]);

  useEffect(() => { load(); }, [load, token]);

  function startNew(): void {
    setIsNew(true);
    setEditing({ ...emptyDraft, allowedTools: [] });
  }

  function startEdit(item: Definition): void {
    setIsNew(false);
    setEditing({
      name: item.name, description: item.description, systemPrompt: item.systemPrompt,
      allowedTools: [...item.allowedTools], writable: item.writable === true,
    });
  }

  async function save(): Promise<void> {
    if (!editing || busy) return;
    setBusy(true);
    setError("");
    try {
      await sendJson(
        `/api/ops/admin/subagents/${encodeURIComponent(editing.name)}`,
        {
          description: editing.description,
          systemPrompt: editing.systemPrompt,
          allowedTools: editing.allowedTools,
          writable: editing.writable,
        },
        copy,
        "PUT",
      );
      setEditing(null);
      setToken((value) => value + 1);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function remove(): Promise<void> {
    if (!pendingDelete || busy) return;
    setBusy(true);
    setError("");
    try {
      await sendJson(`/api/ops/admin/subagents/${encodeURIComponent(pendingDelete.name)}`, {}, copy, "DELETE");
      setPendingDelete(null);
      setToken((value) => value + 1);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  const columns: TableColumnsType<Definition> = [
    { title: copy.adminSubagentsColumnName, dataIndex: "name", width: 140 },
    { title: copy.adminSubagentsColumnDesc, dataIndex: "description", ellipsis: true },
    {
      title: copy.adminSubagentsColumnTools,
      dataIndex: "allowedTools",
      width: 240,
      render: (value: string[]) => (Array.isArray(value) ? value.join(", ") : ""),
    },
    {
      title: copy.adminSubagentsColumnSource,
      dataIndex: "source",
      width: 100,
      render: (value: string) => (
        <Tag>{value === "builtin" ? copy.adminSubagentsSourceBuiltin : copy.adminSubagentsSourceCustom}</Tag>
      ),
    },
    {
      title: copy.adminSubagentsColumnActions,
      key: "actions",
      width: 140,
      render: (_value, item) => item.source === "custom" ? (
        <span className="admin-subagents-actions">
          <Button size="small" type="link" onClick={() => startEdit(item)}>{copy.adminSubagentsEditAction}</Button>
          <Button size="small" type="link" danger onClick={() => setPendingDelete(item)}>{copy.adminSubagentsDeleteAction}</Button>
        </span>
      ) : null,
    },
  ];

  /** 已配置工具的可选项从内置定义取并集，避免管理员手填不存在的工具名。 */
  const toolOptions = Array.from(new Set(items.flatMap((item) => item.allowedTools))).sort();

  return (
    <AdminPage
      title={copy.adminSubagentsTitle}
      description={copy.adminSubagentsHint}
      actions={
        <Button icon={<FiRefreshCw />} onClick={() => setToken((value) => value + 1)}>
          {copy.refresh}
        </Button>
      }
    >
      {error ? <ErrorBanner message={error} /> : null}
      <Panel title={copy.adminSubagentsTitle}>
        <div className="admin-subagents-toolbar">
          <Button type="primary" icon={<FiPlus />} onClick={startNew}>{copy.adminSubagentsNew}</Button>
        </div>
        <Table<Definition>
          rowKey="name"
          size="small"
          columns={columns}
          dataSource={items}
          loading={loading}
          pagination={false}
          tableLayout="fixed"
          locale={{ emptyText: copy.adminSubagentsEmpty }}
        />
      </Panel>
      <Modal
        open={editing !== null}
        title={isNew ? copy.adminSubagentsNew : copy.adminSubagentsEdit}
        okText={copy.adminFeedbackSave}
        cancelText={copy.adminCancel}
        confirmLoading={busy}
        onCancel={() => setEditing(null)}
        onOk={() => void save()}
      >
        {editing ? (
          <div className="admin-subagents-form">
            {isNew ? (
              <label>
                <Typography.Text>{copy.adminSubagentsNameLabel}</Typography.Text>
                <Input
                  value={editing.name}
                  maxLength={64}
                  onChange={(event) => setEditing({ ...editing, name: event.currentTarget.value })}
                />
              </label>
            ) : null}
            <label>
              <Typography.Text>{copy.adminSubagentsDescLabel}</Typography.Text>
              <Input
                value={editing.description}
                maxLength={500}
                onChange={(event) => setEditing({ ...editing, description: event.currentTarget.value })}
              />
            </label>
            <label>
              <Typography.Text>{copy.adminSubagentsPromptLabel}</Typography.Text>
              <Input.TextArea
                value={editing.systemPrompt}
                rows={6}
                maxLength={12_000}
                onChange={(event) => setEditing({ ...editing, systemPrompt: event.currentTarget.value })}
              />
            </label>
            <label>
              <Typography.Text>{copy.adminSubagentsToolsLabel}</Typography.Text>
              <Select
                mode="multiple"
                value={editing.allowedTools}
                options={toolOptions.map((tool) => ({ value: tool, label: tool }))}
                onChange={(value) => setEditing({ ...editing, allowedTools: value })}
              />
            </label>
            <Checkbox
              checked={editing.writable}
              onChange={(event) => setEditing({ ...editing, writable: event.target.checked })}
            >
              {copy.adminSubagentsWritableLabel}
            </Checkbox>
          </div>
        ) : null}
      </Modal>
      <Modal
        open={pendingDelete !== null}
        title={copy.adminSubagentsDelete}
        okText={copy.adminSubagentsDeleteAction}
        okButtonProps={{ danger: true }}
        cancelText={copy.adminCancel}
        confirmLoading={busy}
        onCancel={() => setPendingDelete(null)}
        onOk={() => void remove()}
      >
        <Typography.Text>{pendingDelete?.name}</Typography.Text>
      </Modal>
    </AdminPage>
  );
}
