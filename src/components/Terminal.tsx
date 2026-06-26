import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Terminal as XTerm } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Button, Space, Input, Tooltip, Dropdown, message, Modal, List, Typography } from 'antd';
import type { MenuProps } from 'antd';
import {
  PlayCircleOutlined,
  CopyOutlined,
  SnippetsOutlined,
  ClearOutlined,
  PlusOutlined,
  DeleteOutlined,
  EditOutlined,
  CodeOutlined,
  EyeOutlined,
  FileTextOutlined,
  PushpinOutlined,
  PushpinFilled,
  ReloadOutlined,
} from '@ant-design/icons';
import 'xterm/css/xterm.css';

interface TerminalProps {
  tabId: string;
  serverId: string;
}

// Default preset commands (shared)
const DEFAULT_PRESET_COMMANDS = [
  { label: 'ls -la', cmd: 'ls -la' },
  { label: 'pwd', cmd: 'pwd' },
  { label: 'top', cmd: 'top' },
  { label: 'df -h', cmd: 'df -h' },
  { label: 'free -m', cmd: 'free -m' },
  { label: 'ps aux', cmd: 'ps aux' },
  { label: 'netstat -tlnp', cmd: 'netstat -tlnp' },
  { label: 'uname -a', cmd: 'uname -a' },
  { label: 'uptime', cmd: 'uptime' },
  { label: 'whoami', cmd: 'whoami' },
  { label: 'cat /etc/os-release', cmd: 'cat /etc/os-release' },
  { label: 'systemctl status', cmd: 'systemctl status' },
];

// Named multi-line command type
interface NamedCommand {
  name: string;
  content: string;
}

// localStorage helpers for per-server preset commands
const STORAGE_KEY = (serverId: string) => `terminal_presets_${serverId}`;
const MULTILINE_KEY = (serverId: string) => `terminal_multiline_${serverId}`;

const loadServerPresets = (serverId: string): string[] => {
  try {
    const data = localStorage.getItem(STORAGE_KEY(serverId));
    return data ? JSON.parse(data) : [];
  } catch { return []; }
};

const saveServerPresets = (serverId: string, cmds: string[]) => {
  localStorage.setItem(STORAGE_KEY(serverId), JSON.stringify(cmds));
};

const loadMultiLineCmds = (serverId: string): NamedCommand[] => {
  try {
    const data = localStorage.getItem(MULTILINE_KEY(serverId));
    return data ? JSON.parse(data) : [];
  } catch { return []; }
};

const saveMultiLineCmds = (serverId: string, cmds: NamedCommand[]) => {
  localStorage.setItem(MULTILINE_KEY(serverId), JSON.stringify(cmds));
};

// Server notes helpers
const NOTES_KEY = (serverId: string) => `server_notes_${serverId}`;

const loadServerNotes = (serverId: string): string => {
  try {
    return localStorage.getItem(NOTES_KEY(serverId)) || '';
  } catch { return ''; }
};

const saveServerNotes = (serverId: string, content: string) => {
  localStorage.setItem(NOTES_KEY(serverId), content);
};

