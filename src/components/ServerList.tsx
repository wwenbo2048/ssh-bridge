import React, { useRef, useMemo, useState } from 'react';
import { Button, Tag, Popconfirm, Space, Typography, Badge, Empty, theme, message, Dropdown, Collapse, Input } from 'antd';
import {
  PlusOutlined,
  DeleteOutlined,
  LinkOutlined,
  EditOutlined,
  ImportOutlined,
  ExportOutlined,
  MoreOutlined,
  SearchOutlined,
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

const UNGROUPED = '未分组';

const ServerList: React.FC<ServerListProps> = ({ onAddServer, onEditServer }) => {
  const { servers, connectionStatus, connectServer, deleteServer, activeServerId, openTabs, openServer, saveServer, loadServers } =
    useServerStore();
  const { token } = theme.useToken();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [searchKeyword, setSearchKeyword] = useState('');

  // Compute unique group names for autocomplete + display
  const existingGroups = useMemo(() => {
    const set = new Set<string>();
    servers.forEach((s) => { if (s.group) set.add(s.group); });
    return Array.from(set);
  }, [servers]);

  const handleConnect = async (id: string) => {
    try {
      await connectServer(id);
    } catch (err: any) {
      console.error('Connection failed:', err);
      const msg = err?.message || '未知错误';
      message.error(`连接失败: ${msg}`);
    }
  };

  // ===== Export / Import =====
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
      group: s.group,
      notes: localStorage.getItem(`server_notes_${s.id}`) || '',
      alertRules: (() => {
        try {
          const raw = localStorage.getItem(`server_alerts_${s.id}`);
          return raw ? JSON.parse(raw) : null;
        } catch { return null; }
      })(),
    }));
    const json = JSON.stringify({
      version: 3,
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
    message.success(`已导出 ${servers.length} 个服务器配置（不含密码）`);
  };

  const handleImportClick = () => {
    fileInputRef.current?.click();
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    try {
      const text = await file.text();
      const data = JSON.parse(text);
      const importServers: any[] = Array.isArray(data) ? data : data.servers;
      if (!Array.isArray(importServers) || importServers.length === 0) {
        message.error('文件中没有有效的服务器配置');
        return;
      }

      let success = 0;
      let skipped = 0;
      let notesImported = 0;
      for (const s of importServers) {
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
          privateKeyPath: s.privateKeyPath,
          defaultRemotePath: s.defaultRemotePath,
          defaultLocalPath: s.defaultLocalPath,
          group: s.group,
        };
        await saveServer(newServer);
        if (s.notes) {
          localStorage.setItem(`server_notes_${newId}`, s.notes);
          notesImported++;
        }
        if (Array.isArray(s.alertRules) && s.alertRules.length > 0) {
          localStorage.setItem(`server_alerts_${newId}`, JSON.stringify(s.alertRules));
        }
        success++;
      }

      await loadServers();
      const notesMsg = notesImported > 0 ? `，含 ${notesImported} 个笔记` : '';
      message.success(`成功导入 ${success} 个服务器配置${notesMsg}${skipped > 0 ? `，跳过 ${skipped} 个无效配置` : ''}（需重新填写密码）`);
    } catch (err: any) {
      message.error('导入失败: ' + (err.message || '文件格式错误'));
    }
  };

  // ===== Server card renderer =====
  const renderServerCard = (server: ServerConfig) => {
    const status = connectionStatus[server.id] || 'disconnected';
    const isActive = activeServerId === server.id;
    const tabCount = openTabs.filter((t) => t.serverId === server.id).length;
    const isOpen = tabCount > 0;
    return (
      <div
        key={server.id}
        style={{
          padding: '10px 12px',
          marginBottom: 6,
          borderRadius: 8,
          border: isActive ? `2px solid ${token.colorPrimary}` : isOpen ? `2px solid ${token.colorPrimaryBorder}` : `1px solid ${token.colorBorderSecondary}`,
          background: isActive ? token.colorPrimaryBg : isOpen ? token.colorPrimaryBgHover : token.colorBgContainer,
          cursor: 'pointer',
          transition: 'all 0.2s',
        }}
        onClick={() => {
          if (status === 'connected') {
            openServer(server.id);
          } else if (status === 'disconnected') {
            handleConnect(server.id);
          }
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 2 }}>
          <Text strong style={{ fontSize: 13 }}>{server.name}</Text>
          <Badge status={statusColor as any} />
        </div>
        <Text type="secondary" style={{ fontSize: 11 }}>
          {server.username}@{server.host}:{server.port}
        </Text>
        <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          <Tag color={statusColor[status]} style={{ margin: 0 }}>{statusText[status]}</Tag>
          {isOpen && <Tag color="blue" style={{ margin: 0 }}>{tabCount} 标签</Tag>}
        </div>
        <Space size={4} style={{ marginTop: 6 }}>
          {status === 'disconnected' ? (
            <Button
              type="primary"
              size="small"
              icon={<LinkOutlined />}
              onClick={(e) => { e.stopPropagation(); handleConnect(server.id); }}
            >
              连接
            </Button>
          ) : null}
          <Button
            size="small"
            icon={<EditOutlined />}
            onClick={(e) => { e.stopPropagation(); onEditServer(server); }}
          />
          <Popconfirm
            title="确定删除此服务器？"
            onConfirm={(e) => { e?.stopPropagation(); deleteServer(server.id); }}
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
  };

  // ===== Group + search filtering =====
  const filteredServers = useMemo(() => {
    if (!searchKeyword.trim()) return servers;
    const kw = searchKeyword.toLowerCase();
    return servers.filter((s) =>
      s.name.toLowerCase().includes(kw) ||
      s.host.toLowerCase().includes(kw) ||
      s.username.toLowerCase().includes(kw)
    );
  }, [servers, searchKeyword]);

  const groupedServers = useMemo(() => {
    const groups: Record<string, ServerConfig[]> = {};
    for (const s of filteredServers) {
      const g = s.group?.trim() || UNGROUPED;
      if (!groups[g]) groups[g] = [];
      groups[g].push(s);
    }
    return groups;
  }, [filteredServers]);

  const groupNames = Object.keys(groupedServers).sort((a, b) => {
    // "未分组" always last
    if (a === UNGROUPED) return 1;
    if (b === UNGROUPED) return -1;
    return a.localeCompare(b);
  });

  // Don't show collapse if only one group (all ungrouped)
  const showGroups = groupNames.length > 1 || (groupNames.length === 1 && groupNames[0] !== UNGROUPED);

  const collapseItems = groupNames.map((groupName) => ({
    key: groupName,
    label: (
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <Text strong style={{ fontSize: 13 }}>{groupName}</Text>
        <Tag>{groupedServers[groupName].length}</Tag>
      </div>
    ),
    children: (
      <div>{groupedServers[groupName].map(renderServerCard)}</div>
    ),
  }));

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <div style={{ padding: '12px 16px 6px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text strong style={{ fontSize: 16 }}>服务器列表</Text>
        <Space size={6}>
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
          <Button type="primary" icon={<PlusOutlined />} size="small" onClick={onAddServer}>添加</Button>
        </Space>
      </div>

      {/* Search box */}
      {servers.length > 3 && (
        <div style={{ padding: '0 16px 6px' }}>
          <Input
            size="small"
            allowClear
            placeholder="搜索服务器..."
            prefix={<SearchOutlined style={{ color: '#8c8c8c' }} />}
            value={searchKeyword}
            onChange={(e) => setSearchKeyword(e.target.value)}
          />
        </div>
      )}

      <input ref={fileInputRef} type="file" accept=".json" style={{ display: 'none' }} onChange={handleImportFile} />

      <div style={{ flex: 1, overflow: 'auto', padding: '0 8px' }}>
        {servers.length === 0 ? (
          <Empty description="暂无服务器" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : filteredServers.length === 0 ? (
          <Empty description="未找到匹配的服务器" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : showGroups ? (
          <Collapse
            defaultActiveKey={groupNames}
            ghost
            size="small"
            items={collapseItems}
          />
        ) : (
          <div>{filteredServers.map(renderServerCard)}</div>
        )}
      </div>
    </div>
  );
};

export default ServerList;
