# 侧栏已搞定 / 已归档取消智能体分层 · 设计

## 背景

左侧侧栏「全部」下，进行中会话按 智能体 → 项目 → 会话 分组；已搞定、已归档目前复用同一套
`groupSidebarThreadsByProviderAndProject` 树，导致 67 条已搞定会话被拆成 3 个智能体头 + 项目文件夹，
第一页 10 条里有 2 个只含 1 条会话的分组，时间顺序被打断。

已完成 / 已归档属于「回忆型」检索：按标题、项目、时间定位，智能体身份是弱属性。智能体维度已由顶部
`SidebarProviderSwitcher` 提供，不需要在「全部」里再分一次层。

## 目标

- 「全部」下：进行中保持 智能体 → 项目 → 会话。
- 已搞定：平铺，沿用 `shelves.renderedSettledThreads` 的搞定时间倒序与分页（10 + 25），行内显示智能体图标。
- 已归档：平铺，按归档时间倒序，行内显示智能体图标；保留 50 行分块挂载。
- 选中单个智能体筛选时，已搞定 / 已归档按该智能体过滤后同样平铺。
- 保留用户自建线程组（outline）在已搞定中的分组展示。

## 方案

1. `SidebarThreadRow.tsx`
   - `SIDEBAR_NESTING_CLASS_NAMES` 增加 `shelf: "relative mx-3 ps-2.5"`，表示「直接挂在 shelf 下」的行。
   - slim 行在 `nesting === "shelf"` 且布局未隐藏 `agents` 时，在时间前渲染 `SidebarProviderStack`。
   - `nodeFor("agents")` 的隐藏条件维持 `provider` / `folder`，`shelf` 下可见，供 outline 行使用。
2. `Sidebar.tsx`
   - 删除 `settledGroupedTree` / `settledProviderGroups` 与「已搞定」的智能体、项目文件夹渲染。
   - `settledFullTree` 保留，仅用于 provider 选项、按智能体筛选时的已搞定计数（`visibleSettledCount`）。
   - 已搞定渲染：`pushThreads(visibleSettledThreads, { ownerRowId: "section:settled", includeOutlines: true, inFolder: false, flat: true })`。
   - `outlineSections` 的已搞定部分改为单个 `{ ownerRowId: "section:settled", section: "settled", threads: renderedSettledThreads }`。
   - 已归档：`archivedTree.threads` 平铺传入 `SidebarArchivedSection`；智能体筛选改为按线程 provider 过滤。
3. `SidebarArchivedSection.logic.ts`
   - `SidebarArchivedTree` 改为 `{ threads, threadCount }`；保留项目分组 / 项目范围过滤与归档时间排序。
4. `SidebarArchivedSection.tsx`
   - 删除 provider / folder 层级与折叠 props；直接分块渲染 `threads`，每行 `parentRowId="section:archived"`、`nesting="shelf"`。
   - 行内在时间前渲染 `SidebarProviderStack`（provider 元数据缺失时自然不显示）。

## 取舍

- 已搞定 / 已归档不再按项目文件夹分组：平铺才能保持时间连续；项目上下文由行内项目图标（已搞定）与标题承担。
- 归档行不引入项目 icon：归档区块未接项目元数据，保持最小改动。
- `collapsedProviderKeys` 里旧的 `archived:*` / `settled:*` 键不再被读取，当作无害残留。

## 验证

- 更新 `SidebarArchivedSection.logic.test.ts`、`SidebarArchivedSection.browser.test.tsx`、`Sidebar.browser.test.tsx` 中依赖旧分层的断言。
- `vp test run` 上述文件；`vp run check` 相关路径。
