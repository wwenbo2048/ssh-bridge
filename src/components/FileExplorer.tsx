import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  Table,
  Button,
  Space,
  Input,
  AutoComplete,
  message,
  Modal,
  Typography,
  Popconfirm,
  Tooltip,
  Tree,
  Spin,
  Dropdown,
  theme,
} from 'antd';
import type { TableProps, MenuProps } from 'antd';
import type { TreeDataNode } from 'antd';
import {
  FolderOutlined,
  FolderOpenOutlined,
  FileOutlined,
  UploadOutlined,
  DownloadOutlined,
  HomeOutlined,
  ReloadOutlined,
  PlusOutlined,
  DeleteOutlined,
  ArrowLeftOutlined,
  CaretUpOutlined,
  CaretDownOutlined,
  LoadingOutlined,
  EditOutlined,
  FormOutlined,
  SearchOutlined,
  LockOutlined,
} from '@ant-design/icons';
import { FileInfo, LocalFileInfo, TransferProgress, FolderProgress } from '../types';
import { useServerStore } from '../stores/serverStore';
import CodeEditor from './CodeEditor';
import TransferQueue from './fileExplorer/TransferQueue';
import DuplicateFileModal from './fileExplorer/DuplicateFileModal';
import PermissionModal from './fileExplorer/PermissionModal';
import type { DuplicateFileModalState } from './fileExplorer/DuplicateFileModal';
import type { PermissionModalState } from './fileExplorer/PermissionModal';
import { TransferTask, formatSize, formatDate, runConcurrent, generateTaskId, MAX_CONCURRENT_TRANSFERS } from './fileExplorer/utils';

const { Text } = Typography;

interface FileExplorerProps {
  serverId: string;
}

// ===== Resizable Header Cell =====
interface ResizableHeaderCellProps {
  width: number;
  onResize: (newWidth: number) => void;
  children?: React.ReactNode;
  [key: string]: any;
}

const ResizableHeaderCell: React.FC<ResizableHeaderCellProps> = ({ width, onResize, children, ...restProps }) => {
  const cellRef = useRef<HTMLTableCellElement>(null);

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startWidth = width;

    const onMouseMove = (ev: MouseEvent) => {
      const delta = ev.clientX - startX;
      const newWidth = Math.max(60, startWidth + delta);
      onResize(newWidth);
    };
    const onMouseUp = () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  };

  return (
    <th {...restProps} ref={cellRef} style={{ ...restProps.style, position: 'relative' }}>
      {children}
      <div
        onMouseDown={handleMouseDown}
        style={{
          position: 'absolute',
          right: 0,
          top: 0,
          bottom: 0,
          width: 6,
          cursor: 'col-resize',
          zIndex: 1,
        }}
      />
    </th>
  );
};

// Parse ls -l style longname: "-rw-r--r-- 1 root root 1234 Jun 22 10:00 filename"
function parseLongname(longname: string): { permissions: string; ownerGroup: string } {
  if (!longname || longname === '..') return { permissions: '-', ownerGroup: '-' };
  const parts = longname.trim().split(/\s+/);
  if (parts.length < 4) return { permissions: '-', ownerGroup: '-' };
  const permissions = parts[0] || '-';
  const owner = parts[2] || '-';
  const group = parts[3] || '-';
  return { permissions, ownerGroup: `${owner}:${group}` };
}

