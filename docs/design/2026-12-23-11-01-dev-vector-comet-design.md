# T3 Code 开发版 Vector Comet 视觉替换设计

## 目标

把本地 T3 Code 开发版（`Dev`）的启动画面和顶部栏背景统一为 `8 · Vector Comet` 视觉，同时保持 Beta / Nightly / Latest 的现有资源与外观不变。开发版视觉方案为 `8 · Vector Comet`，最终显示名由后续设计定名为 `Vela`（见 `2026-12-23-11-58-dev-vela-brand-rename-design.md`）；Beta / Nightly / Latest 保留原有产品名称。

## 影响范围

- `apps/web/index.html`：桌面端注入 `stageLabel=Dev` 时加载 Vector Comet 启动图标，并显示深靛蓝、紫粉与暖金柔光的启动背景；其他通道沿用现有启动图标和主题背景。
- `apps/web/public/vector-comet-dev.png`：开发版启动图标，由已选定的 Vector Comet 512px 源图复制而来。
- `apps/web/src/components/SidebarStageBackdrop.tsx`：将 `DevBlueprintArt` 替换为 `VectorCometArt`，用于开发版顶部栏与发送按钮背景；`NightlySkyArt` 不变。
- `apps/web/src/components/SidebarStageBackdrop.test.tsx`：验证开发版渲染 Vector Comet，不再包含蓝图网格；同时确认 Nightly 分支不受影响。
- `assets/dev/vector-comet-windows.ico` 与 `apps/desktop/src/app/DesktopAssets.ts`：仅在源码树开发版模式替换 Windows 窗口 / 任务栏图标，不覆盖任何共享生成资产。

## 视觉设计

### 启动画面

- 背景以 `#070817` 为底，叠加右上暖金、左下紫蓝和中部粉紫柔光，形成与图标一致的深空氛围。
- 中央图标换成 Vector Comet，并增加克制的暖色光晕；不改变启动进度面板的布局与行为。
- 通过桌面 preload 暴露的 `getAppBranding().stageLabel` 设置 `html[data-app-stage="dev"]`，所有视觉覆盖仅作用于开发版。

### 顶部栏背景

- 视口使用 `0 0 480 96`，左侧保留足够暗区以保证 `Vela` 顶部品牌与前进 / 后退按钮可读。
- 右侧（约 `x=362, y=26`）绘制暖金彗星核心和柔和光晕；向左下回扫紫蓝、粉紫、暖金三层渐隐彗尾，辅以少量星点和十字星芒。
- 移除蓝色网格、标尺、虚线标注等蓝图元素，保留现有底部渐隐与背景融合机制。
- 发送按钮继续复用同一背景的紧凑裁切，聚焦彗星光晕。

## 实施顺序

1. 生成并落盘开发版图标资源。
2. 修改 `index.html` 启动画面与 `SidebarStageBackdrop.tsx` 顶部栏背景。
3. 更新开发版 Windows 图标引用并补充回归测试。
4. 渲染启动页与顶部栏预览检查对比度和裁切，运行针对性测试与格式 / 类型检查。

## 验证

- 单元测试：`SidebarStageBackdrop` 的 Dev / Nightly 分支和 SSR 输出。
- 视觉预览：360×80 顶部栏（深色、浅色主题）与启动页实际像素截图。
- 静态检查：修改文件的格式化 / 类型检查。
- 不重启、不终止当前正在运行的开发版进程；桌面主进程图标改动在下一次正常重启后生效。
