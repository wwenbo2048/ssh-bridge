# SSH Bridge

🔗 官网：[https://sshbridge.zhizhu.ink/](https://sshbridge.zhizhu.ink/)

跨平台 SSH 客户端桌面应用，支持终端连接、SFTP 文件传输、服务器性能监控、代码编辑和服务器笔记。

## 功能特性

### 服务器管理
- 保存服务器配置，支持密码和密钥两种认证方式
- 配置导入/导出（JSON 格式，密码不导出，安全迁移）
- 多标签页支持，可同时连接多台服务器

### SSH 终端

![自定义命令面板](web/images/image4.png)

- 集成 xterm.js，完整的终端模拟和交互
- **预设命令**：内置常用命令（`ls -la`、`top`、`df -h` 等），支持自定义添加
- **多行命令**：支持创建和保存多行命令脚本，逐行执行防交错
- **服务器笔记**：每台服务器独立笔记面板，可拖拽移动、边缘调整大小、自动保存，记录服务器配置信息
- 复制/粘贴/清屏快捷操作，支持 `Ctrl+Shift+C/V`

### 文件传输

![文件传输](web/images/image2.png)

- **双栏浏览器**：本地和远程文件并列展示，支持树形目录导航
- **路径自动补全**：输入路径时自动显示匹配的子目录，支持本地和远程

![路径自动补全](web/images/image3.png)

- **批量操作**：支持多选文件批量删除
- **拖拽/双击传输**：拖拽上传下载，或双击文件触发传输
- **文件夹传输**：支持整个文件夹的递归上传和下载（5 路并发，大幅提升速度）
- **并发控制**：全局 SFTP 并发池限制最多 5 路同时传输，避免触发服务器限制
- **文件编辑**：内置代码编辑器，支持 20+ 种语言语法高亮（JavaScript、TypeScript、Python、Go、Rust、Java、C/C++、JSON、YAML、SQL 等）
- 新建文件夹、新建文件、重命名、删除等文件管理操作
- 传输进度显示和断点续传
- 文件夹整体取消（取消整个传输任务，而非单个文件）

### 性能监控

![性能监控](web/images/image1.png)

- **Gauge 仪表盘**：CPU、内存、Swap 使用率直观展示
- **网络流量**：实时显示上传/下载速率
- **磁盘 I/O**：读取/写入速率监控
- **多磁盘分区**：所有挂载点使用情况一览
- **系统负载**：CPU 核心数、进程数、运行时间、系统信息
- **告警系统**：自定义 CPU、内存、磁盘、Swap、负载阈值，超限通知
- **告警配置持久化**：每台服务器独立告警规则，自动保存到本地
- **告警配置导出/导入**：配置迁移时包含告警规则

### 连接稳定性
- **Keepalive 心跳**：每 10 秒发送心跳，防止空闲断开
- **自动重连**：意外断开后最多尝试 3 次（指数退避），自动恢复连接
- **断连通知**：重连中/成功/失败实时提示，用户随时掌握连接状态

### 安全加固
- **主机密钥验证 (TOFU)**：首次连接自动信任服务器指纹，后续连接严格校验，防止中间人攻击
- **敏感信息加密**：密码和私钥密码使用加密算法存储，不在磁盘上明文保存
- **断开全部连接**：一键断开所有活跃 SSH/SFTP 会话，释放资源并清除状态
- **传输进度与重试**：上传/下载失败可手动重试，避免从头开始
- **传输完成通知**：耗时超过 10 秒的传输完成后发送系统通知，后台操作不遗漏

### 文件浏览器增强
- **虚拟滚动**：当目录文件超过 200 个时自动启用虚拟滚动，保持列表流畅
- **远程文件权限管理**：可视化编辑 chmod（rwx 复选框 + 八进制输入）和 chown（UID/GID）
- **大文件编辑保护**：超过 5 MB 的文件后端拒绝读取，2 MB 以上弹窗预警，编辑器自动降级语法高亮
- **远程编辑器缓存**：最近编辑的 10 个文件缓存在内存中，重复打开秒加载

### 终端增强
- **输出缓冲**：使用 requestAnimationFrame 批量写入，防止高频 `term.write()` 卡 UI
- **滚动缓冲限制**：scrollback 上限 5000 行，避免 `cat` 大文件导致内存暴涨

### 主题
- 固定深色主题，适合长时间使用

## 环境要求

- **Node.js** >= 18.0
- **npm** >= 9.0

支持 Windows、macOS、Linux。

## 快速开始

### 1. 安装依赖

```bash
npm install
```

### 2. 启动开发模式

```bash
npm run dev
```

这会同时启动 Vite 开发服务器和 Electron 窗口，支持热重载。

### 3. 打包桌面应用

**打包为可安装程序（当前平台）：**

```bash
npm run electron:build
```

输出目录：`dist/`

**指定平台打包：**

```bash
# Windows (NSIS 安装包)
npm run build:win

# macOS (DMG)
npm run build:mac

# Linux (AppImage)
npm run build:linux
```

## 项目结构

```
sshBridge/
├── electron/                # Electron 主进程
│   ├── main.ts             # 主进程入口，IPC 路由
│   ├── preload.ts          # 预加载脚本，暴露安全 API
│   ├── ssh-manager.ts      # SSH 连接管理（连接池 + SFTP 缓存 + 自动重连）
│   ├── sftp-handler.ts     # SFTP 文件传输处理（全局并发池 + chmod/chown）
│   └── store.ts            # electron-store 配置持久化
├── src/                     # React 渲染进程
│   ├── components/
│   │   ├── ServerList.tsx  # 服务器列表（导入/导出配置 + 连接测试）
│   │   ├── ServerForm.tsx  # 添加/编辑服务器表单
│   │   ├── Terminal.tsx    # SSH 终端（预设命令 + 服务器笔记 + 输出缓冲）
│   │   ├── FileExplorer.tsx# 文件传输（双栏 + 树形导航 + 路径补全 + 虚拟滚动 + 权限管理）
│   │   ├── CodeEditor.tsx  # 代码编辑器（Prism.js 语法高亮 + 大文件降级）
│   │   ├── Performance.tsx # 性能监控面板（仪表盘 + 网络/磁盘 IO + 告警）
│   │   └── fileExplorer/   # FileExplorer 子组件
│   │       ├── TransferQueue.tsx      # 传输队列与进度
│   │       ├── DuplicateFileModal.tsx # 重复文件处理
│   │       ├── PermissionModal.tsx    # 权限管理（chmod/chown）
│   │       └── utils.ts    # 工具函数与类型
│   ├── stores/
│   │   └── serverStore.ts  # Zustand 状态管理
│   ├── mock/
│   │   └── browserMock.ts  # 浏览器开发环境 mock
│   ├── types/
│   │   └── index.ts        # TypeScript 类型定义
│   ├── App.tsx             # 主应用组件（断连通知 + 断开全部连接）
│   └── main.tsx            # React 入口
├── package.json
├── vite.config.ts           # Vite 配置
├── tsconfig.json            # React TypeScript 配置
├── tsconfig.electron.json   # Electron TypeScript 配置
└── electron-builder.yml     # 打包配置
```

## 调试指南

### Electron + React 联合调试

**开发模式（推荐）：**

```bash
npm run dev
```

- Vite 启动在 `http://localhost:5173/`，支持 React 组件热重载
- Electron 自动加载 Vite 页面
- 修改 `src/` 下的代码会自动刷新
- 修改 `electron/` 下的代码需要重启

### 查看 Electron 主进程日志

主进程输出在终端中显示，包括：
- SSH 连接错误
- SFTP 通道问题
- IPC 调用异常

### 查看渲染进程日志

在 Electron 窗口中按 `Ctrl+Shift+I`（Windows/Linux）或 `Cmd+Option+I`（macOS）打开 DevTools：
- Console：React 组件错误、API 调用错误
- Network：IPC 通信状态
- Sources：调试 React 组件

### 浏览器模式调试（仅限 UI 开发）

```bash
npm run dev
```

然后在浏览器中打开 `http://localhost:5173/`。

浏览器模式使用 mock API，**不需要真实的 SSH 连接**，适合开发 UI 组件。

## 技术栈

| 层 | 技术 |
|---|---|
| 桌面框架 | Electron 28+ |
| 前端框架 | React 18 + TypeScript |
| UI 组件 | Ant Design 5 |
| 构建工具 | Vite 6 |
| SSH 连接 | ssh2 |
| 终端模拟 | xterm.js + xterm-addon-fit |
| 语法高亮 | Prism.js（20+ 语言） |
| 状态管理 | Zustand |
| 配置持久化 | electron-store |
| 性能图表 | recharts |
| 打包工具 | electron-builder |

## 打包配置

打包配置在 `electron-builder.yml` 中：

```yaml
appId: com.sshbridge.app
productName: SSH Bridge

win:
  target: nsis
  icon: build/icon.ico

mac:
  target: dmg
  icon: build/icon.icns

linux:
  target: AppImage
  icon: build/icon.png
```

## 常见问题

### SFTP 通道打开失败

```
Error: (SSH) Channel open failure: open failed
```

**原因**：SSH 服务器拒绝了新的通道请求，通常是因为并发请求过多。

**解决**：项目已实现全局 SFTP 并发池（最多 5 路同时传输）和 exec 并发队列（最多 3 路同时执行），如果仍遇到此问题：
1. 检查服务器 `sshd_config` 中的 `MaxSessions` 设置
2. 确认 SSH 连接是否正常
3. 尝试断开后重新连接

### Electron 窗口无法启动

```
Electron failed to install correctly
```

**解决**：

```bash
# 删除 node_modules 并重新安装
rm -rf node_modules
npm install
```

### 性能监控不工作

性能监控需要服务器支持以下命令：
- `top -bn1` 或 `mpstat`（CPU）
- `free -m`（内存）
- `df -h -T`（磁盘分区）
- `/proc/net/dev`（网络流量）
- `/proc/diskstats`（磁盘 I/O）

某些精简版服务器可能没有这些命令。

### 终端显示乱码或换行异常

**原因**：终端尺寸与远程 shell 不同步。

**解决**：项目已实现自动尺寸同步和 resize 防抖机制。如仍出现问题，尝试调整窗口大小触发重新同步。

### macOS 上文件浏览器路径异常

**原因**：Unix 路径处理中前导 `/` 丢失。

**解决**：已在路径导航和树展开逻辑中修复了 macOS 兼容性。

### 连接频繁断开

项目已内置 keepalive 心跳（每 10 秒一次）和自动重连机制（最多 3 次），如果仍频繁断开：
1. 检查服务器 `sshd_config` 中的 `ClientAliveInterval` 和 `ClientAliveCountMax` 设置
2. 检查中间网络设备（防火墙、NAT）是否有 TCP 连接超时限制

## 配置导入/导出

### 导出

在服务器列表点击"导出"按钮，所有服务器配置将保存为 JSON 文件。出于安全考虑，**密码和密钥密码不会被导出**。

导出内容包括：
- 服务器基本信息（名称、地址、端口、用户名、认证方式）
- 服务器笔记（每台服务器的独立笔记内容）
- 性能监控告警规则（CPU、内存、磁盘等阈值配置）

### 导入

点击"导入"按钮，选择之前导出的 JSON 文件。导入后需要手动编辑服务器重新填写密码。笔记内容和告警配置会一并导入。

## 相关链接

- **官网**：[https://sshbridge.zhizhu.ink/](https://sshbridge.zhizhu.ink/)
- **下载**：[https://sshbridge.zhizhu.ink/#download](https://sshbridge.zhizhu.ink/#download)

## 许可证

MIT
