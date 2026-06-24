import { create } from 'zustand';
import { ServerConfig, ConnectionStatus } from '../types';

export interface TabInfo {
  tabId: string;
  serverId: string;
  name: string;
}

let tabIdCounter = 0;

interface ServerStore {
  servers: ServerConfig[];
  connectionStatus: Record<string, ConnectionStatus>;
  activeServerId: string | null;
  openTabs: TabInfo[];
  activeTabId: string | null;
  activeTab: string;

  loadServers: () => Promise<void>;
  saveServer: (server: ServerConfig) => Promise<void>;
  deleteServer: (id: string) => Promise<void>;

  openServer: (serverId: string) => void;
  switchToTab: (tabId: string) => void;
  closeServerTab: (tabId: string) => void;
  setActiveTab: (tab: string) => void;
  setConnectionStatus: (id: string, status: ConnectionStatus) => void;

  connectServer: (id: string) => Promise<void>;
  disconnectServer: (id: string) => Promise<void>;
}

export const useServerStore = create<ServerStore>((set, get) => ({
  servers: [],
  connectionStatus: {},
  activeServerId: null,
  openTabs: [],
  activeTabId: null,
  activeTab: 'terminal',

  loadServers: async () => {
    const servers = await window.sshBridge.getServers();
    set({ servers });
  },

  saveServer: async (server: ServerConfig) => {
    await window.sshBridge.saveServer(server);
    await get().loadServers();
  },

  deleteServer: async (id: string) => {
    await window.sshBridge.deleteServer(id);
    // Clean up associated localStorage data (notes + alert rules)
    localStorage.removeItem(`server_notes_${id}`);
    localStorage.removeItem(`server_alerts_${id}`);
    // 关闭该服务器所有标签
    const tabsToClose = get().openTabs.filter((t) => t.serverId === id);
    tabsToClose.forEach((t) => get().closeServerTab(t.tabId));
    await get().loadServers();
  },

  openServer: (serverId: string) => {
    const { openTabs, servers } = get();
    const server = servers.find((s) => s.id === serverId);
    const name = server ? server.name : serverId;
    const tabId = `tab-${++tabIdCounter}`;
    const newTab: TabInfo = { tabId, serverId, name };
    set({
      openTabs: [...openTabs, newTab],
      activeServerId: serverId,
      activeTabId: tabId,
    });
  },

  switchToTab: (tabId: string) => {
    const tab = get().openTabs.find((t) => t.tabId === tabId);
    if (tab) {
      set({ activeServerId: tab.serverId, activeTabId: tabId });
    }
  },

  closeServerTab: (tabId: string) => {
    const { openTabs, activeTabId } = get();
    const idx = openTabs.findIndex((t) => t.tabId === tabId);
    if (idx === -1) return;
    const closedTab = openTabs[idx];
    const newTabs = openTabs.filter((t) => t.tabId !== tabId);
    let newActiveTabId = activeTabId;
    let newActiveServerId = get().activeServerId;
    if (activeTabId === tabId) {
      const nextTab = newTabs.length > 0 ? newTabs[Math.min(idx, newTabs.length - 1)] : null;
      newActiveTabId = nextTab ? nextTab.tabId : null;
      newActiveServerId = nextTab ? nextTab.serverId : null;
    }
    set({ openTabs: newTabs, activeTabId: newActiveTabId, activeServerId: newActiveServerId });

    // 该服务器已无打开的标签，自动断开 SSH 连接
    const stillOpen = newTabs.some((t) => t.serverId === closedTab.serverId);
    if (!stillOpen) {
      window.sshBridge.disconnect(closedTab.serverId).catch(() => {});
      get().setConnectionStatus(closedTab.serverId, 'disconnected');
    }
  },

  setActiveTab: (tab: string) => set({ activeTab: tab }),

  setConnectionStatus: (id: string, status: ConnectionStatus) =>
    set((state) => ({
      connectionStatus: { ...state.connectionStatus, [id]: status },
    })),

  connectServer: async (id: string) => {
    const { setConnectionStatus, openServer } = get();
    setConnectionStatus(id, 'connecting');
    try {
      await window.sshBridge.connect(id);
      setConnectionStatus(id, 'connected');
      openServer(id);
    } catch (err) {
      setConnectionStatus(id, 'disconnected');
      throw err;
    }
  },

  disconnectServer: async (id: string) => {
    const { setConnectionStatus, openTabs, closeServerTab } = get();
    try {
      await window.sshBridge.disconnect(id);
    } finally {
      setConnectionStatus(id, 'disconnected');
      // 关闭该服务器所有标签
      const tabsToClose = openTabs.filter((t) => t.serverId === id);
      tabsToClose.forEach((t) => closeServerTab(t.tabId));
    }
  },
}));
