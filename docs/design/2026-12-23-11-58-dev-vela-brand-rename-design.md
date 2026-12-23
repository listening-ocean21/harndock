# 开发版品牌定名 Vela 设计

## 目标

用户最终选定开发版品牌名为 `Vela`。将本地 T3 Code 开发版（`Dev`）的所有可见名称从临时名称 `Vector Comet` 统一替换为 `Vela`，视觉图标与 `8 · Vector Comet` 彗星背景保持不变。Beta、Nightly、Latest 的品牌、资源与快捷方式不变。

## 影响范围

- `apps/desktop/src/app/DesktopEnvironment.ts`：开发版 `displayName` 改为 `Vela (Dev)`；`baseName` 继续保留 `T3 Code`，避免改变内部身份与单实例逻辑。
- `apps/web/src/components/sidebar/SidebarChrome.tsx`：开发版顶部品牌显示 `Vela`；非开发版继续显示 `T3` 字标 + `Code`，侧栏宽度探测复用同一标记。
- `apps/web/index.html`：开发版启动页的标题、无障碍标签、图标 alt 与进度提示改用 `Vela (Dev)` 或 `Vela`；图标与背景样式不变。
- `apps/web/src/components/sidebar/SidebarChrome.test.tsx`、`apps/desktop/src/app/DesktopEnvironment.test.ts`、`apps/web/src/bootSplash.test.ts`：更新品牌断言。
- Windows 开始菜单与桌面快捷方式：将 `Vector Comet (Dev).lnk` 重命名为 `Vela (Dev).lnk`，保留 `restart-dev.cmd` 目标、Vector Comet ICO 与 `com.t3tools.t3code.dev` AUMID。

## 约束

- 不修改 `vector-comet-*` 视觉资源与组件名，它们描述视觉方案而不是用户可见品牌。
- 不改 Beta 的快捷方式、安装目录或图标。
- 顶部名称通过 Vite HMR 生效；窗口标题、任务栏名称与启动页文字在下一次正常重启开发版后生效。

## 验证

- 运行桌面端与 Web 端针对性单元测试。
- 执行 Web 生产构建与改动文件格式化检查。
- 检查开始菜单 / 桌面快捷方式名称、目标、图标与 AUMID，并确认 `Get-StartApps` 映射及 Beta 快捷方式未被改动。
