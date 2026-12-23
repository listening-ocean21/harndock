# T3 Code 开发版 Windows 进程清理与注册表写入修复设计

## 目标

1. `dev-electron.mjs` 在 Windows 上重启 / 退出时完整结束 Electron 主进程及其子进程（server、renderer、GPU 等），不再残留占用单实例锁或端口的进程。
2. Windows 开发版启动后不再写入指向裸 `electron.exe` 的 `t3code-dev` 协议注册项与通知 CLSID / 开始菜单快捷方式；协议注册指向可用的开发启动器，系统通知在开发版 Windows 上停用，避免触发 Electron 的 Toast Activator 注册。

## 根因

- `dev-electron.mjs` 的 `killChildTreeByPid` / `findDevApps` / `terminateDevApps` 在 `win32` 上直接返回。Windows 没有 `pkill -P`，且先杀主进程会丢失父子关系，导致 `electron.exe ... server/dist/bin.mjs` 等子进程残留。
- `@clerk/electron` 的 `createClerkBridge` 无条件执行 `app.setAsDefaultProtocolClient(scheme)`，只传入 scheme，Windows 上写入 `"electron.exe" "%1"`，不带主入口与开发参数。
- Electron 44 在 Windows 首次创建 `NotificationPresenter`（网页 `new Notification()` 触发）时，会幂等写入通知 CLSID `HKCU\Software\Classes\CLSID\{E11B55EC-...}\LocalServer32 = electron.exe` 以及开始菜单快捷方式；未打包的开发版指向裸 `electron.exe`，点击后打开 Electron 默认欢迎页。

## 方案

### 进程清理（Windows）

- `dev-app-cleanup.ts` 新增 Windows 实现：
  - 通过 `powershell.exe -NoProfile -NonInteractive -Command` 调用 `Get-CimInstance Win32_Process`（`Name='electron.exe'`），输出 `ProcessId` 与 `CommandLine` 的 JSON，再在 JS 侧按 `--t3code-dev-root=<desktopDir>` 精确匹配参数（支持带引号参数），只命中当前 checkout。
  - 终止使用 `taskkill /PID <pid> /T /F`，在主进程存活时整棵树一起结束；随后复用现有 `waitForDevAppsGone` 确认清理结果。
- `dev-electron.mjs`：
  - `killChildTreeByPid` 在 Windows 上调用 `taskkill /PID <pid> /T /F`。
  - `stopApp` 在 Windows 上先整树结束，不先单独 `app.kill("SIGTERM")`，避免子进程被孤立。
  - `findDevApps` / `terminateDevApps` 不再跳过 Windows；保留 `T3CODE_DESKTOP_KEEP_OTHER_DEV_APPS=1` 语义。

### 协议注册（Windows 开发版）

- `electron-launcher.mjs` 新增 Windows 开发协议启动器：写入 `.electron-runtime/dev-protocol-launcher.cmd`（已 gitignore），内容为 dev 环境变量 + `electron.exe --t3code-dev-root=<desktopDir> <desktopDir>/dist-electron/main.cjs %*`。
- `dev-electron.mjs` 解析该启动器并通过 `T3CODE_DESKTOP_PROTOCOL_LAUNCHER` 传给 Electron 进程。
- `DesktopClerk.ts` 在创建 Clerk bridge（其内部已写入裸 `electron.exe` 的协议项）之后，Windows 开发版使用该启动器重新调用 `setAsDefaultProtocolClient("t3code-dev", launcherPath)` 覆盖注册；协议激活时由启动器带入 dev 环境变量，使新进程落到同一 userData 单实例锁并把 URL 交给已运行实例。

### 通知 CLSID（Windows 开发版）

- Electron 的 Toast Activator 固定写入裸 `electron.exe` 且无法通过 API 配置，因此 Windows 开发版在 `DesktopWindow.ts` 的默认 session 权限处理器中对 `notifications` 返回拒绝（`setPermissionRequestHandler` 与 `setPermissionCheckHandler` 同时处理）。`Notification.permission` 为 `denied`，网页端跳过 `new Notification()`，Electron 不再创建 `NotificationPresenter`，也就不会写通知 CLSID 与开始菜单快捷方式。应用内 toast 与提示音不受影响；打包版行为不变。

## 影响文件

- `apps/desktop/scripts/dev-app-cleanup.ts`
- `apps/desktop/scripts/dev-electron.mjs`
- `apps/desktop/scripts/electron-launcher.mjs`
- `apps/desktop/src/app/DesktopClerk.ts` / `DesktopClerk.test.ts`
- `apps/desktop/src/window/DesktopWindow.ts` / `DesktopWindow.test.ts`
- `apps/desktop/scripts/electron-launcher.test.mjs`

## 验证

- `node --check` 相关脚本；`vp test run` 上述测试文件；改动文件类型 / lint 检查。
- 实测：重启开发版后 `electron.exe` 进程树无残留、端口 5733/13773 由新实例监听；注册表 `t3code-dev` 命令指向 `.electron-runtime/dev-protocol-launcher.cmd`；触发通知后不写入通知 CLSID 与 `T3 Code Dev.lnk`。
