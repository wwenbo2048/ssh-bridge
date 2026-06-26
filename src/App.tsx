import React, { useState, useEffect } from 'react';
import { Layout, Tabs, Typography, Empty, ConfigProvider, theme, message } from 'antd';
import {
  CodeOutlined,
  FolderOutlined,
  DashboardOutlined,
  CloudServerOutlined,
} from '@ant-design/icons';
import ServerList from './components/ServerList';
import ServerForm from './components/ServerForm';
import Terminal from './components/Terminal';
import FileExplorer from './components/FileExplorer';
import Performance from './components/Performance';
import { useServerStore } from './stores/serverStore';
import { ServerConfig } from './types';
import zhCN from 'antd/locale/zh_CN';

const { Sider, Content } = Layout;
const { Title, Text } = Typography;

// 固定暗黑模式配色
const darkColors = {
  siderBg: '#141414',
  siderBorder: '#303030',
  contentBg: '#1f1f1f',
  tabBarBg: '#141414',
  tabBarBorder: '#303030',
  headerBorder: '#303030',
};

const App: React.FC = () => {
  const { loadServers, saveServer, activeServerId, activeTabId, activeTab, setActiveTab, servers, openTabs, closeServerTab, switchToTab, setConnectionStatus } = useServerStore();

  const [formVisible, setFormVisible] = useState(false);
  const [editingServer, setEditingServer] = useState<ServerConfig | null>(null);
  const [appVersion, setAppVersion] = useState('');

  useEffect(() => {
    loadServers();
    window.sshBridge.getAppVersion().then(setAppVersion).catch(() => setAppVersion('1.0.0'));
  }, [loadServers]);

  // 固定暗黑模式
  useEffect(() => {
    document.body.classList.add('dark-theme');
  }, []);

  // SSH disconnect / reconnect notifications — also sync connectionStatus in store
  useEffect(() => {
    const unsubDisconnect = window.sshBridge.onSshDisconnected(({ serverId, reason }) => {
      const srv = servers.find((s) => s.id === serverId);
      const name = srv?.name || serverId;
      message.error(`${name} 连接已断开: ${reason}`);
      setConnectionStatus(serverId, 'disconnected');
    });
    const unsubReconnect = window.sshBridge.onSshReconnectStatus(({ serverId, status }) => {
      const srv = servers.find((s) => s.id === serverId);
      const name = srv?.name || serverId;
      if (status === 'reconnecting') {
        message.warning(`${name} 连接断开，正在重连...`);
        setConnectionStatus(serverId, 'connecting');
      } else if (status === 'reconnected') {
        message.success(`${name} 重连成功`);
        setConnectionStatus(serverId, 'connected');
      } else if (status === 'failed') {
        message.error(`${name} 重连失败，请重新连接`);
        setConnectionStatus(serverId, 'disconnected');
      }
    });
    return () => {
      unsubDisconnect();
      unsubReconnect();
    };
  }, [servers, setConnectionStatus]);

  const handleAddServer = () => {
    setEditingServer(null);
    setFormVisible(true);
  };

  const handleEditServer = (server: ServerConfig) => {
    setEditingServer(server);
    setFormVisible(true);
  };

  const handleSaveServer = async (server: ServerConfig) => {
    await saveServer(server);
    message.success(editingServer ? '服务器已更新' : '服务器已添加');
  };

  // 服务器标签栏 items（每个 tabId 一个标签）
  // 为同名服务器标签加编号后缀
  const nameCount: Record<string, number> = {};
  const tabLabels = openTabs.map((tab) => {
    nameCount[tab.name] = (nameCount[tab.name] || 0) + 1;
    return { tabId: tab.tabId, name: tab.name, index: nameCount[tab.name] };
  });
  const totalByName: Record<string, number> = {};
  openTabs.forEach((tab) => { totalByName[tab.name] = (totalByName[tab.name] || 0) + 1; });
  const labeledItems = tabLabels.map(({ tabId, name, index }) => ({
    key: tabId,
    label: totalByName[name] > 1 ? `${name} (${index})` : name,
    closable: true,
    children: null,
  }));

  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        algorithm: theme.darkAlgorithm,
      }}
    >
      <Layout style={{ height: '100vh', overflow: 'hidden' }}>
        {/* Left sidebar - Server list */}
        <Sider
          width={300}
          style={{
            background: darkColors.siderBg,
            borderRight: `1px solid ${darkColors.siderBorder}`,
            overflow: 'auto',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <div style={{ padding: '16px 16px 8px', textAlign: 'center', borderBottom: `1px solid ${darkColors.headerBorder}` }}>
            <Title level={4} style={{ margin: 0, textAlign: 'center' }}>
              <CloudServerOutlined style={{ marginRight: 8 }} />
              SSH Bridge
            </Title>
            {appVersion && (
              <Text type="secondary" style={{ fontSize: 11 }}>v{appVersion}</Text>
            )}
          </div>
          <ServerList onAddServer={handleAddServer} onEditServer={handleEditServer} />
        </Sider>

        {/* Main content area */}
        <Content style={{ background: darkColors.contentBg, display: 'flex', flexDirection: 'column' }}>
          {openTabs.length > 0 ? (
            <>
              {/* 服务器标签栏 */}
              <Tabs
                type="editable-card"
                activeKey={activeTabId ?? undefined}
                onChange={(key) => switchToTab(key)}
                onEdit={(targetKey, action) => {
                  if (action === 'remove') {
                    closeServerTab(targetKey as string);
                  }
                }}
                hideAdd
                items={labeledItems}
                tabBarStyle={{ margin: 0, padding: '0 8px', background: darkColors.tabBarBg, borderBottom: `1px solid ${darkColors.tabBarBorder}` }}
                style={{ flexShrink: 0 }}
              />

              {/* 所有标签的内容同时挂载，通过 display 切换 */}
              {openTabs.map((tab) => (
                <div key={tab.tabId} style={{ display: activeTabId === tab.tabId ? 'flex' : 'none', flex: 1, flexDirection: 'column', overflow: 'hidden' }}>
                  <Tabs
                    activeKey={activeTab}
                    onChange={setActiveTab}
                    style={{ flex: 1, overflow: 'hidden' }}
                    tabBarStyle={{ margin: 0, padding: '0 16px', background: darkColors.tabBarBg }}
                    items={[
                      {
                        key: 'terminal',
                        label: (
                          <span>
                            <CodeOutlined /> 终端
                          </span>
                        ),
                        children: (
                          <div style={{ height: 'calc(100vh - 46px - 46px)', background: '#1e1e1e' }}>
                            <Terminal tabId={tab.tabId} serverId={tab.serverId} />
                          </div>
                        ),
                      },
                      {
                        key: 'files',
                        label: (
                          <span>
                            <FolderOutlined /> 文件传输
                          </span>
                        ),
                        children: (
                          <div style={{ height: 'calc(100vh - 46px - 46px)' }}>
                            <FileExplorer serverId={tab.serverId} />
                          </div>
                        ),
                      },
                      {
                        key: 'performance',
                        label: (
                          <span>
                            <DashboardOutlined /> 性能监控
                          </span>
                        ),
                        children: (
                          <div style={{ height: 'calc(100vh - 46px - 46px)' }}>
                            <Performance serverId={tab.serverId} />
                          </div>
                        ),
                      },
                    ]}
                  />
                </div>
              ))}
            </>
          ) : (
            <div
              style={{
                height: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Empty description="请从左侧选择或添加服务器并连接">
                <Typography.Text type="secondary">
                  点击"添加"按钮添加新的服务器连接
                </Typography.Text>
              </Empty>
            </div>
          )}
        </Content>

        {/* Server form modal */}
        <ServerForm
          open={formVisible}
          server={editingServer}
          existingGroups={Array.from(new Set(servers.map((s) => s.group).filter(Boolean) as string[]))}
          onClose={() => {
            setFormVisible(false);
            setEditingServer(null);
          }}
          onSave={handleSaveServer}
        />
      </Layout>
    </ConfigProvider>
  );
};

export default App;
