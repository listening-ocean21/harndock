> 注：本文件记录初版品牌补全方案，其中临时显示名 Vector Comet 已由用户最终定名 Vela 取代；当前实现以 2026-12-23-11-58-dev-vela-brand-rename-design.md 为准。

# Vector Comet 开发版品牌身份补全设计

## 目标

将本地 T3 Code 开发版（`Dev`）的可见品牌统一为 `Vector Comet`，补全顶部名称、窗口标题、开始菜单 / 任务栏名称与图标，以及桌面快捷方式名称。Beta、Nightly、Latest 保持现有品牌与资源不变。

## 影响范围

- `apps/desktop/src/app/DesktopEnvironment.ts`：仅在 `isDevelopment` 时把 `displayName` 设为 `Vector Comet (Dev)`；`baseName` 保持 `T3 Code`，避免改变单实例切换、协议和内部身份逻辑。
- `apps/web/src/components/sidebar/SidebarChrome.tsx`：开发版顶部品牌显示 `Vector Comet`；其他通道继续显示现有 `T3` 字标 + `Code`。侧栏宽度探测复用同一品牌标记，保证最小宽度一致。
- `apps/desktop/src/app/DesktopEnvironment.test.ts` 与 `apps/web/src/components/sidebar/SidebarChrome.test.tsx`：覆盖 Dev / Beta / Nightly 的分支。
- Windows 开始菜单：将旧的 `Electron.lnk` 替换为 `Vector Comet (Dev).lnk`，目标指向 `restart-dev.cmd`，图标指向 Vector Comet ICO，并保留 `AppUserModel.ID = com.t3tools.t3code.dev`。
- Windows 桌面：将 `T3 Code (Dev).lnk` 重命名为 `Vector Comet (Dev).lnk`，继续指向同一启动脚本与图标。

## 非目标与约束

- 不修改 `appUserModelId`、`stateDir`、协议名或用户数据目录，确保现有开发版会话与配置不丢失。
- 不修改 Beta 的快捷方式、安装文件或运行中的实例。
- 开始菜单快捷方式修正立即影响后续启动；当前已运行的任务栏按钮可能需要下一次正常重启后刷新。顶部品牌文本通过 Vite HMR 即时生效，主进程标题在下一次重启后生效。

## 验证

- 针对性单元测试验证开发版与非开发版品牌分支。
- `vp fmt --check` 检查本次改动文件。
- 检查开始菜单快捷方式目标、图标、AUMID，并用 `Get-StartApps` 验证名称映射。
