# 多窗口协作约定

本仓库由**两个开发窗口**并行开发：一个负责 UI，一个负责算法。为了不互相踩，采用 **三分支 + 三 worktree** 的工作方式。**任何窗口在动手前先读本文件。**

## 1. 三个分支、三个目录

| 分支 | 目录 | 谁用 | 规则 |
|---|---|---|---|
| `main` | `E:\deepseek harness\bga-fanout` | 无人（冻结） | **只接受合并**，不在这里开发 |
| `ui` | `E:\deepseek harness\bga-fanout-ui` | UI 窗口 | 界面、入口层、打包 |
| `algorithm` | `E:\deepseek harness\bga-fanout-algo` | 算法窗口 | 几何、规则、纯函数 |

目录由 `git worktree` 创建，共享同一份 `.git`：

```bash
# 查看
git -C "E:\deepseek harness\bga-fanout" worktree list
```

**不要 `git checkout` 到别的分支。** 每个目录只待在自己的分支上——切分支会让该目录的文件整体换掉，如果有未提交改动就会丢。

## 2. 合并流程

```
ui / algorithm 各自开发 → 用户真机测试 → 合并进 main
```

合并由 UI 窗口执行，命令在 main 目录里跑：

```bash
cd "E:\deepseek harness\bga-fanout"
git merge --no-ff ui
git merge --no-ff algorithm
```

`main` 始终保持"用户测过的版本"，谁都没测过的代码不进 main。

## 3. 文件所有权

| 路径 | 负责方 |
|---|---|
| `iframe/fanout.html`、`src/entry.js`、`README.md`、`docs/screenshot.png`、`pack.ps1` | **UI 窗口** |
| `src/geometry.js`、`test/geometry.test.js`、几何相关新增文件 | **算法窗口** |
| `test/entry.test.js`、`test/units.test.js`、`test/rule.test.js` | 各写各的，改动处加注释说明 |
| `extension.json`、`src/entry.js` 的 `BGA.version` | **UI 窗口**（版本号单一写入者） |

**跨所有权改动**（例如算法窗口需要改 `entry.js` 接线）：先在提交信息里写明原因，保持改动最小；能通过"新增文件 + 由 UI 窗口接线"解决的，优先那样做。

## 4. 版本号

- 版本号只有**一个真实来源**：`extension.json` 的 `version`；`src/entry.js` 里的 `BGA.version` 必须与它相同（诊断信息靠它区分版本）。
- **由 UI 窗口统一改**：算法窗口合并前不要自己改版本号，避免两个窗口各写各的。
- 打包前**读文件确认**当前版本，不要凭记忆递增：
  ```powershell
  Select-String -Path extension.json -Pattern '"version"'
  ```

## 5. 提交纪律

- **禁止 `git add -A` / `git add .`**，只 add 自己这一轮改过的文件。
- 提交前 `git status` 确认没有别人的文件。
- 提交信息用中文，说明改动范围；跨文件改动注明影响。

## 6. 生成物

`js/index.js`、`dist/*.eext` 是构建产物，已被 `.gitignore` 排除，各目录**各自生成**：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
```

注意 `pack.ps1` 必须保持**纯 ASCII + CRLF**（PowerShell 5.1 读无 BOM 的非 ASCII 脚本会按 GBK 解码，中文注释会把下一行吞掉，导致打包静默失败）。

## 7. 沟通

改动跨到对方地盘时，在提交信息里点明影响：

```
feat(geo): 新增 geoDogBoneFit（供 entry.js 调用，待 UI 窗口接线）
```
