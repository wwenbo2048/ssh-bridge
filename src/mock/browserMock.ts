/**
 * Browser mock for window.sshBridge API
 * Only used during development in plain browser (not Electron)
 */

import { ServerConfig, FileInfo, LocalFileInfo, TransferProgress, ShellData } from '../types';

const mockServers: ServerConfig[] = [
  {
    id: 'mock_server_1',
    name: '测试服务器',
    host: '192.168.1.100',
    port: 22,
    username: 'root',
    authType: 'password',
    password: '***',
  },
];

let connectedServers = new Set<string>();

const mockBridge: typeof window.sshBridge = {
  getAppVersion: async () => '1.0.0',
  getPathForFile: (_file: File) => '/mock/path/file.txt',
  getServers: async () => mockServers,
  saveServer: async (server) => {
    const idx = mockServers.findIndex((s) => s.id === server.id);
    if (idx >= 0) mockServers[idx] = server;
    else mockServers.push(server);
    return true;
  },
  deleteServer: async (id) => {
    const idx = mockServers.findIndex((s) => s.id === id);
    if (idx >= 0) mockServers.splice(idx, 1);
    return true;
  },
  getKnownHostKeys: async () => ({}),
  deleteKnownHostKey: async (_hostPort) => true,
  connect: async (serverId) => {
    await new Promise((r) => setTimeout(r, 500));
    connectedServers.add(serverId);
    return true;
  },
  testConnection: async (_server) => ({ success: true, message: '连接成功' }),
  disconnect: async (serverId) => {
    connectedServers.delete(serverId);
    return true;
  },
  isConnected: async (serverId) => connectedServers.has(serverId),
  isReconnecting: async (_serverId) => false,
  exec: async (_serverId, _command) => {
    return 'mock command output';
  },
  onSshDisconnected: (_callback) => () => {},
  onSshReconnectStatus: (_callback) => () => {},
  openShell: async (_tabId, _serverId, _cols, _rows) => true,
  shellInput: async (_tabId, _data) => true,
  resizeShell: async (_tabId, _cols, _rows) => true,
  closeShell: async (_tabId) => true,
  onShellData: (_callback) => () => {},
  onShellClose: (_callback) => () => {},
  sftpList: async (_serverId, _remotePath): Promise<FileInfo[]> => [
    {
      filename: 'documents',
      longname: 'drwxr-xr-x 2 root root 4096 Jan 01 00:00 documents',
      attrs: {},
      isDirectory: true,
      size: 4096,
      modifyTime: Date.now(),
    },
    {
      filename: 'app.log',
      longname: '-rw-r--r-- 1 root root 1024 Jan 01 00:00 app.log',
      attrs: {},
      isDirectory: false,
      size: 1024,
      modifyTime: Date.now(),
    },
  ],
  sftpMkdir: async () => true,
  sftpRemove: async () => true,
  sftpRemoveDir: async () => true,
  sftpRename: async () => true,
  sftpUpload: async () => true,
  sftpDownload: async () => true,
  sftpStat: async () => ({ size: 1024, isDirectory: false, mtime: Date.now(), mode: 0o644, uid: 0, gid: 0, permissions: '0644' }),
  sftpChmod: async () => true,
  sftpChown: async () => true,
  sftpCheckFile: async () => ({ exists: false, size: 0 }),
  sftpCancelTransfer: async () => true,
  sftpReadFile: async () => '// Mock file content\nHello World!',
  sftpWriteFile: async () => true,
  sftpUploadFolder: async () => true,
  sftpDownloadFolder: async () => true,
  onUploadProgress: (_callback) => () => {},
  onDownloadProgress: (_callback) => () => {},
  onFolderUploadProgress: (_callback) => () => {},
  onFolderDownloadProgress: (_callback) => () => {},
  selectFile: async () => ['/home/user/test.txt'],
  selectSavePath: async (defaultPath) => defaultPath,
  listLocalDir: async (_dirPath): Promise<LocalFileInfo[]> => [
    { filename: 'Documents', isDirectory: true, fullPath: '/home/user/Documents', size: 0, modifyTime: Date.now() },
    { filename: 'Downloads', isDirectory: true, fullPath: '/home/user/Downloads', size: 0, modifyTime: Date.now() },
    { filename: 'test.txt', isDirectory: false, fullPath: '/home/user/test.txt', size: 1024, modifyTime: Date.now() },
  ],
  getHomeDir: async () => '/home/user',
  getLocalDrives: async () => ['C:\\', 'D:\\', 'E:\\'],
  localRename: async () => true,
  localDelete: async () => true,
  localMkdir: async () => true,
  localCreateFile: async () => true,
};

export function installMock() {
  if (!window.sshBridge) {
    (window as any).sshBridge = mockBridge;
    console.log('[SSH Bridge] Mock API installed for browser development');
  }
}
