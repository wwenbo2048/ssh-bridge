import React, { useRef } from 'react';
import { List, Button, Tag, Popconfirm, Space, Typography, Badge, Empty, theme, message, Modal, Dropdown } from 'antd';
import {
  PlusOutlined,
  DeleteOutlined,
  LinkOutlined,
  EditOutlined,
  ImportOutlined,
  ExportOutlined,
  MoreOutlined,
} from '@ant-design/icons';
import { useServerStore } from '../stores/serverStore';
import { ServerConfig, ConnectionStatus } from '../types';

const { Text } = Typography;

interface ServerListProps {
  onAddServer: () => void;
  onEditServer: (server: ServerConfig) => void;
}

const statusColor: Record<ConnectionStatus, string> = {
  disconnected: 'default',
  connecting: 'processing',
  connected: 'success',
};

const statusText: Record<ConnectionStatus, string> = {
  disconnected: '未连接',
  connecting: '连接中...',
  connected: '已连接',
};

const ServerList: React.FC<ServerListProps> = ({ onAddServer, onEditServer }) => {
  const { servers, connectionStatus, connectServer, deleteServer, activeServerId, openTabs, openServer, saveServer, loadServers } =
    useServerStore();
  const { token } = theme.useToken();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleConnect = async (id: string) => {
    try {
      await connectServer(id);
    } catch (err: any) {
      console.error('Connection failed:', err);
      const msg = err?.message || '未知错误';
      message.error(`连接失败: ${msg}`);
    }
  };

  // Export servers to JSON file (passwords excluded, notes included)
  const handleExport = () => {
    if (servers.length === 0) {
      message.warning('暂无可导出的服务器配置');
      return;
    }
    const exportData = servers.map((s) => ({
      name: s.name,
      host: s.host,
      port: s.port,
      username: s.username,
      authType: s.authType,
      privateKeyPath: s.privateKeyPath,
      defaultRemotePath: s.defaultRemotePath,
      defaultLocalPath: s.defaultLocalPath,
      // password and passphrase are deliberately excluded for security
      notes: localStorage.getItem(`server_notes_${s.id}`) || '',
      // Performance alert rules (per-server)
      alertRules: (() => {
        try {
          const raw = localStorage.getItem(`server_alerts_${s.id}`);
          return raw ? JSON.parse(raw) : null;
        } catch { return null; }
      })(),
    }));
    const json = JSON.stringify({
      version: 2,
      exportedAt: new Date().toISOString(),
      servers: exportData,
    }, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const dateStr = new Date().toISOString().slice(0, 10);
    a.download = `ssh-bridge-servers-${dateStr}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    const notesCount = exportData.filter((s) => s.notes).length;
    const alertsCount = exportData.filter((s) => s.alertRules).length;
    message.success(
      `已导出 ${servers.length} 个服务器配置` +
      `${notesCount > 0 ? `（含 ${notesCount} 个笔记）` : ''}` +
      `${alertsCount > 0 ? `（含 ${alertsCount} 个告警配置）` : ''}` +
      `（不含密码）`
    );
  };

  // Trigger file input for import
  const handleImportClick = () => {
    fileInputRef.current?.click();
  };

  // Import servers from JSON file
  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    // Reset input so the same file can be selected again
    e.target.value = '';

    try {
      const text = await file.text();
      const data = JSON.parse(text);

      // Support both { servers: [...] } and plain array formats
      const importServers: any[] = Array.isArray(data) ? data : data.servers;
      if (!Array.isArray(importServers) || importServers.length === 0) {
        message.error('文件中没有有效的服务器配置');
        return;
      }

      let success = 0;
      let skipped = 0;
      let notesImported = 0;
      let alertsImported = 0;
      for (const s of importServers) {
        // Validate required fields
        if (!s.name || !s.host || !s.username) {
          skipped++;
          continue;
        }
        const newId = `server_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        const newServer: ServerConfig = {
          id: newId,
          name: s.name,
          host: s.host,
          port: s.port || 22,
          username: s.username,
          authType: s.authType || 'password',
          // Password is not imported; user must re-enter
          privateKeyPath: s.privateKeyPath,
          defaultRemotePath: s.defaultRemotePath,
          defaultLocalPath: s.defaultLocalPath,
        };
        await saveServer(newServer);
        // Restore notes if present
        if (s.notes) {
          localStorage.setItem(`server_notes_${newId}`, s.notes);
          notesImported++;
        }
        // Restore alert rules if present
        if (Array.isArray(s.alertRules) && s.alertRules.length > 0) {
          localStorage.setItem(`server_alerts_${newId}`, JSON.stringify(s.alertRules));
          alertsImported++;
        }
        success++;
      }

      await loadServers();
      const notesMsg = notesImported > 0 ? `，含 ${notesImported} 个笔记` : '';
      const alertsMsg = alertsImported > 0 ? `，含 ${alertsImported} 个告警配置` : '';
      message.success(`成功导入 ${success} 个服务器配置${notesMsg}${alertsMsg}${skipped > 0 ? `，跳过 ${skipped} 个无效配置` : ''}（需重新填写密码）`);
    } catch (err: any) {
      message.error('导入失败: ' + (err.message || '文件格式错误'));
    }
  };

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <div style={{ padding: '16px 16px 8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text strong style={{ fontSize: 16 }}>
          服务器列表
        </Text>
        <Space size={8}>
          <Dropdown
            menu={{
              items: [
                { key: 'import', label: '导入配置', icon: <ImportOutlined /> },
                { key: 'export', label: '导出配置', icon: <ExportOutlined /> },
              ],
              onClick: ({ key }) => {
                if (key === 'import') handleImportClick();
                else if (key === 'export') handleExport();
              },
            }}
            trigger={['click']}
          >
            <Button icon={<MoreOutlined />} size="small" />
          </Dropdown>
          <Button type="primary" icon={<PlusOutlined />} size="small" onClick={onAddServer}>
            添加
          </Button>
        </Space>
      </div>

      {/* Hidden file input for import */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".json"
        style={{ display: 'none' }}
        onChange={handleImportFile}
      />

      <div style={{ flex: 1, overflow: 'auto', padding: '0 8px' }}>
        {servers.length === 0 ? (
          <Empty description="暂无服务器" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : (
          <List
            dataSource={servers}
            renderItem={(server) => {
              const status = connectionStatus[server.id] || 'disconnected';
              const isActive = activeServerId === server.id;
              const tabCount = openTabs.filter((t) => t.serverId === server.id).length;
              const isOpen = tabCount > 0;
              return (
                <div
                  style={{
                    padding: '12px',
                    marginBottom: 8,
                    borderRadius: 8,
                    border: isActive ? `2px solid ${token.colorPrimary}` : isOpen ? `2px solid ${token.colorPrimaryBorder}` : `1px solid ${token.colorBorderSecondary}`,
                    background: isActive ? token.colorPrimaryBg : isOpen ? token.colorPrimaryBgHover : token.colorBgContainer,
                    cursor: 'pointer',
                    transition: 'all 0.2s',
                  }}
                  onClick={() => status === 'connected' && openServer(server.id)}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                    <Text strong>{server.name}</Text>
                    <Badge status={statusColor as any} />
                  </div>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {server.username}@{server.host}:{server.port}
                  </Text>
                  <div style={{ marginTop: 4 }}>
                    <Tag color={statusColor[status]}>{statusText[status]}</Tag>
                    {isOpen && <Tag color="blue">{tabCount} 个标签</Tag>}
                  </div>
                  <Space style={{ marginTop: 8 }}>
                    {status === 'disconnected' ? (
                      <Button
                        type="primary"
                        size="small"
                        icon={<LinkOutlined />}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleConnect(server.id);
                        }}
                      >
                        连接
                      </Button>
                    ) : null}
                    <Button
                      size="small"
                      icon={<EditOutlined />}
                      onClick={(e) => {
                        e.stopPropagation();
                        onEditServer(server);
                      }}
                    />
                    <Popconfirm
                      title="确定删除此服务器？"
                      onConfirm={(e) => {
                        e?.stopPropagation();
                        deleteServer(server.id);
                      }}
                      onCancel={(e) => e?.stopPropagation()}
                    >
                      <Button
                        size="small"
                        danger
                        icon={<DeleteOutlined />}
                        onClick={(e) => e.stopPropagation()}
                      />
                    </Popconfirm>
                  </Space>
                </div>
              );
            }}
          />
        )}
      </div>
    </div>
  );
};

export default ServerList;