const FileExplorer: React.FC<FileExplorerProps> = ({ serverId }) => {
  const { token } = theme.useToken();
  const servers = useServerStore((s) => s.servers);
  const serverConfig = servers.find((s) => s.id === serverId);

  // Remote state
  const [remotePath, setRemotePath] = useState('/');
  const [remoteInputPath, setRemoteInputPath] = useState('/');
  const remotePathInitRef = useRef(false);
  const [remoteFiles, setRemoteFiles] = useState<FileInfo[]>([]);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteTreeData, setRemoteTreeData] = useState<TreeDataNode[]>([]);
  const [remoteExpandedKeys, setRemoteExpandedKeys] = useState<React.Key[]>(['/']);

  // Local state
  const [localPath, setLocalPath] = useState('');
  const [localInputPath, setLocalInputPath] = useState('');
  const localPathInitRef = useRef(false);
  const [localFiles, setLocalFiles] = useState<LocalFileInfo[]>([]);
  const [localLoading, setLocalLoading] = useState(false);
  const [localTreeData, setLocalTreeData] = useState<TreeDataNode[]>([]);
  const [localExpandedKeys, setLocalExpandedKeys] = useState<React.Key[]>([]);

  // Path autocomplete state
  const [localAutoOptions, setLocalAutoOptions] = useState<{ value: string; label: React.ReactNode }[]>([]);
  const [remoteAutoOptions, setRemoteAutoOptions] = useState<{ value: string; label: React.ReactNode }[]>([]);
  const localAutoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const remoteAutoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Transfer state
  const [transferTasks, setTransferTasks] = useState<TransferTask[]>([]);
  const [transferQueueVisible, setTransferQueueVisible] = useState(false);
  // Track cancelled batch ids for delete operations
  const cancelledBatchRef = useRef<Set<string>>(new Set());

  // Create modal state (supports: local/remote × folder/file)
  const [createModal, setCreateModal] = useState<{
    visible: boolean;
    type: 'folder' | 'file';
    side: 'local' | 'remote';
    name: string;
  }>({ visible: false, type: 'folder', side: 'remote', name: '' });

  // Rename modal state
  const [renameModal, setRenameModal] = useState<{
    visible: boolean;
    oldName: string;
    newName: string;
    isRemote: boolean;
    record: LocalFileInfo | FileInfo | null;
  }>({ visible: false, oldName: '', newName: '', isRemote: false, record: null });

  // File editor state
  const [editorVisible, setEditorVisible] = useState(false);
  const [editorPath, setEditorPath] = useState('');
  const [editorFilename, setEditorFilename] = useState('');
  const [editorContent, setEditorContent] = useState('');
  const [editorLoading, setEditorLoading] = useState(false);
  const [editorSaving, setEditorSaving] = useState(false);
  const [editorLargeFile, setEditorLargeFile] = useState(false);

  // File content cache: path → content (avoids re-fetching when re-opening same file)
  const editorCacheRef = useRef<Map<string, string>>(new Map());

  // Duplicate file modal state
  const [duplicateModal, setDuplicateModal] = useState<DuplicateFileModalState>({
    visible: false, filename: '', onOverwrite: () => {}, onSkip: () => {}, onCancel: () => {},
  });

  // Permission modal state (P2-1: chmod/chown)
  const [permissionModal, setPermissionModal] = useState<PermissionModalState>({
    visible: false, filename: '', remotePath: '',
  });

  // Folder size state (async du calculation)
  const [folderSizes, setFolderSizes] = useState<Record<string, string>>({});
  const [folderSizeLoading, setFolderSizeLoading] = useState(false);
  const duAbortRef = useRef<{ cancelled: boolean }>({ cancelled: false });

  // Tree height state (shared for both panels)
  const [treeHeight, setTreeHeight] = useState(300);
  const treeContainerRef = useRef<HTMLDivElement>(null);

  // Column width state
  const [localColWidths, setLocalColWidths] = useState({ filename: 200, size: 100, modifyTime: 160, type: 70, actions: 100 });
  const [remoteColWidths, setRemoteColWidths] = useState({ filename: 180, permissions: 90, ownerGroup: 100, size: 80, modifyTime: 140, actions: 110 });

  // Sort state
  const [localSort, setLocalSort] = useState<{ field: string; order: 'ascend' | 'descend' | null }>({ field: '', order: null });
  const [remoteSort, setRemoteSort] = useState<{ field: string; order: 'ascend' | 'descend' | null }>({ field: '', order: null });

  // Divider drag state
  const [leftRatio, setLeftRatio] = useState(0.43);
  const containerRef = useRef<HTMLDivElement>(null);
  const isDragging = useRef(false);

  // Multi-select state
  const [selectedLocalKeys, setSelectedLocalKeys] = useState<React.Key[]>([]);
  const [selectedRemoteKeys, setSelectedRemoteKeys] = useState<React.Key[]>([]);

  // P1-3: File search/filter state
  const [localSearch, setLocalSearch] = useState('');
  const [remoteSearch, setRemoteSearch] = useState('');

  // Drag-over visual feedback for remote panel
  const [remoteDragOver, setRemoteDragOver] = useState(false);

  // Dynamic table scroll height
  const [tableScrollY, setTableScrollY] = useState<number>(400);
  const localTableWrapRef = useRef<HTMLDivElement>(null);
  const remoteTableWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const compute = () => {
      const el = localTableWrapRef.current || remoteTableWrapRef.current;
      if (el) {
        const h = el.clientHeight;
        // 表头约39px
        setTableScrollY(Math.max(h - 39, 100));
      }
    };
    compute();
    const ro = new ResizeObserver(compute);
    if (localTableWrapRef.current) ro.observe(localTableWrapRef.current);
    if (remoteTableWrapRef.current) ro.observe(remoteTableWrapRef.current);
    window.addEventListener('resize', compute);
    return () => { ro.disconnect(); window.removeEventListener('resize', compute); };
  }, []);

  // ===== Remote file loading =====
  const loadRemoteFiles = useCallback(async () => {
    setRemoteLoading(true);
    try {
      const files = await window.sshBridge.sftpList(serverId, remotePath);
      const filtered = files.filter((f) => f.filename !== '.' && f.filename !== '..');
      setRemoteFiles(filtered);
      // Also refresh tree children for the current directory
      const treeChildren = filtered
        .filter((f) => f.isDirectory)
        .sort((a, b) => a.filename.localeCompare(b.filename))
        .map((f) => {
          const fullPath = remotePath.endsWith('/') ? remotePath + f.filename : remotePath + '/' + f.filename;
          return { key: fullPath, title: f.filename, icon: <FolderOutlined style={{ color: '#faad14' }} />, isLeaf: false };
        });
      setRemoteTreeData((o) => updateTreeChildren(o, remotePath, treeChildren));
    } catch (err: any) {
      message.error('加载远程文件失败: ' + err.message);
    }
    setRemoteLoading(false);
  }, [serverId, remotePath]);

  // ===== Local file loading =====
  const loadLocalFiles = useCallback(async () => {
    if (!localPath) return;
    setLocalLoading(true);
    try {
      const files = await window.sshBridge.listLocalDir(localPath);
      setLocalFiles(files);
      // Also refresh tree children for the current directory
      const treeChildren = files
        .filter((f) => f.isDirectory)
        .sort((a, b) => a.filename.localeCompare(b.filename))
        .map((f) => ({ key: f.fullPath, title: f.filename, icon: <FolderOutlined style={{ color: '#faad14' }} />, isLeaf: false }));
      setLocalTreeData((o) => updateTreeChildren(o, localPath, treeChildren));
    } catch (err: any) {
      message.error('加载本地文件失败: ' + err.message);
    }
    setLocalLoading(false);
  }, [localPath]);

  // ===== Sort data =====
  const sortFiles = <T extends { isDirectory: boolean; filename: string; size?: number; modifyTime?: number }>(
    files: T[],
    sort: { field: string; order: 'ascend' | 'descend' | null }
  ): T[] => {
    const sorted = [...files].sort((a, b) => {
      // Always folders first
      if (a.isDirectory && !b.isDirectory) return -1;
      if (!a.isDirectory && b.isDirectory) return 1;
      if (!sort.field || !sort.order) {
        return a.filename.localeCompare(b.filename);
      }
      let cmp = 0;
      if (sort.field === 'filename') cmp = a.filename.localeCompare(b.filename);
      else if (sort.field === 'size') cmp = (a.size || 0) - (b.size || 0);
      else if (sort.field === 'modifyTime') cmp = (a.modifyTime || 0) - (b.modifyTime || 0);
      return sort.order === 'ascend' ? cmp : -cmp;
    });
    return sorted;
  };

  const sortedLocalFiles = useMemo(() => sortFiles(localFiles, localSort), [localFiles, localSort]);
  const sortedRemoteFiles = useMemo(() => sortFiles(remoteFiles, remoteSort), [remoteFiles, remoteSort]);

  // P1-3: Apply search filter
  const filteredLocalFiles = useMemo(() => {
    if (!localSearch.trim()) return sortedLocalFiles;
    const kw = localSearch.toLowerCase();
    return sortedLocalFiles.filter((f) => f.filename.toLowerCase().includes(kw));
  }, [sortedLocalFiles, localSearch]);

  const filteredRemoteFiles = useMemo(() => {
    if (!remoteSearch.trim()) return sortedRemoteFiles;
    const kw = remoteSearch.toLowerCase();
    return sortedRemoteFiles.filter((f) => f.filename.toLowerCase().includes(kw));
  }, [sortedRemoteFiles, remoteSearch]);

  // Parent directory ".." entries
  const isLocalRoot = !localPath || localPath === '/' || localPath === '\\';
  const isRemoteRoot = !remotePath || remotePath === '/';

  const localFilesWithParent: (LocalFileInfo & { isParent?: boolean })[] = useMemo(() => {
    if (isLocalRoot) return filteredLocalFiles;
    return [{ filename: '..', fullPath: '__parent__', isDirectory: true, size: 0, modifyTime: 0, isParent: true }, ...filteredLocalFiles];
  }, [isLocalRoot, filteredLocalFiles]);

  const remoteFilesWithParent: (FileInfo & { isParent?: boolean })[] = useMemo(() => {
    if (isRemoteRoot) return filteredRemoteFiles;
    return [{ filename: '..', longname: '..', attrs: {}, isDirectory: true, size: 0, modifyTime: 0, isParent: true }, ...filteredRemoteFiles];
  }, [isRemoteRoot, filteredRemoteFiles]);

  // Clear selection when path changes
  useEffect(() => { setSelectedLocalKeys([]); }, [localPath]);
  useEffect(() => { setSelectedRemoteKeys([]); }, [remotePath]);

  useEffect(() => { loadRemoteFiles(); setRemoteInputPath(remotePath); }, [loadRemoteFiles]);
  useEffect(() => { loadLocalFiles(); setLocalInputPath(localPath); }, [loadLocalFiles]);

  // ===== Async folder size calculation via du =====
  useEffect(() => {
    // Cancel any in-flight du request
    duAbortRef.current = { cancelled: true };
    const token = { cancelled: false };
    duAbortRef.current = token;

    // Reset folder sizes when path changes
    setFolderSizes({});

    // Find directories in current remote file list
    const dirs = remoteFiles.filter((f) => f.isDirectory);
    if (dirs.length === 0) return;

    setFolderSizeLoading(true);

    (async () => {
      try {
        // Use du to calculate sizes; quote path to handle spaces
        const escapedPath = remotePath.replace(/'/g, "'\\''");
        const cmd = `du -h --max-depth=1 '${escapedPath}' 2>/dev/null`;
        const output = await window.sshBridge.exec(serverId, cmd);

        if (token.cancelled) return;

        // Parse du output: "SIZE\tPATH" per line
        const sizeMap: Record<string, string> = {};
        const lines = output.trim().split('\n');
        for (const line of lines) {
          const match = line.match(/^(\S+)\t(.+)$/);
          if (!match) continue;
          const [, sizeStr, fullPath] = match;
          // Extract the filename from the full path
          const name = fullPath === remotePath || fullPath === remotePath + '/'
            ? '__total__'
            : fullPath.split('/').filter(Boolean).pop() || '';
          if (name) sizeMap[name] = sizeStr;
        }
        setFolderSizes(sizeMap);
      } catch {
        // du might fail on permission denied etc., silently ignore
      } finally {
        if (!token.cancelled) setFolderSizeLoading(false);
      }
    })();

    return () => { token.cancelled = true; };
  }, [serverId, remotePath, remoteFiles]);

  // ===== Initialize default paths (once per serverId) =====
  useEffect(() => {
    if (remotePathInitRef.current) return;
    remotePathInitRef.current = true;
    const defaultRemote = serverConfig?.defaultRemotePath?.trim() || '/home';
    // Try the configured path first; fallback to /home then /
    (async () => {
      try {
        await window.sshBridge.sftpList(serverId, defaultRemote);
        setRemotePath(defaultRemote);
      } catch {
        try {
          await window.sshBridge.sftpList(serverId, '/home');
          setRemotePath('/home');
        } catch {
          setRemotePath('/');
        }
      }
    })();
  }, [serverId, serverConfig]);

  useEffect(() => {
    if (localPathInitRef.current) return;
    localPathInitRef.current = true;
    const defaultLocal = serverConfig?.defaultLocalPath?.trim();
    if (defaultLocal) {
      setLocalPath(defaultLocal);
    } else {
      window.sshBridge.getHomeDir().then(setLocalPath);
    }
  }, [serverId, serverConfig]);

  // ===== Sync tree with path change =====
  const remoteTreeDataRef = useRef<TreeDataNode[]>(remoteTreeData);
  const localTreeDataRef = useRef<TreeDataNode[]>(localTreeData);
  useEffect(() => { remoteTreeDataRef.current = remoteTreeData; }, [remoteTreeData]);
  useEffect(() => { localTreeDataRef.current = localTreeData; }, [localTreeData]);

  const syncRemoteTreeToPath = useCallback(async (p: string) => {
    const parts = p.split('/').filter(Boolean);
    const keysToExpand: string[] = ['/'];
    let current = '';
    for (const part of parts) {
      current += '/' + part;
      keysToExpand.push(current);
    }
    setRemoteExpandedKeys((prev) => {
      const merged = new Set([...(prev as string[]), ...keysToExpand]);
      return Array.from(merged);
    });
    // Load missing children along the path using ref to avoid stale closure
    let treePath = '';
    for (const part of parts) {
      const parentPath = treePath || '/';
      treePath += '/' + part;
      const nodeExists = findInTree(remoteTreeDataRef.current, treePath);
      if (!nodeExists) {
        const children = await loadRemoteTreeChildren(parentPath);
        setRemoteTreeData((o) => updateTreeChildren(o, parentPath, children));
      }
    }
  }, [serverId]);

  const syncLocalTreeToPath = useCallback(async (p: string) => {
    if (!p) return;
    const isWin = p.includes('\\');
    const sep = isWin ? '\\' : '/';
    const parts = p.split(sep).filter(Boolean);
    if (parts.length === 0) return;

    // Build expansion keys matching tree node keys
    // Tree root keys: Unix='/', Windows='C:\'
    const keysToExpand: string[] = [];
    let current: string;

    if (isWin) {
      // Windows path: C:\Users\wwenbo -> parts: ['C:', 'Users', 'wwenbo']
      // Tree keys: 'C:\', 'C:\Users', 'C:\Users\wwenbo'
      current = parts[0] + sep; // 'C:\'
      keysToExpand.push(current);
      for (let i = 1; i < parts.length; i++) {
        current = current + sep + parts[i];
        keysToExpand.push(current);
      }
    } else {
      // Unix path: /Users/wwenbo -> parts: ['Users', 'wwenbo']
      // Tree keys: '/', '/Users', '/Users/wwenbo'
      current = sep; // '/'
      keysToExpand.push(current);
      for (const part of parts) {
        current = current === sep ? sep + part : current + sep + part;
        keysToExpand.push(current);
      }
    }

    setLocalExpandedKeys((prev) => {
      const merged = new Set([...(prev as string[]), ...keysToExpand]);
      return Array.from(merged);
    });

    // Load missing children along the path (skip root at index 0, already loaded)
    for (let i = 1; i < keysToExpand.length; i++) {
      const nodePath = keysToExpand[i];
      const parentPath = keysToExpand[i - 1];
      const nodeExists = findInTree(localTreeDataRef.current, nodePath);
      if (!nodeExists) {
        const children = await loadLocalTreeChildren(parentPath);
        setLocalTreeData((o) => updateTreeChildren(o, parentPath, children));
      }
    }
  }, []);

  // Watch path changes and sync tree
  useEffect(() => { syncRemoteTreeToPath(remotePath); }, [remotePath]);
  useEffect(() => { if (localPath) syncLocalTreeToPath(localPath); }, [localPath]);

  // ===== Progress listeners (path-based matching for concurrent transfers) =====
  // Track which tasks have already received their 100% completion event
  const completedTaskIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const unsub = window.sshBridge.onUploadProgress((data: TransferProgress) => {
      setTransferTasks((prev) => {
        // Find the active upload task matching this progress event by path
        const task = prev.find(
          (t) =>
            t.type === 'upload' &&
            t.status === 'transferring' &&
            t.sourcePath === data.localPath &&
            t.targetPath === data.remotePath
        );
        if (!task) return prev;

        if (data.progress >= 100) {
          // Avoid duplicate completion handling
          if (completedTaskIdsRef.current.has(task.id)) return prev;
          completedTaskIdsRef.current.add(task.id);
          const completedTask = task;
          const taskId = task.id;
          setTimeout(() => {
            updateTaskStatus(taskId, 'completed');
            loadRemoteFiles();
          }, 300);
          // Send notification immediately (task object is captured)
          notifyTransferCompletion(completedTask, 'completed');
        }

        return prev.map((t) =>
          t.id === task.id
            ? { ...t, progress: data.progress, transferred: data.transferred, totalSize: data.totalSize, status: 'transferring' }
            : t
        );
      });
    });
    return unsub;
  }, [loadRemoteFiles]);

  useEffect(() => {
    const unsub = window.sshBridge.onDownloadProgress((data: TransferProgress) => {
      setTransferTasks((prev) => {
        // Find the active download task matching this progress event by path
        const task = prev.find(
          (t) =>
            t.type === 'download' &&
            t.status === 'transferring' &&
            t.sourcePath === data.remotePath &&
            t.targetPath === data.localPath
        );
        if (!task) return prev;

        if (data.progress >= 100) {
          if (completedTaskIdsRef.current.has(task.id)) return prev;
          completedTaskIdsRef.current.add(task.id);
          const completedTask = task;
          const taskId = task.id;
          setTimeout(() => {
            updateTaskStatus(taskId, 'completed');
            loadLocalFiles();
          }, 300);
          notifyTransferCompletion(completedTask, 'completed');
        }

        return prev.map((t) =>
          t.id === task.id
            ? { ...t, progress: data.progress, transferred: data.transferred, totalSize: data.totalSize, status: 'transferring' }
            : t
        );
      });
    });
    return unsub;
  }, [loadLocalFiles]);

  // ===== Folder progress listeners (matched by transferId) =====
  // Track cancelled task IDs to avoid showing error messages for user-initiated cancellations
  const cancelledTaskIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const unsub = window.sshBridge.onFolderUploadProgress((data: FolderProgress) => {
      setTransferTasks((prev) => prev.map((t) =>
        t.id === data.transferId
          ? { ...t, progress: data.progress, transferred: data.transferred, totalSize: data.totalSize, status: 'transferring' }
          : t
      ));
      if (data.progress >= 100) {
        const taskId = data.transferId;
        setTimeout(() => {
          setTransferTasks((p) => p.map((t) => t.id === taskId ? { ...t, status: 'completed', progress: 100 } : t));
          loadRemoteFiles();
        }, 300);
      }
    });
    return unsub;
  }, [loadRemoteFiles]);

  useEffect(() => {
    const unsub = window.sshBridge.onFolderDownloadProgress((data: FolderProgress) => {
      setTransferTasks((prev) => prev.map((t) =>
        t.id === data.transferId
          ? { ...t, progress: data.progress, transferred: data.transferred, totalSize: data.totalSize, status: 'transferring' }
          : t
      ));
      if (data.progress >= 100) {
        const taskId = data.transferId;
        setTimeout(() => {
          setTransferTasks((p) => p.map((t) => t.id === taskId ? { ...t, status: 'completed', progress: 100 } : t));
          loadLocalFiles();
        }, 300);
      }
    });
    return unsub;
  }, [loadLocalFiles]);

  // ===== Folder Tree: Remote =====
  const loadRemoteTreeChildren = async (parentPath: string): Promise<TreeDataNode[]> => {
    try {
      const files = await window.sshBridge.sftpList(serverId, parentPath);
      return files
        .filter((f) => f.isDirectory && f.filename !== '.' && f.filename !== '..')
        .sort((a, b) => a.filename.localeCompare(b.filename))
        .map((f) => {
          const fullPath = parentPath.endsWith('/') ? parentPath + f.filename : parentPath + '/' + f.filename;
          return { key: fullPath, title: f.filename, icon: <FolderOutlined style={{ color: '#faad14' }} />, isLeaf: false };
        });
    } catch { return []; }
  };

  const onLoadRemoteTree = async (node: TreeDataNode): Promise<void> => {
    const children = await loadRemoteTreeChildren(node.key as string);
    setRemoteTreeData((origin) => updateTreeChildren(origin, node.key as string, children));
  };

  useEffect(() => {
    loadRemoteTreeChildren('/').then((children) => {
      setRemoteTreeData([{ key: '/', title: '/', icon: <FolderOpenOutlined style={{ color: '#faad14' }} />, children, isLeaf: false }]);
    });
  }, [serverId]);

  // ===== Folder Tree: Local =====
  const loadLocalTreeChildren = async (parentPath: string): Promise<TreeDataNode[]> => {
    try {
      const files = await window.sshBridge.listLocalDir(parentPath);
      return files
        .filter((f) => f.isDirectory)
        .sort((a, b) => a.filename.localeCompare(b.filename))
        .map((f) => ({ key: f.fullPath, title: f.filename, icon: <FolderOutlined style={{ color: '#faad14' }} />, isLeaf: false }));
    } catch { return []; }
  };

  const onLoadLocalTree = async (node: TreeDataNode): Promise<void> => {
    const children = await loadLocalTreeChildren(node.key as string);
    setLocalTreeData((origin) => updateTreeChildren(origin, node.key as string, children));
  };

  useEffect(() => {
    window.sshBridge.getLocalDrives().then(async (drives) => {
      const home = await window.sshBridge.getHomeDir();
      // Build tree with all drives as root nodes
      const driveNodes: TreeDataNode[] = [];
      for (const drive of drives) {
        const children = await loadLocalTreeChildren(drive);
        driveNodes.push({
          key: drive,
          title: drive,
          icon: <FolderOpenOutlined style={{ color: '#faad14' }} />,
          children,
          isLeaf: false,
        });
      }
      setLocalTreeData(driveNodes);
      // Expand the drive containing home directory
      if (drives.length > 0) {
        const homeDrive = drives.find(d => home.startsWith(d)) || drives[0];
        setLocalExpandedKeys([homeDrive]);
      }
    });
  }, []);

  // ===== Tree helpers =====
  function updateTreeChildren(list: TreeDataNode[], key: string, children: TreeDataNode[]): TreeDataNode[] {
    return list.map((node) => {
      if (node.key === key) return { ...node, children };
      if (node.children) return { ...node, children: updateTreeChildren(node.children, key, children) };
      return node;
    });
  }

  function findInTree(list: TreeDataNode[], key: string): TreeDataNode | null {
    for (const node of list) {
      if (node.key === key) return node;
      if (node.children) { const found = findInTree(node.children, key); if (found) return found; }
    }
    return null;
  }

  // ===== Path navigation =====

  // Local path autocomplete: fetch subdirs matching the last segment
  const fetchLocalAutoComplete = useCallback(async (input: string) => {
    if (!input) { setLocalAutoOptions([]); return; }
    const isWin = input.includes('\\');
    const sep = isWin ? '\\' : '/';
    // Split into dir part and partial name
    const lastSep = Math.max(input.lastIndexOf('/'), input.lastIndexOf('\\'));
    const dirPart = lastSep >= 0 ? input.substring(0, lastSep) : '';
    const partial = lastSep >= 0 ? input.substring(lastSep + 1) : input;

    // For Unix, ensure dir starts with / ; for Windows, ensure it has a drive root
    let dir = dirPart;
    if (!isWin && dir && !dir.startsWith('/')) dir = '/' + dir;
    if (!isWin && !dir) dir = '/';

    if (!dir) { setLocalAutoOptions([]); return; }

    try {
      const entries = await window.sshBridge.listLocalDir(dir);
      const dirs = entries
        .filter((e: LocalFileInfo) => e.isDirectory && e.filename !== '.' && e.filename !== '..')
        .filter((e: LocalFileInfo) => !partial || e.filename.toLowerCase().startsWith(partial.toLowerCase()))
        .sort((a: LocalFileInfo, b: LocalFileInfo) => a.filename.localeCompare(b.filename))
        .slice(0, 20)
        .map((e: LocalFileInfo) => {
          const fullPath = dir.endsWith(sep) ? dir + e.filename : dir + sep + e.filename;
          return {
            value: fullPath,
            label: (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <FolderOutlined style={{ color: '#faad14', fontSize: 12 }} />
                <span style={{ fontSize: 12 }}>{e.filename}</span>
              </div>
            ),
          };
        });
      setLocalAutoOptions(dirs);
    } catch {
      setLocalAutoOptions([]);
    }
  }, []);

  // Remote path autocomplete
  const fetchRemoteAutoComplete = useCallback(async (input: string) => {
    if (!input) { setRemoteAutoOptions([]); return; }
    const sep = '/';
    const lastSep = input.lastIndexOf(sep);
    const dirPart = lastSep >= 0 ? input.substring(0, lastSep) : '';
    const partial = lastSep >= 0 ? input.substring(lastSep + 1) : input;

    let dir = dirPart || '/';

    try {
      const entries = await window.sshBridge.sftpList(serverId, dir);
      const dirs = entries
        .filter((e: FileInfo) => e.isDirectory && e.filename !== '.' && e.filename !== '..')
        .filter((e: FileInfo) => !partial || e.filename.toLowerCase().startsWith(partial.toLowerCase()))
        .sort((a: FileInfo, b: FileInfo) => a.filename.localeCompare(b.filename))
        .slice(0, 20)
        .map((e: FileInfo) => {
          const fullPath = dir.endsWith(sep) ? dir + e.filename : dir + sep + e.filename;
          return {
            value: fullPath,
            label: (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <FolderOutlined style={{ color: '#faad14', fontSize: 12 }} />
                <span style={{ fontSize: 12 }}>{e.filename}</span>
              </div>
            ),
          };
        });
      setRemoteAutoOptions(dirs);
    } catch {
      setRemoteAutoOptions([]);
    }
  }, [serverId]);

  // Debounced local autocomplete on input change
  const onLocalInputChange = (val: string) => {
    setLocalInputPath(val);
    if (localAutoTimerRef.current) clearTimeout(localAutoTimerRef.current);
    localAutoTimerRef.current = setTimeout(() => fetchLocalAutoComplete(val), 250);
  };

  // Debounced remote autocomplete on input change
  const onRemoteInputChange = (val: string) => {
    setRemoteInputPath(val);
    if (remoteAutoTimerRef.current) clearTimeout(remoteAutoTimerRef.current);
    remoteAutoTimerRef.current = setTimeout(() => fetchRemoteAutoComplete(val), 250);
  };

  const handleLocalPathInput = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      const newPath = localInputPath.trim();
      if (newPath) setLocalPath(newPath);
    }
  };

  const handleRemotePathInput = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      const newPath = remoteInputPath.trim();
      if (newPath) setRemotePath(newPath);
    }
  };

  const navigateRemoteUp = () => {
    const parts = remotePath.split('/').filter(Boolean);
    parts.pop();
    setRemotePath('/' + parts.join('/'));
  };

  const navigateLocalUp = () => {
    const isWin = localPath.includes('\\');
    const parts = localPath.split(/[\\/]/).filter(Boolean);
    parts.pop();
    if (parts.length === 0) return; // already at root
    if (isWin) {
      // Windows: C:\Users\wwenbo -> parts after pop: ['C:', 'Users'] -> 'C:\Users'
      setLocalPath(parts[0] + '\\' + parts.slice(1).join('\\'));
    } else {
      // Unix: /Users/wwenbo -> parts after pop: ['Users'] -> '/Users'
      setLocalPath('/' + parts.join('/'));
    }
  };

  // ===== Upload / Download (queue-based with duplicate check) =====

  // Track task start times for transfer duration notification
  const taskStartTimesRef = useRef<Map<string, number>>(new Map());

  // Add task to queue and execute
  const addTransferTask = (task: TransferTask) => {
    taskStartTimesRef.current.set(task.id, Date.now());
    setTransferTasks((prev) => [task, ...prev]);
    setTransferQueueVisible(true);
  };

  // Send system notification for long-running transfers that just completed/failed
  const notifyTransferCompletion = (task: TransferTask, status: 'completed' | 'failed') => {
    const startTime = taskStartTimesRef.current.get(task.id);
    taskStartTimesRef.current.delete(task.id);
    if (!startTime) return;
    const duration = (Date.now() - startTime) / 1000;
    // Only notify if transfer took more than 10 seconds
    if (duration < 10) return;
    // Only notify for file transfers, not deletes
    if (task.type === 'delete') return;

    const typeLabel = task.type === 'upload' ? '上传' : '下载';
    const icon = status === 'completed' ? '✅' : '❌';
    const statusLabel = status === 'completed' ? '完成' : '失败';
    const body = `${icon} ${typeLabel} ${task.filename} ${statusLabel}（耗时 ${duration.toFixed(0)} 秒）`;

    try {
      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification('SSH Bridge 传输' + statusLabel, { body });
      } else if ('Notification' in window && Notification.permission !== 'denied') {
        Notification.requestPermission().then((perm) => {
          if (perm === 'granted') {
            new Notification('SSH Bridge 传输' + statusLabel, { body });
          }
        });
      }
    } catch { /* Notification API not available */ }
  };

  const updateTaskStatus = (taskId: string, status: TransferTask['status'], error?: string) => {
    // Check for completion transition to send notification
    if (status === 'completed' || status === 'failed') {
      // Find the task synchronously from current state
      setTransferTasks((prev) => {
        const task = prev.find((t) => t.id === taskId);
        if (task && task.status === 'transferring') {
          notifyTransferCompletion(task, status);
        }
        return prev.map((t) => t.id === taskId ? { ...t, status, error: error || t.error } : t);
      });
    } else {
      setTransferTasks((prev) => prev.map((t) => t.id === taskId ? { ...t, status, error: error || t.error } : t));
    }
  };

  // Cancel transfer
  const cancelTransferTask = async (taskId: string) => {
    cancelledTaskIdsRef.current.add(taskId);
    updateTaskStatus(taskId, 'cancelled');
    // Call IPC to destroy streams
    try {
      await window.sshBridge.sftpCancelTransfer(taskId);
    } catch { /* ignore */ }
  };

  // P1-4: Retry a failed transfer task
  const retryTransferTask = async (task: TransferTask) => {
    if (task.status !== 'failed' && task.status !== 'cancelled') return;
    // Reset task state
    updateTaskStatus(task.id, 'transferring');
    if (completedTaskIdsRef.current.has(task.id)) {
      completedTaskIdsRef.current.delete(task.id);
    }
    try {
      if (task.type === 'upload') {
        await window.sshBridge.sftpUpload(serverId, task.sourcePath, task.targetPath, false, task.id);
      } else if (task.type === 'download') {
        await window.sshBridge.sftpDownload(serverId, task.sourcePath, task.targetPath, false, task.id);
      }
      if (!completedTaskIdsRef.current.has(task.id)) {
        completedTaskIdsRef.current.add(task.id);
        updateTaskStatus(task.id, 'completed');
      }
    } catch (err: any) {
      updateTaskStatus(task.id, 'failed', err.message);
      message.error(`重试失败: ${task.filename}: ${err.message}`);
    }
  };

  // Execute upload with queue + duplicate check
  const executeUploadFile = async (localFilePath: string, filename: string, remoteFilePath: string, resume: boolean = false) => {
    const task: TransferTask = {
      id: generateTaskId(),
      type: 'upload',
      filename,
      sourcePath: localFilePath,
      targetPath: remoteFilePath,
      status: 'pending',
      progress: 0,
      transferred: 0,
      totalSize: 0,
    };
    addTransferTask(task);
    updateTaskStatus(task.id, 'transferring');
    try {
      await window.sshBridge.sftpUpload(serverId, localFilePath, remoteFilePath, resume, task.id);
      // Mark as completed if not already handled by progress listener
      if (!completedTaskIdsRef.current.has(task.id)) {
        completedTaskIdsRef.current.add(task.id);
        updateTaskStatus(task.id, 'completed');
      }
    } catch (err: any) {
      updateTaskStatus(task.id, 'failed', err.message);
      message.error(`上传失败: ${filename}: ${err.message}`);
    }
  };

  const uploadFileToRemote = async (localFilePath: string, targetRemotePath?: string) => {
    const filename = localFilePath.split(/[\\/]/).pop()!;
    const remoteFilePath = targetRemotePath
      ? (targetRemotePath.endsWith('/') ? targetRemotePath + filename : targetRemotePath + '/' + filename)
      : (remotePath.endsWith('/') ? remotePath + filename : remotePath + '/' + filename);

    // Check if remote file exists
    try {
      const check = await window.sshBridge.sftpCheckFile(serverId, remoteFilePath);
      if (check.exists) {
        // Show duplicate modal. Each callback directly performs the action
        // and resolves the promise — no shared mutable state needed.
        const userChoice = await new Promise<'overwrite' | 'skip' | 'resume' | 'cancel'>((resolve) => {
          // Guard against double-resolve
          let resolved = false;
          const safeResolve = (v: 'overwrite' | 'skip' | 'resume' | 'cancel') => {
            if (!resolved) { resolved = true; resolve(v); }
          };
          setDuplicateModal({
            visible: true,
            filename,
            onOverwrite: () => { setDuplicateModal((s) => ({ ...s, visible: false })); safeResolve('overwrite'); },
            onSkip: () => { setDuplicateModal((s) => ({ ...s, visible: false })); safeResolve('skip'); },
            onResume: () => { setDuplicateModal((s) => ({ ...s, visible: false })); safeResolve('resume'); },
            onCancel: () => { safeResolve('cancel'); },
          });
        });

        if (userChoice === 'skip') {
          const skipTask: TransferTask = {
            id: generateTaskId(), type: 'upload', filename, sourcePath: localFilePath,
            targetPath: remoteFilePath, status: 'skipped', progress: 100, transferred: 0, totalSize: 0,
          };
          addTransferTask(skipTask);
          return;
        }
        if (userChoice === 'resume') {
          await executeUploadFile(localFilePath, filename, remoteFilePath, true);
          return;
        }
        if (userChoice === 'cancel') {
          // User closed modal via X / ESC — treat as skip
          return;
        }
        // userChoice === 'overwrite' → fall through to upload below
      }
      await executeUploadFile(localFilePath, filename, remoteFilePath);
    } catch (err: any) {
      message.error('上传检查失败: ' + err.message);
    }
  };

  const uploadFolderToRemote = async (localFolderPath: string, targetRemotePath?: string) => {
    const folderName = localFolderPath.split(/[\\/]/).pop()!;
    const destRemotePath = targetRemotePath || remotePath;
    // Note: IPC handler will append folderName to destRemotePath automatically
    const task: TransferTask = {
      id: generateTaskId(),
      type: 'upload',
      filename: folderName + '/ (文件夹)',
      sourcePath: localFolderPath,
      targetPath: destRemotePath.endsWith('/') ? destRemotePath + folderName : destRemotePath + '/' + folderName,
      status: 'pending',
      progress: 0,
      transferred: 0,
      totalSize: 0,
    };
    addTransferTask(task);
    updateTaskStatus(task.id, 'transferring');
    try {
      await window.sshBridge.sftpUploadFolder(serverId, localFolderPath, destRemotePath, task.id);
      // Check if transfer was cancelled
      if (cancelledTaskIdsRef.current.has(task.id)) {
        cancelledTaskIdsRef.current.delete(task.id);
        return; // Silent exit - task is already marked as cancelled
      }
      // Completion is handled by onFolderUploadProgress listener (100% event)
      loadRemoteFiles();
      message.success('文件夹上传完成');
    } catch (err: any) {
      // Don't show error if transfer was cancelled by user
      if (cancelledTaskIdsRef.current.has(task.id)) {
        cancelledTaskIdsRef.current.delete(task.id);
        return;
      }
      updateTaskStatus(task.id, 'failed', err.message);
      message.error('文件夹上传失败: ' + err.message);
    }
  };

  const executeDownloadFile = async (file: FileInfo, remoteFilePath: string, localFilePath: string, resume: boolean = false) => {
    const task: TransferTask = {
      id: generateTaskId(),
      type: 'download',
      filename: file.filename,
      sourcePath: remoteFilePath,
      targetPath: localFilePath,
      status: 'pending',
      progress: 0,
      transferred: 0,
      totalSize: file.size || 0,
    };
    addTransferTask(task);
    updateTaskStatus(task.id, 'transferring');
    try {
      await window.sshBridge.sftpDownload(serverId, remoteFilePath, localFilePath, resume, task.id);
      // Mark as completed if not already handled by progress listener
      if (!completedTaskIdsRef.current.has(task.id)) {
        completedTaskIdsRef.current.add(task.id);
        updateTaskStatus(task.id, 'completed');
      }
    } catch (err: any) {
      updateTaskStatus(task.id, 'failed', err.message);
      message.error(`下载失败: ${file.filename}: ${err.message}`);
    }
  };

  const downloadFileToLocal = async (file: FileInfo, targetLocalPath?: string) => {
    const remoteFilePath = remotePath.endsWith('/') ? remotePath + file.filename : remotePath + '/' + file.filename;
    const destPath = targetLocalPath || localPath;
    const localFilePath = destPath.endsWith('\\') || destPath.endsWith('/')
      ? destPath + file.filename : destPath + (destPath.includes('\\') ? '\\' : '/') + file.filename;

    // Check if local file exists (browser env - always assume not exists; desktop uses fs)
    // For simplicity, we check via the task approach and prompt
    await executeDownloadFile(file, remoteFilePath, localFilePath);
  };

  const downloadFolderToLocal = async (folder: FileInfo, targetLocalPath?: string) => {
    const remoteFolderPath = remotePath.endsWith('/') ? remotePath + folder.filename : remotePath + '/' + folder.filename;
    // Destination must include the folder name so the folder itself is created locally
    const sep = localPath.includes('\\') ? '\\' : '/';
    const baseDir = targetLocalPath || localPath;
    const destPath = baseDir.endsWith(sep) ? baseDir + folder.filename : baseDir + sep + folder.filename;
    const task: TransferTask = {
      id: generateTaskId(),
      type: 'download',
      filename: folder.filename + '/ (文件夹)',
      sourcePath: remoteFolderPath,
      targetPath: destPath,
      status: 'pending',
      progress: 0,
      transferred: 0,
      totalSize: 0,
    };
    addTransferTask(task);
    updateTaskStatus(task.id, 'transferring');
    try {
      await window.sshBridge.sftpDownloadFolder(serverId, remoteFolderPath, destPath, task.id);
      // Check if transfer was cancelled
      if (cancelledTaskIdsRef.current.has(task.id)) {
        cancelledTaskIdsRef.current.delete(task.id);
        return;
      }
      // Completion is handled by onFolderDownloadProgress listener (100% event)
      loadLocalFiles();
      message.success('文件夹下载完成');
    } catch (err: any) {
      // Don't show error if transfer was cancelled by user
      if (cancelledTaskIdsRef.current.has(task.id)) {
        cancelledTaskIdsRef.current.delete(task.id);
        return;
      }
      updateTaskStatus(task.id, 'failed', err.message);
      message.error('文件夹下载失败: ' + err.message);
    }
  };

  // ===== Double click handlers =====
  // 进入文件夹后，用 capture 阶段拦截下一次 mousedown，防止新列表行触发幽灵双击
  const blockPhantomClick = useCallback(() => {
    const blocker = (e: MouseEvent) => {
      e.stopImmediatePropagation();
      e.preventDefault();
      document.removeEventListener('mousedown', blocker, true);
    };
    // 延迟注册，避免拦截当前正在进行的 dblclick 事件链
    setTimeout(() => {
      document.addEventListener('mousedown', blocker, true);
      // 安全超时自动移除
      setTimeout(() => document.removeEventListener('mousedown', blocker, true), 500);
    }, 0);
  }, []);

  const handleLocalFileDoubleClick = (record: LocalFileInfo) => {
    if (record.isDirectory) {
      setLocalPath(record.fullPath);
      blockPhantomClick();
    } else {
      uploadFileToRemote(record.fullPath);
    }
  };

  const handleRemoteFileDoubleClick = (record: FileInfo) => {
    if (record.isDirectory) {
      const newPath = remotePath.endsWith('/') ? remotePath + record.filename : remotePath + '/' + record.filename;
      setRemotePath(newPath);
      blockPhantomClick();
    } else { downloadFileToLocal(record); }
  };

  // ===== Right-click context menu: Rename & Delete =====

  // Local file rename
  const handleRenameLocal = (record: LocalFileInfo) => {
    setRenameModal({
      visible: true,
      oldName: record.filename,
      newName: record.filename,
      isRemote: false,
      record,
    });
  };

  // Remote file rename
  const handleRenameRemote = (record: FileInfo) => {
    setRenameModal({
      visible: true,
      oldName: record.filename,
      newName: record.filename,
      isRemote: true,
      record,
    });
  };

  // Rename confirm handler (defined in component body to avoid stale closure)
  const handleRenameConfirm = async () => {
    const { newName, isRemote, record } = renameModal;
    if (!record) return;
    const trimmedName = newName.trim();
    if (!trimmedName || trimmedName === record.filename) {
      setRenameModal((s) => ({ ...s, visible: false }));
      return;
    }
    if (isRemote) {
      const oldPath = remotePath.endsWith('/') ? remotePath + record.filename : remotePath + '/' + record.filename;
      const newPath = remotePath.endsWith('/') ? remotePath + trimmedName : remotePath + '/' + trimmedName;
      try {
        await window.sshBridge.sftpRename(serverId, oldPath, newPath);
        message.success(`重命名成功: ${record.filename} -> ${trimmedName}`);
        setRenameModal((s) => ({ ...s, visible: false }));
        loadRemoteFiles();
      } catch (err: any) {
        message.error('重命名失败: ' + err.message);
      }
    } else {
      const localRecord = record as LocalFileInfo;
      const oldPath = localRecord.fullPath;
      const dir = oldPath.substring(0, oldPath.lastIndexOf(localRecord.filename));
      const newPath = dir + trimmedName;
      try {
        await window.sshBridge.localRename(oldPath, newPath);
        message.success(`重命名成功: ${localRecord.filename} -> ${trimmedName}`);
        setRenameModal((s) => ({ ...s, visible: false }));
        loadLocalFiles();
      } catch (err: any) {
        message.error('重命名失败: ' + err.message);
      }
    }
  };

  // Local file delete (with progress task)
  const handleDeleteLocal = async (record: LocalFileInfo) => {
    const taskId = generateTaskId();
    const task: TransferTask = {
      id: taskId,
      type: 'delete',
      filename: record.filename,
      sourcePath: record.fullPath,
      targetPath: '',
      status: 'transferring',
      progress: 0,
      transferred: 0,
      totalSize: 1,
      isRemote: false,
      isDirectory: record.isDirectory,
    };
    addTransferTask(task);
    try {
      await window.sshBridge.localDelete(record.fullPath, record.isDirectory);
      updateTaskStatus(taskId, 'completed');
      setTransferTasks((prev) => prev.map((t) => t.id === taskId ? { ...t, progress: 100, transferred: 1, totalSize: 1 } : t));
      loadLocalFiles();
    } catch (err: any) {
      updateTaskStatus(taskId, 'failed', err.message);
    }
  };

  // Remote file/folder delete (with progress task)
  const handleDeleteRemote = async (record: FileInfo) => {
    const taskId = generateTaskId();
    const remoteFilePath = remotePath.endsWith('/') ? remotePath + record.filename : remotePath + '/' + record.filename;
    const task: TransferTask = {
      id: taskId,
      type: 'delete',
      filename: record.filename,
      sourcePath: remoteFilePath,
      targetPath: '',
      status: 'transferring',
      progress: 0,
      transferred: 0,
      totalSize: 1,
      isRemote: true,
      isDirectory: record.isDirectory,
    };
    addTransferTask(task);
    try {
      if (record.isDirectory) {
        await window.sshBridge.sftpRemoveDir(serverId, remoteFilePath);
      } else {
        await window.sshBridge.sftpRemove(serverId, remoteFilePath);
      }
      updateTaskStatus(taskId, 'completed');
      setTransferTasks((prev) => prev.map((t) => t.id === taskId ? { ...t, progress: 100, transferred: 1, totalSize: 1 } : t));
      loadRemoteFiles();
    } catch (err: any) {
      updateTaskStatus(taskId, 'failed', err.message);
    }
  };

  // ===== Batch delete (with progress + cancel) =====
  const [batchDeleting, setBatchDeleting] = useState(false);

  const handleBatchDeleteLocal = async () => {
    const records = sortedLocalFiles.filter((f) => selectedLocalKeys.includes(f.fullPath));
    if (records.length === 0) return;
    const batchId = `batch-${Date.now()}`;
    setBatchDeleting(true);

    // Create tasks for all items
    const tasks: TransferTask[] = records.map((record) => ({
      id: generateTaskId(),
      type: 'delete' as const,
      filename: record.filename,
      sourcePath: record.fullPath,
      targetPath: '',
      status: 'pending' as const,
      progress: 0,
      transferred: 0,
      totalSize: 1,
      isRemote: false,
      isDirectory: record.isDirectory,
      batchId,
    }));
    setTransferTasks((prev) => [...tasks, ...prev]);
    setTransferQueueVisible(true);

    let success = 0;
    let failed = 0;
    for (const task of tasks) {
      // Check if batch was cancelled
      if (cancelledBatchRef.current.has(batchId)) {
        setTransferTasks((prev) => prev.map((t) =>
          t.batchId === batchId && t.status === 'pending' ? { ...t, status: 'cancelled' } : t
        ));
        break;
      }
      updateTaskStatus(task.id, 'transferring');
      try {
        await window.sshBridge.localDelete(task.sourcePath, !!task.isDirectory);
        updateTaskStatus(task.id, 'completed');
        setTransferTasks((prev) => prev.map((t) => t.id === task.id ? { ...t, progress: 100, transferred: 1, totalSize: 1 } : t));
        success++;
      } catch (err: any) {
        updateTaskStatus(task.id, 'failed', err.message);
        failed++;
      }
    }

    setBatchDeleting(false);
    setSelectedLocalKeys([]);
    cancelledBatchRef.current.delete(batchId);
    loadLocalFiles();
  };

  const handleBatchDeleteRemote = async () => {
    const records = sortedRemoteFiles.filter((f) => selectedRemoteKeys.includes(f.filename));
    if (records.length === 0) return;
    const batchId = `batch-${Date.now()}`;
    setBatchDeleting(true);

    // Create tasks for all items
    const tasks: TransferTask[] = records.map((record) => {
      const filePath = remotePath.endsWith('/') ? remotePath + record.filename : remotePath + '/' + record.filename;
      return {
        id: generateTaskId(),
        type: 'delete' as const,
        filename: record.filename,
        sourcePath: filePath,
        targetPath: '',
        status: 'pending' as const,
        progress: 0,
        transferred: 0,
        totalSize: 1,
        isRemote: true,
        isDirectory: record.isDirectory,
        batchId,
      };
    });
    setTransferTasks((prev) => [...tasks, ...prev]);
    setTransferQueueVisible(true);

    // Build concurrent delete task factories (up to 5 at a time)
    const deleteFactories = tasks.map((task) => async () => {
      if (cancelledBatchRef.current.has(batchId)) {
        updateTaskStatus(task.id, 'cancelled');
        return;
      }
      updateTaskStatus(task.id, 'transferring');
      try {
        if (task.isDirectory) {
          await window.sshBridge.sftpRemoveDir(serverId, task.sourcePath);
        } else {
          await window.sshBridge.sftpRemove(serverId, task.sourcePath);
        }
        updateTaskStatus(task.id, 'completed');
        setTransferTasks((prev) => prev.map((t) => t.id === task.id ? { ...t, progress: 100, transferred: 1, totalSize: 1 } : t));
      } catch (err: any) {
        if (cancelledBatchRef.current.has(batchId)) {
          updateTaskStatus(task.id, 'cancelled');
        } else {
          updateTaskStatus(task.id, 'failed', err.message);
        }
      }
    });

    await runConcurrent(deleteFactories, MAX_CONCURRENT_TRANSFERS);

    // Mark any remaining pending tasks as cancelled
    setTransferTasks((prev) => prev.map((t) =>
      t.batchId === batchId && t.status === 'pending' ? { ...t, status: 'cancelled' } : t
    ));

    setBatchDeleting(false);
    setSelectedRemoteKeys([]);
    cancelledBatchRef.current.delete(batchId);
    loadRemoteFiles();
  };

  // Cancel a delete batch or single delete task
  const cancelDeleteTask = (taskId: string) => {
    const task = transferTasks.find((t) => t.id === taskId);
    if (!task) return;
    if (task.batchId) {
      // Mark entire batch as cancelled
      cancelledBatchRef.current.add(task.batchId);
      setTransferTasks((prev) => prev.map((t) =>
        t.batchId === task.batchId && (t.status === 'pending' || t.status === 'transferring')
          ? { ...t, status: 'cancelled' }
          : t
      ));
    } else {
      updateTaskStatus(taskId, 'cancelled');
    }
  };

  // ===== Remote file editor =====
  const TEXT_EXTENSIONS = new Set(['txt', 'json', 'xml', 'yml', 'yaml', 'ini', 'conf', 'cfg', 'log', 'sh', 'bash', 'py', 'js', 'ts', 'jsx', 'tsx', 'css', 'html', 'htm', 'md', 'csv', 'env', 'properties', 'toml', 'sql', 'java', 'go', 'rs', 'c', 'cpp', 'h', 'hpp', 'vue', 'svelte', 'dockerfile']);

  const isTextFile = (filename: string): boolean => {
    const ext = filename.split('.').pop()?.toLowerCase() || '';
    return TEXT_EXTENSIONS.has(ext) || filename.startsWith('.') || !filename.includes('.');
  };

  const openRemoteEditor = async (record: FileInfo) => {
    const filePath = remotePath.endsWith('/') ? remotePath + record.filename : remotePath + '/' + record.filename;

    // Front-end size guard: warn before attempting to read large files
    const FILE_SIZE_WARN = 2 * 1024 * 1024; // 2 MB warning threshold
    if (record.size > FILE_SIZE_WARN) {
      const sizeMB = (record.size / 1024 / 1024).toFixed(1);
      const confirmed = await new Promise<boolean>((resolve) => {
        Modal.confirm({
          title: '文件较大',
          content: `"${record.filename}" 大小约 ${sizeMB} MB，在编辑器中打开可能会卡顿。是否继续？`,
          okText: '继续打开',
          cancelText: '取消',
          onOk: () => resolve(true),
          onCancel: () => resolve(false),
        });
      });
      if (!confirmed) return;
    }

    setEditorVisible(true);
    setEditorPath(filePath);
    setEditorFilename(record.filename);
    setEditorContent('');
    setEditorLoading(true);

    // Large file flag: skip Prism highlighting to avoid UI freeze
    const lineEstimate = record.size / 40; // rough avg 40 bytes per line
    setEditorLargeFile(lineEstimate > 3000);

    try {
      // Check cache first
      const cached = editorCacheRef.current.get(filePath);
      if (cached !== undefined) {
        setEditorContent(cached);
      } else {
        const content = await window.sshBridge.sftpReadFile(serverId, filePath);
        editorCacheRef.current.set(filePath, content);
        // Evict oldest entries if cache grows too large (keep last 10 files)
        if (editorCacheRef.current.size > 10) {
          const firstKey = editorCacheRef.current.keys().next().value;
          if (firstKey) editorCacheRef.current.delete(firstKey);
        }
        setEditorContent(content);
      }
    } catch (err: any) {
      message.error('读取文件失败: ' + err.message);
      setEditorVisible(false);
    } finally {
      setEditorLoading(false);
    }
  };

  const saveRemoteFile = async () => {
    setEditorSaving(true);
    try {
      await window.sshBridge.sftpWriteFile(serverId, editorPath, editorContent);
      // Update cache with new content
      editorCacheRef.current.set(editorPath, editorContent);
      message.success(`文件已保存: ${editorFilename}`);
      loadRemoteFiles();
    } catch (err: any) {
      message.error('保存失败: ' + err.message);
    } finally {
      setEditorSaving(false);
    }
  };

  // ===== Drag & Drop =====
  const handleLocalDragStart = (e: React.DragEvent, record: LocalFileInfo) => {
    // Multi-select drag: if dragging a selected row, include all selected
    let filesToDrag: LocalFileInfo[];
    if (selectedLocalKeys.includes(record.fullPath) && selectedLocalKeys.length > 1) {
      filesToDrag = sortedLocalFiles.filter(f => selectedLocalKeys.includes(f.fullPath));
    } else {
      filesToDrag = [record];
    }
    e.dataTransfer.setData('text/plain', JSON.stringify({ side: 'local', files: filesToDrag.map(f => ({ path: f.fullPath, isDirectory: f.isDirectory, filename: f.filename })) }));
    e.dataTransfer.effectAllowed = 'copy';
  };

  const handleRemoteDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    // 1. Try internal drag (local -> remote)
    const textData = e.dataTransfer.getData('text/plain');
    if (textData) {
      try {
        const data = JSON.parse(textData);
        if (data.side === 'local') {
          const files: { path: string; isDirectory: boolean; filename: string }[] = data.files || [{ path: data.path, isDirectory: data.isDirectory, filename: data.filename }];
          const folderTasks = files.filter((f) => f.isDirectory).map((f) => () => uploadFolderToRemote(f.path));
          const fileTasks = files.filter((f) => !f.isDirectory).map((f) => () => uploadFileToRemote(f.path));
          if (folderTasks.length > 0) await runConcurrent(folderTasks, 1);
          if (fileTasks.length > 0) await runConcurrent(fileTasks, MAX_CONCURRENT_TRANSFERS);
          loadRemoteFiles();
          return;
        }
      } catch { /* not JSON, fall through to external file handling */ }
    }

    // 2. Handle external file drop (from Finder/Desktop/etc.)
    const dtFiles = e.dataTransfer.files;
    const externalPaths: { path: string; isDirectory: boolean }[] = [];
    if (dtFiles && dtFiles.length > 0) {
      for (let i = 0; i < dtFiles.length; i++) {
        const file = dtFiles[i];
        // Electron 32+: use webUtils.getPathForFile() exposed via preload
        const filePath = window.sshBridge.getPathForFile(file);
        if (filePath) {
          // Detect directory via webkitGetAsEntry (available on items)
          const item = e.dataTransfer.items?.[i];
          const entry = item?.webkitGetAsEntry?.();
          externalPaths.push({ path: filePath, isDirectory: entry?.isDirectory ?? false });
        }
      }
    }

    if (externalPaths.length > 0) {
      const folderTasks = externalPaths.filter((f) => f.isDirectory).map((f) => () => uploadFolderToRemote(f.path));
      const fileTasks = externalPaths.filter((f) => !f.isDirectory).map((f) => () => uploadFileToRemote(f.path));
      if (folderTasks.length > 0) await runConcurrent(folderTasks, 1);
      if (fileTasks.length > 0) await runConcurrent(fileTasks, MAX_CONCURRENT_TRANSFERS);
      loadRemoteFiles();
    }
  };

  const handleRemoteDragStart = (e: React.DragEvent, record: FileInfo) => {
    // Multi-select drag
    let filesToDrag: FileInfo[];
    if (selectedRemoteKeys.includes(record.filename) && selectedRemoteKeys.length > 1) {
      filesToDrag = sortedRemoteFiles.filter(f => selectedRemoteKeys.includes(f.filename));
    } else {
      filesToDrag = [record];
    }
    e.dataTransfer.setData('text/plain', JSON.stringify({ side: 'remote', files: filesToDrag.map(f => ({ filename: f.filename, isDirectory: f.isDirectory })) }));
    e.dataTransfer.effectAllowed = 'copy';
  };

  const handleLocalDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    const textData = e.dataTransfer.getData('text/plain');
    if (!textData) return; // No external download support
    try {
      const data = JSON.parse(textData);
      if (data.side === 'remote') {
        const files: { filename: string; isDirectory: boolean }[] = data.files || [{ filename: data.filename, isDirectory: data.isDirectory }];
        const folderTasks = files.filter((f) => f.isDirectory).map((f) => () => downloadFolderToLocal({ filename: f.filename, isDirectory: true } as FileInfo));
        const fileTasks = files.filter((f) => !f.isDirectory).map((f) => () => downloadFileToLocal({ filename: f.filename, isDirectory: false } as FileInfo));
        if (folderTasks.length > 0) await runConcurrent(folderTasks, 1);
        if (fileTasks.length > 0) await runConcurrent(fileTasks, MAX_CONCURRENT_TRANSFERS);
        loadLocalFiles();
      }
    } catch { /* ignore */ }
  };

  const handleDragOver = (e: React.DragEvent) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; };
  const handleRemoteDragEnter = (e: React.DragEvent) => { e.preventDefault(); setRemoteDragOver(true); };
  const handleRemoteDragLeave = (e: React.DragEvent) => {
    // Only set false if leaving the panel (not entering a child)
    const rect = e.currentTarget.getBoundingClientRect();
    const { clientX, clientY } = e;
    if (clientX <= rect.left || clientX >= rect.right || clientY <= rect.top || clientY >= rect.bottom) {
      setRemoteDragOver(false);
    }
  };
  const handleRemoteDropEnd = (e: React.DragEvent) => { setRemoteDragOver(false); handleRemoteDrop(e); };

  // ===== Button handlers =====
  const handleUploadButton = async () => {
    const paths = await window.sshBridge.selectFile();
    if (!paths) return;
    const fileTasks = paths.map((p) => () => uploadFileToRemote(p));
    await runConcurrent(fileTasks, MAX_CONCURRENT_TRANSFERS);
    loadRemoteFiles();
  };

  const handleCreateConfirm = async () => {
    const name = createModal.name.trim();
    if (!name) return;
    const { type, side } = createModal;
    try {
      if (side === 'remote') {
        const base = remotePath.endsWith('/') ? remotePath : remotePath + '/';
        const fullPath = base + name;
        if (type === 'folder') {
          await window.sshBridge.sftpMkdir(serverId, fullPath);
          message.success('远程文件夹创建成功');
          loadRemoteFiles();
        } else {
          await window.sshBridge.sftpWriteFile(serverId, fullPath, '');
          message.success('远程文件创建成功');
          loadRemoteFiles();
        }
      } else {
        // Use path.join logic: if localPath ends with separator, just append
        const sep = localPath.includes('\\') ? '\\' : '/';
        const base = localPath.endsWith(sep) ? localPath : localPath + sep;
        const fullPath = base + name;
        console.log('[CreateLocal]', type, 'at:', fullPath);
        if (type === 'folder') {
          await window.sshBridge.localMkdir(fullPath);
          message.success('本地文件夹创建成功');
          loadLocalFiles();
        } else {
          await window.sshBridge.localCreateFile(fullPath);
          message.success('本地文件创建成功');
          loadLocalFiles();
        }
      }
      setCreateModal({ visible: false, type: 'folder', side: 'remote', name: '' });
    } catch (err: any) {
      const errMsg = err?.message || String(err);
      console.error('[CreateFail]', { type, side, name, localPath, error: errMsg });
      message.error(`创建失败: ${errMsg}`);
    }
  };

  // ===== Divider drag =====
  const handleDividerMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    isDragging.current = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    const onMouseMove = (ev: MouseEvent) => {
      if (!isDragging.current || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const ratio = (ev.clientX - rect.left) / rect.width;
      setLeftRatio(Math.max(0.2, Math.min(0.8, ratio)));
    };
    const onMouseUp = () => {
      isDragging.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  };

  // ===== Tree height divider drag =====
  const treeDragRef = useRef(false);
  const handleTreeDividerMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    treeDragRef.current = true;
    const startY = e.clientY;
    const startHeight = treeHeight;
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';

    const onMouseMove = (ev: MouseEvent) => {
      if (!treeDragRef.current) return;
      const delta = ev.clientY - startY;
      const newHeight = Math.max(120, Math.min(600, startHeight + delta));
      setTreeHeight(newHeight);
    };
    const onMouseUp = () => {
      treeDragRef.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  };

  // ===== Table sort handler =====
  const handleLocalTableChange: TableProps<LocalFileInfo>['onChange'] = (_pagination, _filters, sorter) => {
    const s = Array.isArray(sorter) ? sorter[0] : sorter;
    setLocalSort({ field: s?.field as string || '', order: s?.order || null });
  };

  const handleRemoteTableChange: TableProps<FileInfo>['onChange'] = (_pagination, _filters, sorter) => {
    const s = Array.isArray(sorter) ? sorter[0] : sorter;
    setRemoteSort({ field: s?.field as string || '', order: s?.order || null });
  };

  // ===== Sort icon =====
  const renderSortIcon = (field: string, sort: { field: string; order: 'ascend' | 'descend' | null }) => {
    if (sort.field !== field || !sort.order) return null;
    return sort.order === 'ascend' ? <CaretUpOutlined style={{ marginLeft: 4, fontSize: 10 }} /> : <CaretDownOutlined style={{ marginLeft: 4, fontSize: 10 }} />;
  };

  // ===== Table Columns =====
  const makeHeaderCell = (title: string, field: string, sort: { field: string; order: 'ascend' | 'descend' | null }) => (
    <span>{title}{renderSortIcon(field, sort)}</span>
  );

  const localColumns: TableProps<LocalFileInfo>['columns'] = [
    {
      title: makeHeaderCell('文件名', 'filename', localSort),
      dataIndex: 'filename', key: 'filename', width: localColWidths.filename,
      sorter: true, sortOrder: localSort.field === 'filename' ? localSort.order : null,
      render: (name: string, record: LocalFileInfo) => (
        <div draggable onDragStart={(e) => handleLocalDragStart(e, record)}
          style={{ cursor: record.isDirectory ? 'pointer' : 'default', display: 'flex', alignItems: 'center', gap: 6 }}>
          {record.isDirectory ? <FolderOutlined style={{ color: '#faad14' }} /> : <FileOutlined />}
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
        </div>
      ),
      onHeaderCell: () => ({
        width: localColWidths.filename,
        onResize: (w: number) => setLocalColWidths((p) => ({ ...p, filename: w })),
      } as any),
    },
    {
      title: makeHeaderCell('大小', 'size', localSort),
      dataIndex: 'size', key: 'size', width: localColWidths.size,
      sorter: true, sortOrder: localSort.field === 'size' ? localSort.order : null,
      render: (s: number, r: LocalFileInfo) => (r.isDirectory ? '-' : formatSize(s)),
      onHeaderCell: () => ({
        width: localColWidths.size,
        onResize: (w: number) => setLocalColWidths((p) => ({ ...p, size: w })),
      } as any),
    },
    {
      title: makeHeaderCell('修改时间', 'modifyTime', localSort),
      dataIndex: 'modifyTime', key: 'modifyTime', width: localColWidths.modifyTime,
      sorter: true, sortOrder: localSort.field === 'modifyTime' ? localSort.order : null,
      render: (t: number) => formatDate(t),
      onHeaderCell: () => ({
        width: localColWidths.modifyTime,
        onResize: (w: number) => setLocalColWidths((p) => ({ ...p, modifyTime: w })),
      } as any),
    },
    {
      title: '类型', dataIndex: 'isDirectory', key: 'type', width: localColWidths.type,
      render: (v: boolean) => (v ? '文件夹' : '文件'),
      onHeaderCell: () => ({
        width: localColWidths.type,
        onResize: (w: number) => setLocalColWidths((p) => ({ ...p, type: w })),
      } as any),
    },
    {
      title: '操作', key: 'actions', width: localColWidths.actions,
      render: (_: any, record: LocalFileInfo) => {
        const isParent = (record as any).isParent;
        return (
          <Space size={4}>
            {!isParent && <Tooltip title="重命名"><Button type="text" size="small" icon={<FormOutlined />} onClick={() => handleRenameLocal(record)} /></Tooltip>}
            {!isParent && <Popconfirm title={`确定删除 ${record.filename}？`} onConfirm={() => handleDeleteLocal(record)}>
              <Button type="text" size="small" danger icon={<DeleteOutlined />} />
            </Popconfirm>}
          </Space>
        );
      },
      onHeaderCell: () => ({
        width: localColWidths.actions,
        onResize: (w: number) => setLocalColWidths((p) => ({ ...p, actions: w })),
      } as any),
    },
  ];

  const remoteColumns: TableProps<FileInfo>['columns'] = [
    {
      title: makeHeaderCell('文件名', 'filename', remoteSort),
      dataIndex: 'filename', key: 'filename', width: remoteColWidths.filename,
      sorter: true, sortOrder: remoteSort.field === 'filename' ? remoteSort.order : null,
      render: (name: string, record: FileInfo) => (
        <div draggable onDragStart={(e) => handleRemoteDragStart(e, record)}
          style={{ cursor: record.isDirectory ? 'pointer' : 'default', display: 'flex', alignItems: 'center', gap: 6 }}>
          {record.isDirectory ? <FolderOutlined style={{ color: '#faad14' }} /> : <FileOutlined />}
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
        </div>
      ),
      onHeaderCell: () => ({
        width: remoteColWidths.filename,
        onResize: (w: number) => setRemoteColWidths((p) => ({ ...p, filename: w })),
      } as any),
    },
    {
      title: makeHeaderCell('大小', 'size', remoteSort),
      dataIndex: 'size', key: 'size', width: remoteColWidths.size,
      sorter: true, sortOrder: remoteSort.field === 'size' ? remoteSort.order : null,
      render: (s: number, r: FileInfo) => {
        if (!r.isDirectory) return formatSize(s);
        // Show folder size from du result
        const duSize = folderSizes[r.filename];
        if (duSize) return <span style={{ color: token.colorPrimary }}>{duSize}</span>;
        if (folderSizeLoading) return <LoadingOutlined style={{ color: token.colorTextQuaternary }} spin />;
        return '-';
      },
      onHeaderCell: () => ({
        width: remoteColWidths.size,
        onResize: (w: number) => setRemoteColWidths((p) => ({ ...p, size: w })),
      } as any),
    },
    {
      title: makeHeaderCell('修改时间', 'modifyTime', remoteSort),
      dataIndex: 'modifyTime', key: 'modifyTime', width: remoteColWidths.modifyTime,
      sorter: true, sortOrder: remoteSort.field === 'modifyTime' ? remoteSort.order : null,
      render: (t: number) => formatDate(t),
      onHeaderCell: () => ({
        width: remoteColWidths.modifyTime,
        onResize: (w: number) => setRemoteColWidths((p) => ({ ...p, modifyTime: w })),
      } as any),
    },
    {
      title: '权限', key: 'permissions', width: remoteColWidths.permissions,
      render: (_: any, record: FileInfo & { isParent?: boolean }) => {
        if (record.isParent) return '-';
        const { permissions } = parseLongname(record.longname);
        return <code style={{ fontSize: 11, color: '#a0a0a0' }}>{permissions}</code>;
      },
      onHeaderCell: () => ({
        width: remoteColWidths.permissions,
        onResize: (w: number) => setRemoteColWidths((p) => ({ ...p, permissions: w })),
      } as any),
    },
    {
      title: '所有者/组', key: 'ownerGroup', width: remoteColWidths.ownerGroup,
      render: (_: any, record: FileInfo & { isParent?: boolean }) => {
        if (record.isParent) return '-';
        const { ownerGroup } = parseLongname(record.longname);
        return <span style={{ fontSize: 12 }}>{ownerGroup}</span>;
      },
      onHeaderCell: () => ({
        width: remoteColWidths.ownerGroup,
        onResize: (w: number) => setRemoteColWidths((p) => ({ ...p, ownerGroup: w })),
      } as any),
    },
    {
      title: '操作', key: 'actions', width: remoteColWidths.actions,
      render: (_: any, record: FileInfo & { isParent?: boolean }) => {
        if (record.isParent) return null;
        return (
          <Space size={4}>
            {!record.isDirectory && isTextFile(record.filename) && (
              <Tooltip title="编辑"><Button type="text" size="small" icon={<EditOutlined />} onClick={() => openRemoteEditor(record)} /></Tooltip>
            )}
            <Tooltip title="重命名"><Button type="text" size="small" icon={<FormOutlined />} onClick={() => handleRenameRemote(record)} /></Tooltip>
            {!record.isDirectory && (
              <Tooltip title="下载"><Button type="text" size="small" icon={<DownloadOutlined />} onClick={() => downloadFileToLocal(record)} /></Tooltip>
            )}
            {record.isDirectory && (
              <Tooltip title="下载文件夹"><Button type="text" size="small" icon={<DownloadOutlined />} onClick={() => downloadFolderToLocal(record)} /></Tooltip>
            )}
            <Tooltip title="权限设置">
              <Button
                type="text"
                size="small"
                icon={<LockOutlined />}
                onClick={() => {
                  const filePath = remotePath.endsWith('/') ? remotePath + record.filename : remotePath + '/' + record.filename;
                  setPermissionModal({ visible: true, filename: record.filename, remotePath: filePath });
                }}
              />
            </Tooltip>
            <Popconfirm title={`确定删除 ${record.filename}？`} onConfirm={() => handleDeleteRemote(record)}>
              <Button type="text" size="small" danger icon={<DeleteOutlined />} />
            </Popconfirm>
          </Space>
        );
      },
      onHeaderCell: () => ({
        width: remoteColWidths.actions,
        onResize: (w: number) => setRemoteColWidths((p) => ({ ...p, actions: w })),
      } as any),
    },
  ];

  // Resizable components
  const resizableComponents = {
    header: { cell: ResizableHeaderCell },
  };

  // ===== Render =====
  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      {/* Transfer Queue Panel */}
      {transferTasks.length > 0 && (
        <TransferQueue
          tasks={transferTasks}
          visible={transferQueueVisible}
          onToggleVisible={() => setTransferQueueVisible(!transferQueueVisible)}
          onCancelTransfer={cancelTransferTask}
          onCancelDelete={cancelDeleteTask}
          onRetry={retryTransferTask}
          onClearAll={() => { setTransferTasks([]); setTransferQueueVisible(false); }}
        />
      )}

      <div ref={containerRef} style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
        {/* ===== LOCAL PANEL ===== */}
        <div style={{ width: `${leftRatio * 100}%`, display: 'flex', flexDirection: 'column', minWidth: 0 }}
          onDrop={handleLocalDrop} onDragOver={handleDragOver}>
          <div style={{ padding: '6px 8px', borderBottom: `1px solid ${token.colorBorderSecondary}`, background: token.colorBgLayout }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
              <Text strong style={{ fontSize: 13, whiteSpace: 'nowrap' }}>本地文件</Text>
              <Tooltip title="上级目录"><Button size="small" icon={<ArrowLeftOutlined />} onClick={navigateLocalUp} /></Tooltip>
              <Tooltip title="刷新"><Button size="small" icon={<ReloadOutlined />} onClick={loadLocalFiles} /></Tooltip>
              <Tooltip title="新建文件夹"><Button size="small" icon={<FolderOutlined />} onClick={() => setCreateModal({ visible: true, type: 'folder', side: 'local', name: '' })} /></Tooltip>
              <Tooltip title="新建文件"><Button size="small" icon={<FileOutlined />} onClick={() => setCreateModal({ visible: true, type: 'file', side: 'local', name: '' })} /></Tooltip>
              {selectedLocalKeys.length > 0 && (
                <Popconfirm title={`确定删除选中的 ${selectedLocalKeys.length} 个文件/文件夹？`} onConfirm={handleBatchDeleteLocal} disabled={batchDeleting}>
                  <Button size="small" danger icon={<DeleteOutlined />} loading={batchDeleting}>
                    删除({selectedLocalKeys.length})
                  </Button>
                </Popconfirm>
              )}
              <div style={{ flex: 1 }} />
              <Text type="secondary" style={{ fontSize: 11 }}>拖拽到右侧上传 | 双击上传</Text>
            </div>
            <AutoComplete
              size="small"
              value={localInputPath}
              style={{ width: '100%' }}
              options={localAutoOptions}
              onChange={onLocalInputChange}
              onSelect={(val: string) => {
                setLocalInputPath(val);
                setLocalPath(val);
                setLocalAutoOptions([]);
              }}
              onKeyDown={handleLocalPathInput}
              placeholder="输入本地路径，按回车跳转"
            >
              <Input size="small" prefix={<HomeOutlined />} />
            </AutoComplete>
            <Input
              size="small"
              allowClear
              placeholder="过滤当前目录文件..."
              prefix={<SearchOutlined style={{ color: '#8c8c8c' }} />}
              value={localSearch}
              onChange={(e) => setLocalSearch(e.target.value)}
              style={{ marginTop: 4 }}
            />
          </div>
          <div style={{ height: treeHeight, overflow: 'auto', padding: '4px 0' }}>
            {localTreeData.length > 0 ? (
              <Tree showIcon treeData={localTreeData} expandedKeys={localExpandedKeys as string[]}
                onExpand={(keys) => setLocalExpandedKeys(keys)} loadData={onLoadLocalTree as any}
                onSelect={(keys) => {
                  if (keys.length) {
                    const key = keys[0] as string;
                    setLocalPath(key);
                    // Also expand the selected folder node
                    setLocalExpandedKeys((prev) => {
                      if (prev.includes(key)) return prev;
                      return [...prev, key];
                    });
                  }
                }}
                selectedKeys={[localPath]} style={{ fontSize: 12 }} />
            ) : <div style={{ padding: 8 }}><Spin size="small" /> 加载目录树...</div>}
          </div>
          {/* Draggable tree/file divider */}
          <div onMouseDown={handleTreeDividerMouseDown}
            style={{ height: 4, cursor: 'row-resize', background: token.colorSplit, flexShrink: 0, zIndex: 10, transition: 'background 0.2s' }}
            onMouseEnter={(e) => (e.currentTarget.style.background = token.colorPrimary)}
            onMouseLeave={(e) => (e.currentTarget.style.background = token.colorSplit)} />
          <div ref={localTableWrapRef} style={{ flex: 1, overflow: 'auto' }}>
            <Table
              components={resizableComponents}
              dataSource={localFilesWithParent}
              columns={localColumns}
              rowKey={(r: any) => r.isParent ? '__parent__' : r.fullPath}
              size="small"
              pagination={false}
              loading={localLoading}
              scroll={{ x: '100%', y: tableScrollY }}
              onChange={handleLocalTableChange}
              virtual={localFilesWithParent.length > 200}
              rowSelection={{
                selectedRowKeys: selectedLocalKeys,
                onChange: (keys) => setSelectedLocalKeys(keys as React.Key[]),
                getCheckboxProps: (record: any) => ({ disabled: record.isParent }),
                columnWidth: 36,
              }}
              onRow={(record: any) => ({
                onDoubleClick: () => {
                  if (record.isParent) {
                    navigateLocalUp();
                    blockPhantomClick();
                  } else {
                    handleLocalFileDoubleClick(record);
                  }
                },
                draggable: !record.isParent,
                onDragStart: (e: any) => { if (!record.isParent) handleLocalDragStart(e, record); },
              })}
            />
          </div>
        </div>

        {/* ===== DRAGGABLE DIVIDER ===== */}
        <div onMouseDown={handleDividerMouseDown}
          style={{ width: 6, cursor: 'col-resize', background: token.colorSplit, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, zIndex: 10, transition: 'background 0.2s' }}
          onMouseEnter={(e) => (e.currentTarget.style.background = token.colorPrimary)}
          onMouseLeave={(e) => (e.currentTarget.style.background = token.colorSplit)}>
          <div style={{ width: 2, height: 30, background: token.colorTextQuaternary, borderRadius: 1 }} />
        </div>

        {/* ===== REMOTE PANEL ===== */}
        <div
          style={{
            width: `${(1 - leftRatio) * 100}%`,
            display: 'flex',
            flexDirection: 'column',
            minWidth: 0,
            position: 'relative',
            transition: 'box-shadow 0.2s',
            ...(remoteDragOver ? { boxShadow: `inset 0 0 0 2px ${token.colorPrimary}` } : {}),
          }}
          onDrop={handleRemoteDropEnd}
          onDragOver={handleDragOver}
          onDragEnter={handleRemoteDragEnter}
          onDragLeave={handleRemoteDragLeave}
        >
          {remoteDragOver && (
            <div style={{
              position: 'absolute', inset: 0, zIndex: 100,
              background: `${token.colorPrimary}15`,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              pointerEvents: 'none',
            }}>
              <div style={{
                padding: '12px 24px', borderRadius: 8,
                background: token.colorBgContainer, border: `2px dashed ${token.colorPrimary}`,
                color: token.colorPrimary, fontWeight: 600, fontSize: 14,
              }}>
                松开以上传文件/文件夹
              </div>
            </div>
          )}
          <div style={{ padding: '6px 8px', borderBottom: `1px solid ${token.colorBorderSecondary}`, background: token.colorBgLayout }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
              <Text strong style={{ fontSize: 13, whiteSpace: 'nowrap' }}>远程文件</Text>
              <Tooltip title="上级目录"><Button size="small" icon={<ArrowLeftOutlined />} onClick={navigateRemoteUp} /></Tooltip>
              <Tooltip title="刷新"><Button size="small" icon={<ReloadOutlined />} onClick={loadRemoteFiles} /></Tooltip>
              <Tooltip title="上传文件"><Button size="small" type="primary" icon={<UploadOutlined />} onClick={handleUploadButton} /></Tooltip>
              <Tooltip title="新建文件夹"><Button size="small" icon={<FolderOutlined />} onClick={() => setCreateModal({ visible: true, type: 'folder', side: 'remote', name: '' })} /></Tooltip>
              <Tooltip title="新建文件"><Button size="small" icon={<FileOutlined />} onClick={() => setCreateModal({ visible: true, type: 'file', side: 'remote', name: '' })} /></Tooltip>
              {selectedRemoteKeys.length > 0 && (
                <Popconfirm title={`确定删除选中的 ${selectedRemoteKeys.length} 个文件/文件夹？`} onConfirm={handleBatchDeleteRemote} disabled={batchDeleting}>
                  <Button size="small" danger icon={<DeleteOutlined />} loading={batchDeleting}>
                    删除({selectedRemoteKeys.length})
                  </Button>
                </Popconfirm>
              )}
              <div style={{ flex: 1 }} />
              <Text type="secondary" style={{ fontSize: 11 }}>拖拽到左侧下载 | 双击下载</Text>
            </div>
            <AutoComplete
              size="small"
              value={remoteInputPath}
              style={{ width: '100%' }}
              options={remoteAutoOptions}
              onChange={onRemoteInputChange}
              onSelect={(val: string) => {
                setRemoteInputPath(val);
                setRemotePath(val);
                setRemoteAutoOptions([]);
              }}
              onKeyDown={handleRemotePathInput}
              placeholder="输入远程路径，按回车跳转"
            >
              <Input size="small" prefix={<HomeOutlined />} />
            </AutoComplete>
            <Input
              size="small"
              allowClear
              placeholder="过滤当前目录文件..."
              prefix={<SearchOutlined style={{ color: '#8c8c8c' }} />}
              value={remoteSearch}
              onChange={(e) => setRemoteSearch(e.target.value)}
              style={{ marginTop: 4 }}
            />
          </div>
          <div style={{ height: treeHeight, overflow: 'auto', padding: '4px 0' }}>
            {remoteTreeData.length > 0 ? (
              <Tree showIcon treeData={remoteTreeData} expandedKeys={remoteExpandedKeys as string[]}
                onExpand={(keys) => setRemoteExpandedKeys(keys)} loadData={onLoadRemoteTree as any}
                onSelect={(keys) => {
                  if (keys.length) {
                    const key = keys[0] as string;
                    setRemotePath(key);
                    // Also expand the selected folder node
                    setRemoteExpandedKeys((prev) => {
                      if (prev.includes(key)) return prev;
                      return [...prev, key];
                    });
                  }
                }}
                selectedKeys={[remotePath]} style={{ fontSize: 12 }} />
            ) : <div style={{ padding: 8 }}><Spin size="small" /> 加载目录树...</div>}
          </div>
          {/* Draggable tree/file divider */}
          <div onMouseDown={handleTreeDividerMouseDown}
            style={{ height: 4, cursor: 'row-resize', background: token.colorSplit, flexShrink: 0, zIndex: 10, transition: 'background 0.2s' }}
            onMouseEnter={(e) => (e.currentTarget.style.background = token.colorPrimary)}
            onMouseLeave={(e) => (e.currentTarget.style.background = token.colorSplit)} />
          <div ref={remoteTableWrapRef} style={{ flex: 1, overflow: 'auto' }}>
            <Table
              components={resizableComponents}
              dataSource={remoteFilesWithParent}
              columns={remoteColumns}
              rowKey={(r: any) => r.isParent ? '__parent__' : r.filename}
              size="small"
              pagination={false}
              loading={remoteLoading}
              scroll={{ x: '100%', y: tableScrollY }}
              onChange={handleRemoteTableChange}
              virtual={remoteFilesWithParent.length > 200}
              rowSelection={{
                selectedRowKeys: selectedRemoteKeys,
                onChange: (keys) => setSelectedRemoteKeys(keys as React.Key[]),
                getCheckboxProps: (record: any) => ({ disabled: record.isParent }),
                columnWidth: 36,
              }}
              onRow={(record: any) => ({
                onDoubleClick: () => {
                  if (record.isParent) {
                    navigateRemoteUp();
                    blockPhantomClick();
                  } else {
                    handleRemoteFileDoubleClick(record);
                  }
                },
                draggable: !record.isParent,
                onDragStart: (e: any) => { if (!record.isParent) handleRemoteDragStart(e, record); },
              })}
            />
          </div>
        </div>
      </div>

      <Modal
        title={
          createModal.type === 'folder'
            ? (createModal.side === 'local' ? '新建本地文件夹' : '新建远程文件夹')
            : (createModal.side === 'local' ? '新建本地文件' : '新建远程文件')
        }
        open={createModal.visible}
        onOk={handleCreateConfirm}
        onCancel={() => setCreateModal({ visible: false, type: 'folder', side: 'remote', name: '' })}
      >
        <Input
          placeholder={createModal.type === 'folder' ? '请输入文件夹名称' : '请输入文件名称（如 readme.txt）'}
          value={createModal.name}
          onChange={(e) => setCreateModal((prev) => ({ ...prev, name: e.target.value }))}
          onPressEnter={handleCreateConfirm}
          autoFocus
        />
      </Modal>

      {/* Duplicate file modal */}
      <DuplicateFileModal
        state={duplicateModal}
        onClose={() => setDuplicateModal((s) => ({ ...s, visible: false }))}
      />

      {/* Permission modal (chmod/chown) */}
      <PermissionModal
        state={permissionModal}
        serverId={serverId}
        onClose={() => setPermissionModal((s) => ({ ...s, visible: false }))}
        onUpdated={loadRemoteFiles}
      />

      {/* Rename modal */}
      <Modal
        title="重命名"
        open={renameModal.visible}
        onOk={handleRenameConfirm}
        onCancel={() => setRenameModal((s) => ({ ...s, visible: false }))}
      >
        <Input
          value={renameModal.newName}
          onChange={(e) => setRenameModal((s) => ({ ...s, newName: e.target.value }))}
          onPressEnter={handleRenameConfirm}
          placeholder="输入新名称"
        />
      </Modal>

      {/* File editor modal */}
      <Modal
        title={`编辑: ${editorFilename}`}
        open={editorVisible}
        onCancel={() => setEditorVisible(false)}
        footer={
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {editorLoading ? '加载中...' : 'Ctrl+S 快捷保存'}
            </Text>
            <Space>
              <Button onClick={() => setEditorVisible(false)}>关闭</Button>
              <Button type="primary" loading={editorSaving} onClick={saveRemoteFile}>
                保存
              </Button>
            </Space>
          </div>
        }
        width="80%"
        style={{ top: 20 }}
      >
        <div style={{ background: '#1e1e2e', borderRadius: 6, overflow: 'hidden', height: '70vh' }}>
          <CodeEditor
            value={editorContent}
            onChange={setEditorContent}
            language={editorFilename}
            readOnly={editorLoading}
            skipHighlight={editorLargeFile}
            fillParent
            placeholder={editorLoading ? '加载中...' : '在此输入内容...'}
            onKeyDown={(e) => {
              // Ctrl+S / Cmd+S to save
              if ((e.ctrlKey || e.metaKey) && e.key === 's') {
                e.preventDefault();
                saveRemoteFile();
              }
            }}
          />
        </div>
      </Modal>
    </div>
  );
};

export default FileExplorer;