const Terminal: React.FC<TerminalProps> = ({ tabId, serverId }) => {
  const terminalRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<XTerm | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const shellOpenRef = useRef(false);
  const [shellClosed, setShellClosed] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const reconnectFnRef = useRef<(() => void) | null>(null);
  const [customCmd, setCustomCmd] = useState('');
  const [customCmds, setCustomCmds] = useState<string[]>([]);

  // Multi-line commands state
  const [multiLineCmds, setMultiLineCmds] = useState<NamedCommand[]>([]);
  const [cmdEditorVisible, setCmdEditorVisible] = useState(false);
  const [cmdEditorMode, setCmdEditorMode] = useState<'add' | 'edit' | 'view'>('add');
  const [cmdEditorIndex, setCmdEditorIndex] = useState(-1);
  const [cmdEditorName, setCmdEditorName] = useState('');
  const [cmdEditorContent, setCmdEditorContent] = useState('');

  // Server notes state
  const [notesVisible, setNotesVisible] = useState(true);
  const [notesPinned, setNotesPinned] = useState(false);
  const [notesContent, setNotesContent] = useState('');
  const [notesWidth, setNotesWidth] = useState(380);
  const [notesHeight, setNotesHeight] = useState(400);
  const notesSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Load per-server presets and notes on mount / serverId change
  useEffect(() => {
    setCustomCmds(loadServerPresets(serverId));
    setMultiLineCmds(loadMultiLineCmds(serverId));
    setNotesContent(loadServerNotes(serverId));
  }, [serverId]);

  // Persist custom commands
  const persistCmds = useCallback((cmds: string[]) => {
    setCustomCmds(cmds);
    saveServerPresets(serverId, cmds);
  }, [serverId]);

  // Execute command in terminal
  const executeCommand = (cmd: string) => {
    if (!xtermRef.current || !shellOpenRef.current) return;
    // Send the command to shell; the shell will echo it back naturally
    window.sshBridge.shellInput(tabId, cmd + '\r');
  };

  // Reconnect shell after disconnect
  const reconnectShell = async () => {
    if (!xtermRef.current || !fitAddonRef.current || reconnecting) return;
    setReconnecting(true);
    const term = xtermRef.current;
    term.writeln('\r\n\x1b[36m[正在重连...]\x1b[0m');
    try {
      const { cols, rows } = term;
      await window.sshBridge.openShell(tabId, serverId, cols, rows);
      shellOpenRef.current = true;
      setShellClosed(false);
      term.writeln('\x1b[32m[重连成功]\x1b[0m\r\n');
    } catch (err: any) {
      term.writeln(`\x1b[31m[重连失败: ${err.message}]\x1b[0m`);
    } finally {
      setReconnecting(false);
    }
  };

  // Keep ref in sync so useEffect's onData can trigger reconnect
  reconnectFnRef.current = reconnectShell;

  // Copy selection to clipboard
  const copySelection = () => {
    if (!xtermRef.current) return;
    const selection = xtermRef.current.getSelection();
    if (selection) {
      navigator.clipboard.writeText(selection);
    }
  };

  // Paste from clipboard
  const pasteFromClipboard = async () => {
    if (!xtermRef.current || !shellOpenRef.current) return;
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        window.sshBridge.shellInput(tabId, text);
      }
    } catch {
      // Clipboard access denied
    }
  };

  // Clear terminal
  const clearTerminal = () => {
    if (!xtermRef.current) return;
    xtermRef.current.clear();
  };

  // Add custom command
  const addCustomCommand = () => {
    const cmd = customCmd.trim();
    if (cmd && !customCmds.includes(cmd)) {
      persistCmds([...customCmds, cmd]);
    }
    setCustomCmd('');
  };

  // Delete custom command
  const deleteCustomCommand = (idx: number) => {
    const newCmds = customCmds.filter((_, i) => i !== idx);
    persistCmds(newCmds);
    message.success('命令已删除');
  };

  // ===== Multi-line command management =====
  const persistMultiLineCmds = useCallback((cmds: NamedCommand[]) => {
    setMultiLineCmds(cmds);
    saveMultiLineCmds(serverId, cmds);
  }, [serverId]);

  // Notes auto-save with debounce
  const handleNotesChange = useCallback((value: string) => {
    setNotesContent(value);
    if (notesSaveTimerRef.current) clearTimeout(notesSaveTimerRef.current);
    notesSaveTimerRef.current = setTimeout(() => {
      saveServerNotes(serverId, value);
    }, 500);
  }, [serverId]);

  // Cleanup save timer on unmount
  useEffect(() => {
    return () => {
      if (notesSaveTimerRef.current) {
        clearTimeout(notesSaveTimerRef.current);
        saveServerNotes(serverId, notesContent);
      }
    };
  }, [serverId, notesContent]);

  const openAddCmdEditor = () => {
    setCmdEditorMode('add');
    setCmdEditorIndex(-1);
    setCmdEditorName('');
    setCmdEditorContent('');
    setCmdEditorVisible(true);
  };

  const openEditCmdEditor = (idx: number) => {
    const cmd = multiLineCmds[idx];
    setCmdEditorMode('edit');
    setCmdEditorIndex(idx);
    setCmdEditorName(cmd.name);
    setCmdEditorContent(cmd.content);
    setCmdEditorVisible(true);
  };

  const openViewCmdEditor = (idx: number) => {
    const cmd = multiLineCmds[idx];
    setCmdEditorMode('view');
    setCmdEditorIndex(idx);
    setCmdEditorName(cmd.name);
    setCmdEditorContent(cmd.content);
    setCmdEditorVisible(true);
  };

  const saveCmdEditor = () => {
    const name = cmdEditorName.trim();
    const content = cmdEditorContent.trim();
    if (!name) { message.warning('请输入命令名称'); return; }
    if (!content) { message.warning('请输入命令内容'); return; }
    if (cmdEditorMode === 'add') {
      persistMultiLineCmds([...multiLineCmds, { name, content }]);
      message.success('命令已添加');
    } else if (cmdEditorMode === 'edit') {
      const newCmds = [...multiLineCmds];
      newCmds[cmdEditorIndex] = { name, content };
      persistMultiLineCmds(newCmds);
      message.success('命令已更新');
    }
    setCmdEditorVisible(false);
  };

  const deleteMultiLineCmd = (idx: number) => {
    const newCmds = multiLineCmds.filter((_, i) => i !== idx);
    persistMultiLineCmds(newCmds);
    message.success('命令已删除');
  };

  // Execute multi-line command: send each line with delay to avoid interleaving
  const executeMultiLineCmd = async (cmd: NamedCommand) => {
    if (!xtermRef.current || !shellOpenRef.current) return;
    const lines = cmd.content.split('\n').filter((l) => l.trim());
    for (let i = 0; i < lines.length; i++) {
      window.sshBridge.shellInput(tabId, lines[i].trim() + '\r');
      // Wait for shell to process each line before sending the next
      if (i < lines.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    }
  };

  // Preset menu items
  const presetMenuItems: MenuProps['items'] = [
    ...DEFAULT_PRESET_COMMANDS.map((p, i) => ({ key: `preset-${i}`, label: p.label })),
    ...(customCmds.length > 0 ? [{ type: 'divider' as const }] : []),
    ...customCmds.map((cmd, i) => ({
      key: `custom-${i}`,
      label: (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, width: '100%' }}>
          <span style={{ flex: 1 }}>{cmd}</span>
          <DeleteOutlined
            style={{ color: '#ff4d4f', fontSize: 12 }}
            onClick={(e) => {
              e.stopPropagation();
              deleteCustomCommand(i);
            }}
          />
        </span>
      ),
    })),
    ...(multiLineCmds.length > 0 ? [{ type: 'divider' as const }] : []),
    ...multiLineCmds.map((cmd, i) => ({
      key: `multi-${i}`,
      label: (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, width: '100%' }}>
          <CodeOutlined style={{ fontSize: 11, color: '#1890ff' }} />
          <span style={{ flex: 1 }}>{cmd.name}</span>
          <EyeOutlined
            style={{ fontSize: 11, color: '#8c8c8c' }}
            onClick={(e) => { e.stopPropagation(); openViewCmdEditor(i); }}
          />
          <EditOutlined
            style={{ fontSize: 11, color: '#1890ff' }}
            onClick={(e) => { e.stopPropagation(); openEditCmdEditor(i); }}
          />
          <DeleteOutlined
            style={{ color: '#ff4d4f', fontSize: 11 }}
            onClick={(e) => {
              e.stopPropagation();
              deleteMultiLineCmd(i);
            }}
          />
        </span>
      ),
    })),
  ];

  useEffect(() => {
    if (!terminalRef.current) return;

    const term = new XTerm({
      cursorBlink: true,
      fontSize: 14,
      fontFamily: 'Menlo, Monaco, "Courier New", monospace',
      scrollback: 5000, // Limit scrollback to prevent memory bloat on large output
      theme: {
        background: '#1e1e1e',
        foreground: '#d4d4d4',
        cursor: '#d4d4d4',
        selectionBackground: '#264f78',
      },
    });

    const fitAddon = new FitAddon();
    const webLinksAddon = new WebLinksAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(webLinksAddon);
    term.open(terminalRef.current);

    // Fit FIRST to get correct dimensions before opening shell
    try { fitAddon.fit(); } catch (e) { /* ignore */ }

    xtermRef.current = term;
    fitAddonRef.current = fitAddon;

    // Track last sent dimensions to avoid redundant resize calls
    let lastCols = term.cols;
    let lastRows = term.rows;

    // Open shell AFTER fit, so correct cols/rows are sent
    const openShellInternal = async () => {
      try {
        const { cols, rows } = term;
        await window.sshBridge.openShell(tabId, serverId, cols, rows);
        shellOpenRef.current = true;
        setShellClosed(false);
        lastCols = cols;
        lastRows = rows;
      } catch (err) {
        term.writeln(`\r\nFailed to open shell: ${err}`);
      }
    };

    openShellInternal();

    // Output buffer with batching: collect rapid data chunks and flush in a single
    // rAF to avoid excessive reflows when commands produce large output (e.g. cat).
    let outputBuffer = '';
    let flushScheduled = false;
    const flushOutput = () => {
      flushScheduled = false;
      if (outputBuffer) {
        term.write(outputBuffer);
        outputBuffer = '';
      }
    };

    // Listen for shell data
    const unsubData = window.sshBridge.onShellData((data) => {
      if (data.tabId === tabId) {
        outputBuffer += data.data;
        if (!flushScheduled) {
          flushScheduled = true;
          requestAnimationFrame(flushOutput);
        }
      }
    });

    const unsubClose = window.sshBridge.onShellClose((data) => {
      if (data.tabId === tabId) {
        term.writeln('\r\n\x1b[33m[Shell closed — 点击右上角"重连"按钮恢复]\x1b[0m');
        shellOpenRef.current = false;
        setShellClosed(true);
      }
    });

    // Send input to shell; auto-reconnect if shell was closed
    term.onData((data) => {
      if (shellOpenRef.current) {
        window.sshBridge.shellInput(tabId, data);
      } else if (data === '\r') {
        // User pressed Enter on a closed shell — auto-reconnect
        reconnectFnRef.current?.();
      }
    });

    // Handle copy/paste: Cmd+C/Cmd+V on macOS, Ctrl+Shift+C/V or Ctrl+C(with selection)/Ctrl+V on Windows/Linux
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true;

      const isMac = navigator.userAgent.includes('Mac');
      const modKey = isMac ? event.metaKey : event.ctrlKey;

      // Copy: Cmd+C (macOS) / Ctrl+Shift+C or Ctrl+C with selection (Win/Linux)
      if (modKey && (event.key === 'c' || event.key === 'C')) {
        const shouldCopy = isMac
          ? !!term.getSelection()
          : (event.shiftKey || !!term.getSelection());
        if (shouldCopy) {
          copySelection();
          return false;
        }
      }

      // Paste: Cmd+V (macOS) / Ctrl+Shift+V or Ctrl+V (Win/Linux)
      if (modKey && (event.key === 'v' || event.key === 'V')) {
        pasteFromClipboard();
        return false;
      }

      return true;
    });

    // Debounce resize to prevent rapid resize calls confusing the shell
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const debouncedResize = (cols: number, rows: number) => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (shellOpenRef.current && (cols !== lastCols || rows !== lastRows)) {
          lastCols = cols;
          lastRows = rows;
          window.sshBridge.resizeShell(tabId, cols, rows);
        }
      }, 150);
    };

    // Handle resize
    term.onResize(({ cols, rows }) => {
      debouncedResize(cols, rows);
    });

    // Resize observer with debounced fit
    let fitTimer: ReturnType<typeof setTimeout> | null = null;
    const resizeObserver = new ResizeObserver(() => {
      if (fitTimer) clearTimeout(fitTimer);
      fitTimer = setTimeout(() => {
        if (fitAddonRef.current) {
          try {
            fitAddonRef.current.fit();
          } catch (e) {
            // ignore
          }
        }
      }, 100);
    });
    resizeObserver.observe(terminalRef.current);

    return () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      if (fitTimer) clearTimeout(fitTimer);
      resizeObserver.disconnect();
      // Flush any remaining buffered output before disposing
      if (flushScheduled) flushOutput();
      unsubData();
      unsubClose();
      if (shellOpenRef.current) {
        window.sshBridge.closeShell(tabId);
      }
      term.dispose();
    };
  }, [tabId, serverId]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', position: 'relative' }}>
      {/* Toolbar */}
      <div style={{
        padding: '4px 8px',
        background: '#2d2d2d',
        borderBottom: '1px solid #404040',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        flexWrap: 'wrap',
      }}>
        <Dropdown
          menu={{
            items: presetMenuItems,
            onClick: ({ key }) => {
              if (key.startsWith('preset-')) {
                const idx = parseInt(key.split('-')[1]);
                executeCommand(DEFAULT_PRESET_COMMANDS[idx].cmd);
              } else if (key.startsWith('custom-')) {
                const idx = parseInt(key.split('-')[1]);
                executeCommand(customCmds[idx]);
              } else if (key.startsWith('multi-')) {
                const idx = parseInt(key.split('-')[1]);
                executeMultiLineCmd(multiLineCmds[idx]);
              }
            },
          }}
          trigger={['click']}
        >
          <Button size="small" icon={<PlayCircleOutlined />} style={{ color: '#d4d4d4', background: '#404040', border: 'none' }}>
            预设命令
          </Button>
        </Dropdown>

        <Space.Compact>
          <Input
            size="small"
            placeholder="输入命令后回车执行"
            value={customCmd}
            onChange={(e) => setCustomCmd(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                const cmd = customCmd.trim();
                if (cmd) {
                  executeCommand(cmd);
                  if (!customCmds.includes(cmd)) {
                    persistCmds([...customCmds, cmd]);
                  }
                  setCustomCmd('');
                }
              }
            }}
            style={{ width: 200, background: '#404040', color: '#d4d4d4', border: 'none' }}
          />
          <Tooltip title="执行并保存">
            <Button size="small" icon={<PlusOutlined />} onClick={addCustomCommand}
              style={{ background: '#404040', color: '#d4d4d4', border: 'none' }} />
          </Tooltip>
        </Space.Compact>

        <Tooltip title="添加多行命令">
          <Button size="small" icon={<CodeOutlined />} onClick={openAddCmdEditor}
            style={{ color: '#d4d4d4', background: '#404040', border: 'none' }} />
        </Tooltip>

        <Tooltip title="服务器笔记">
          <Button size="small"
            icon={<FileTextOutlined />}
            onClick={() => setNotesVisible(!notesVisible)}
            style={{
              color: notesContent ? '#faad14' : '#d4d4d4',
              background: notesVisible ? '#505050' : '#404040',
              border: notesVisible ? '1px solid #faad14' : 'none',
            }}
          />
        </Tooltip>

        <div style={{ flex: 1 }} />

        {shellClosed && (
          <Tooltip title={reconnecting ? '重连中...' : '重新连接终端'}>
            <Button
              size="small"
              type="primary"
              danger
              icon={<ReloadOutlined spin={reconnecting} />}
              onClick={reconnectShell}
              loading={reconnecting}
            >
              重连
            </Button>
          </Tooltip>
        )}

        <Tooltip title="复制选中内容 (Ctrl+Shift+C)">
          <Button size="small" icon={<CopyOutlined />} onClick={copySelection}
            style={{ color: '#d4d4d4', background: '#404040', border: 'none' }} />
        </Tooltip>
        <Tooltip title="粘贴 (Ctrl+Shift+V)">
          <Button size="small" icon={<SnippetsOutlined />} onClick={pasteFromClipboard}
            style={{ color: '#d4d4d4', background: '#404040', border: 'none' }} />
        </Tooltip>
        <Tooltip title="清屏">
          <Button size="small" icon={<ClearOutlined />} onClick={clearTerminal}
            style={{ color: '#d4d4d4', background: '#404040', border: 'none' }} />
        </Tooltip>
      </div>

      {/* Terminal */}
      <div
        ref={terminalRef}
        style={{
          flex: 1,
          background: '#1e1e1e',
          padding: 4,
        }}
      />

      {/* Floating notes panel */}
      {notesVisible && (
        <div style={{
          position: 'absolute',
          top: 40,
          right: 8,
          width: notesWidth,
          height: notesHeight,
          maxWidth: '90%',
          maxHeight: 'calc(100% - 50px)',
          background: '#2d2d2d',
          border: '1px solid #505050',
          borderRadius: 8,
          boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
          zIndex: 100,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'visible',
        }}>
          {/* Left resize handle */}
          <div
            style={{
              position: 'absolute',
              left: -3,
              top: 0,
              bottom: 0,
              width: 6,
              cursor: 'ew-resize',
              zIndex: 101,
            }}
            onMouseDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              const startX = e.clientX;
              const startWidth = notesWidth;
              const onMove = (ev: MouseEvent) => {
                const dx = startX - ev.clientX;
                const newWidth = Math.max(260, Math.min(800, startWidth + dx));
                setNotesWidth(newWidth);
              };
              const onUp = () => {
                document.removeEventListener('mousemove', onMove);
                document.removeEventListener('mouseup', onUp);
              };
              document.addEventListener('mousemove', onMove);
              document.addEventListener('mouseup', onUp);
            }}
          />

          {/* Bottom resize handle */}
          <div
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              bottom: -3,
              height: 6,
              cursor: 'ns-resize',
              zIndex: 101,
            }}
            onMouseDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              const startY = e.clientY;
              const startHeight = notesHeight;
              const onMove = (ev: MouseEvent) => {
                const dy = ev.clientY - startY;
                const newHeight = Math.max(200, Math.min(window.innerHeight - 60, startHeight + dy));
                setNotesHeight(newHeight);
              };
              const onUp = () => {
                document.removeEventListener('mousemove', onMove);
                document.removeEventListener('mouseup', onUp);
              };
              document.addEventListener('mousemove', onMove);
              document.addEventListener('mouseup', onUp);
            }}
          />

          {/* Bottom-left corner resize handle */}
          <div
            style={{
              position: 'absolute',
              left: -4,
              bottom: -4,
              width: 10,
              height: 10,
              cursor: 'nwse-resize',
              zIndex: 102,
            }}
            onMouseDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              const startX = e.clientX;
              const startY = e.clientY;
              const startWidth = notesWidth;
              const startHeight = notesHeight;
              const onMove = (ev: MouseEvent) => {
                const dx = startX - ev.clientX;
                const dy = ev.clientY - startY;
                setNotesWidth(Math.max(260, Math.min(800, startWidth + dx)));
                setNotesHeight(Math.max(200, Math.min(window.innerHeight - 60, startHeight + dy)));
              };
              const onUp = () => {
                document.removeEventListener('mousemove', onMove);
                document.removeEventListener('mouseup', onUp);
              };
              document.addEventListener('mousemove', onMove);
              document.addEventListener('mouseup', onUp);
            }}
          />

          {/* Notes header */}
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '6px 10px',
            background: '#383838',
            borderBottom: '1px solid #505050',
            cursor: 'move',
            userSelect: 'none',
            borderTopLeftRadius: 8,
            borderTopRightRadius: 8,
          }}
          onMouseDown={(e) => {
            // Simple drag to move the panel
            const panel = (e.currentTarget.parentElement as HTMLElement);
            if (!panel) return;
            const startX = e.clientX;
            const startY = e.clientY;
            const rect = panel.getBoundingClientRect();
            const startRight = window.innerWidth - rect.right;
            const startTop = rect.top;
            const onMove = (ev: MouseEvent) => {
              const dx = ev.clientX - startX;
              const dy = ev.clientY - startY;
              panel.style.right = Math.max(0, startRight - dx) + 'px';
              panel.style.top = Math.max(36, startTop + dy) + 'px';
            };
            const onUp = () => {
              document.removeEventListener('mousemove', onMove);
              document.removeEventListener('mouseup', onUp);
            };
            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup', onUp);
          }}
          >
            <FileTextOutlined style={{ color: '#faad14', fontSize: 14 }} />
            <span style={{ color: '#d4d4d4', fontSize: 13, fontWeight: 500, flex: 1 }}>服务器笔记</span>
            <Tooltip title={notesPinned ? '取消固定' : '固定面板'}>
              <Button
                size="small"
                type="text"
                icon={notesPinned ? <PushpinFilled style={{ color: '#faad14' }} /> : <PushpinOutlined style={{ color: '#8c8c8c' }} />}
                onClick={() => setNotesPinned(!notesPinned)}
                style={{ color: '#8c8c8c' }}
              />
            </Tooltip>
            <Tooltip title="关闭">
              <Button
                size="small"
                type="text"
                onClick={() => setNotesVisible(false)}
                style={{ color: '#8c8c8c', fontSize: 12 }}
              >
                ✕
              </Button>
            </Tooltip>
          </div>

          {/* Notes textarea */}
          <Input.TextArea
            value={notesContent}
            onChange={(e) => handleNotesChange(e.target.value)}
            placeholder={'记录此服务器的信息，例如：\n\n- 安装了 Nginx、MySQL\n- 配置文件路径：/etc/nginx/nginx.conf\n- 端口：80, 443, 3306\n- 部署了 ruoyi-admin 到 /opt/ruoyi\n- 注意：重启后需手动启动 xxx 服务'}
            style={{
              flex: 1,
              background: '#1e1e1e',
              color: '#d4d4d4',
              border: 'none',
              borderRadius: 0,
              fontFamily: 'Menlo, Monaco, "Courier New", monospace',
              fontSize: 13,
              lineHeight: '1.6',
              resize: 'none',
              padding: '10px 12px',
            }}
          />

          {/* Notes footer */}
          <div style={{
            padding: '4px 10px',
            background: '#383838',
            borderTop: '1px solid #505050',
            borderBottomLeftRadius: 8,
            borderBottomRightRadius: 8,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}>
            <Typography.Text type="secondary" style={{ fontSize: 11, color: '#8c8c8c' }}>
              {notesContent ? `${notesContent.length} 字` : '自动保存'}
            </Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 11, color: '#8c8c8c' }}>
              {notesContent ? '已保存' : '拖拽边缘调整大小'}
            </Typography.Text>
          </div>
        </div>
      )}

      {/* Multi-line command editor modal */}
      <Modal
        title={
          cmdEditorMode === 'view'
            ? `查看命令: ${cmdEditorName}`
            : cmdEditorMode === 'edit'
            ? '编辑多行命令'
            : '添加多行命令'
        }
        open={cmdEditorVisible}
        onOk={cmdEditorMode !== 'view' ? saveCmdEditor : () => setCmdEditorVisible(false)}
        onCancel={() => setCmdEditorVisible(false)}
        okText={cmdEditorMode === 'view' ? '关闭' : '保存'}
        cancelButtonProps={cmdEditorMode === 'view' ? { style: { display: 'none' } } : undefined}
        width={600}
        destroyOnHidden
      >
        <div style={{ marginBottom: 12 }}>
          <Typography.Text strong>命令名称：</Typography.Text>
          <Input
            style={{ marginTop: 4 }}
            placeholder="例如：查看磁盘使用情况"
            value={cmdEditorName}
            onChange={(e) => setCmdEditorName(e.target.value)}
            disabled={cmdEditorMode === 'view'}
          />
        </div>
        <div>
          <Typography.Text strong>命令内容（多行）：</Typography.Text>
          <Input.TextArea
            style={{ marginTop: 4, fontFamily: 'Menlo, Monaco, "Courier New", monospace', fontSize: 13 }}
            placeholder="每行一个命令，例如：&#10;df -h&#10;free -m&#10;uptime"
            value={cmdEditorContent}
            onChange={(e) => setCmdEditorContent(e.target.value)}
            disabled={cmdEditorMode === 'view'}
            autoSize={{ minRows: 8, maxRows: 20 }}
          />
        </div>
        {multiLineCmds.length > 0 && cmdEditorMode === 'add' && (
          <div style={{ marginTop: 16 }}>
            <Typography.Text strong>已保存的多行命令：</Typography.Text>
            <List
              size="small"
              style={{ marginTop: 4 }}
              dataSource={multiLineCmds}
              renderItem={(cmd, idx) => (
                <List.Item
                  actions={[
                    <Button key="view" size="small" type="text" icon={<EyeOutlined />} onClick={() => openViewCmdEditor(idx)} />,
                    <Button key="edit" size="small" type="text" icon={<EditOutlined />} onClick={() => openEditCmdEditor(idx)} />,
                    <Button key="del" size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => deleteMultiLineCmd(idx)} />,
                  ]}
                >
                  <List.Item.Meta
                    title={cmd.name}
                    description={<Typography.Text type="secondary" style={{ fontSize: 12 }}>{cmd.content.split('\n').length} 行命令</Typography.Text>}
                  />
                </List.Item>
              )}
            />
          </div>
        )}
      </Modal>
    </div>
  );
};

export default Terminal;
