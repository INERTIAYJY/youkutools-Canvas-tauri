# v0.11.28 发版准备：合并母项目 v0.11.27

## 背景

本分支自 v0.11.9 起未再同步母项目，母项目已到 v0.11.27（`upstream/master` = `e40fee8c`，相对共同祖先 `d35e50ce` 共 491 个提交）。本次把母项目改动合并进 `master`，同时保留本分支的森之灵（Seedling）CLI 视频生成、导入自动转码 H.264 与视频节点「生成到新建节点」三项定制。版本号取 0.11.28，高于母项目当前版本，避免同名标签与热更通道混淆。

## 变更

- `git merge upstream/master --no-ff`：34 个冲突文件全部按「保留母项目重构 + 重新接线本分支定制」解决，无冲突标记残留。
- 模型目录：母项目把 `src/components/nodes/shared/defaultModels.ts` 改为 `src/services/ai/modelCatalog.ts` 的再导出壳；本分支的森之灵分组、`seedlingAuth` 可见性与旧连接兼容逻辑已移植到 `src/services/ai/modelCatalog.ts`。
- 循环依赖修复：`src/services/ai/providerCatalogService.ts` 对 `../seedlingService` 改为仅类型导入，并在 `fetchSeedlingCliCatalog` 内动态导入 `fetchSeedlingModels`。否则 modelCatalog → providerCatalogService → seedlingService → store → assistantStream → modelCatalog 成环，`VOLCENGINE_ADDED_MODELS` 初始化未完成，39 个测试套件以 `TypeError: Cannot read properties of undefined (reading 'map')` 失败。
- 导入修复：`src/components/nodes/AINodeDialog.tsx` 补回 `generateId`（来自 `../../store/useAppStore`）与 `derivedNodePlacement`（来自 `../../store/store.utils`）两个导入，母项目重写导入区时丢失。
- 窗口缩放：母项目已实现 `MainWindowResizeHandles`（`src/App.tsx:108` 定义、`:844` 渲染）。本分支重复实现 `src/components/shared/WindowResizeHandles.tsx` 与 `src/styles/window-resize.css`（仍被 `src/index.css:53` 引入）现为死代码，删除待用户确认。
- 依赖：母项目新增 `@chenglou/pretext`（dependencies）与 `@webgpu/types`（devDependencies），随合并进入 `package.json` 与 `package-lock.json`，已执行 `npm install --no-audit --no-fund`。
- 回归用例移植：母项目把 `tests/components/nodeCriticalInteractions.test.tsx` 拆成 `nodeFixture` 与四个注册模块，本分支的「生成到新建节点」用例随之丢失，已补 `tests/components/nodeCriticalInteractions/videoToNewNodes.ts` 并在主文件注册。

## 验证（本次实际运行）

- `npm run check`：exit 0，`Test Files 897 passed | 1 skipped (898)`、`Tests 17324 passed | 2 skipped (17326)`。
- `src-tauri` 下 `cargo check --lib`：exit 0，无 error / warning。
- `npx eslint tests/components/nodeCriticalInteractions/videoToNewNodes.ts tests/components/nodeCriticalInteractions.test.tsx`：exit 0；`npm run test:typecheck`：exit 0。
- `npx vitest run tests/components/nodeCriticalInteractions.test.tsx`：`Tests 260 passed (260)`。
- 签名打包 `npm run tauri build`：exit 0，日志出现 `Finished 2 updater signatures`，产物 `src-tauri/target/release/bundle/nsis/AI Canvas_0.11.28_x64-setup.exe`（43210331 字节，SHA-256 `001f391fa532e8b3fd63b79fcc3a9c3844976115395e2be0c5ccb5890877d9cb`）与 `src-tauri/target/release/bundle/msi/AI Canvas_0.11.28_x64_en-US.msi`（61513728 字节，SHA-256 `adb5e4f6dfad396bd7f4da84213491e555e51c87a73f44fd3928747ad1b7bc0e`），安装包 ProductVersion 为 0.11.28；两个 `.sig` 的 key id `00F71FEBBE2CA96C` 与 `src-tauri/tauri.conf.json` 的 updater 公钥一致，trusted comment 记录 `version:0.11.28`。
- 本地交付副本：`D:\DSH\packages\AI-Canvas-0.11.28-signed-20261221\`（含 `.exe`、`.msi`、两个 `.sig` 与 `SHA256SUMS.txt`）。

## 未运行与待验收

- 未运行安装包，未更新本机已安装的 AI Canvas；本地交付副本仅供用户自行安装测试。
- 未推送 `master` 与 `v0.11.28` 标签，未发布 GitHub Release；热更待用户测试通过后再发布。
- 桌面端待用户验收：森之灵 CLI 浏览器授权登录与视频生成、导入 H.265 自动转码 H.264、视频节点「生成到新建节点」、Windows 主窗口缩放。
- 母项目 v0.11.9 → v0.11.27 的新增能力（3D 导演台 AI 白模搭景、媒体保存失败诊断、插件交付、WSAGENT 共享等）在本分支未做实机验收。
- 死代码 `src/components/shared/WindowResizeHandles.tsx`、`src/styles/window-resize.css` 及 `src/index.css:53` 的导入待用户确认后删除。

## 回滚

- 合并前快照分支：`backup/pre-upstream-20261221`（`612dedec`）。
- 合并已解决但尚未提交时可用 `git merge --abort`；提交后用 `git reset --hard 612dedec` 回到合并前状态（会丢弃本次合并提交）。
