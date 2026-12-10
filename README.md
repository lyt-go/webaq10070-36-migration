# 构建溯源审查台

登记构建产物溯源，核对编译版本中的依赖列表与签名摘要。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 构建产物 | `artifact` | 构建产物 | 产物路径、编译版本、签名摘要 |
| 依赖清单 | `dep` | 依赖清单 | 包名、安装版本、许可类型 |
| 锁定文件 | `lock` | 锁定文件 | 文件路径、锁定算法、锁定版本 |
| 许可证审计 | `license` | 许可证审计 | 许可名称、使用范围、合规判定 |
| 漏洞记录 | `vuln` | 漏洞记录 | 漏洞编号、受影响包、严重等级 |
| 补丁管理 | `patch` | 补丁管理 | 补丁编号、目标版本、应用时刻 |
| 构建配置 | `config` | 构建配置 | 配置键、配置值、生效环境 |
| 流水线记录 | `pipeline` | 流水线记录 | 运行编号、触发人、执行时长 |
| 签名验证 | `sign` | 签名验证 | 签名对象、签名算法、验证结果 |
| 环境变量 | `env_var` | 环境变量 | 变量键、脱敏值、注入方式 |
| 镜像层 | `docker` | 镜像层 | 层摘要、创建指令、层体积 |
| 构建缓存 | `cache2` | 构建缓存 | 缓存键、命中次数、失效规则 |
| 回滚记录 | `rollback` | 回滚记录 | 回滚版本、原版本号、回滚原因 |
| 构建标签 | `tag` | 构建标签 | 标签名称、绑定提交、创建时刻 |
| 构建监控 | `monitor` | 构建监控 | 监控项、阈值、当前值 |
| 审计日志 | `audit` | 审计日志 | 操作人、操作名称、操作时刻 |
| 密钥扫描 | `secrets` | 密钥扫描 | 扫描对象、命中规则、处理方式 |
| 部署验证 | `deploy` | 部署验证 | 部署环境、验证脚本、通过标记 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `build-trace-desk:entries` 这一项，或调用 `resetModule(模块)`。

## 现场简报：浏览器存稿迁移（v1 → v2）

`frontend/desk.html`（编辑台）与 `frontend/bulletin.html`（公开阅读页）是独立于工作台的
原生 ESM 页面，相关代码：

- `frontend/bulletin.js`：公开渲染入口 `renderBulletin(article, text)`，保留旧的
  `P / EM / STRONG / BR` 白名单格式（标签属性不带入）。
- `frontend/bulletin-sanitize.js`：公开内容清洗层。除白名单格式外，整块剔除编辑专用备注
  （HTML 注释、`data-editor-only/data-editor-note` 等标记、`editor-note/note/proofread`
  等类名、`校对说明/编辑备注/【校对】/备注：` 等备注行、`<editor-note>` 类自定义标签、
  `script/style` 等危险子树）。
- `frontend/bulletin-store.js`：与 DOM 解耦的存稿仓库与迁移状态机。
- `frontend/desk.js` / `frontend/bulletin-page.js`：两个页面的控制器。

存储格式（均在同一浏览器源的 `localStorage`）：

| 键 | 内容 | 角色 |
| --- | --- | --- |
| `field-bulletin` | 旧版裸 HTML 字符串；迁移后继续作为“当前编辑稿原文”通道，新台保存时逐字镜像 | v1 旧存稿 / v2 草稿裸串 |
| `field-bulletin:document` | v2 规范文档（单次 `setItem` 原子提交） | 唯一权威格式 |
| `field-bulletin:migration-journal` | 迁移开始时写入的 `pending` 尝试；提交后清理 | 中断恢复审计 |
| `field-bulletin-v2`、`field-bulletin:v2`、`field-bulletin-doc`、`field-bulletin-document`、`field-bulletin:store`、`field-bulletin:state` | 规范文档的等价镜像 | 兼容按版本化键名核对 |
| `field-bulletin:draft` / `field-bulletin:versions` / `field-bulletin:published` | 草稿裸串 / 公开版本数组 / `{ currentVersionId, versions }` 投影 | 拆分式只读核对镜像 |

v2 文档结构要点：

```jsonc
{
  "schema": "field-bulletin-document", "format": 2,
  "draft": { "content": "编辑框原始 HTML（含校对备注，逐字保留）", "revision": 3, "updatedAt": "…" },
  "versions": [
    { "id": "pub_…", "seq": 1, "kind": "legacy-migration", "html": "清洗后的公开快照",
      "checksum": "…", "sourceHash": "…", "createdAt": "…", "migrationId": "mig_…" }
  ],
  "currentVersionId": "pub_…",
  "migration": { "state": "committed", "id": "mig_…", "sourceHash": "…",
    "attempts": [ { "id": "mig_…", "state": "interrupted" }, { "id": "mig_…", "state": "committed" } ] },
  "legacyEdits": [ { "id": "leg_…", "hash": "…", "content": "旧窗口补存的更正", "status": "detected|adopted|dismissed" } ]
}
```

迁移与并发保证：

1. **一次迁移、可重复**：规范文档存在且有效时直接进入 `ready`，重复刷新/重开只渲染，
   不再转换、不追加公开版本、绝不覆盖 `draft`。
2. **原稿与公开版分离**：迁移把旧字符串逐字放入 `draft.content`（编辑框仍可继续处理，
   校对说明等备注完整保留），同时生成**唯一一个** `legacy-migration` 公开版本，其快照经
   清洗层剔除编辑备注、保留允许的正文格式。
3. **中断可区分**：迁移先写 `pending` journal，再原子提交文档。若首次转换在提交前被中断、
   期间旧窗口向 `field-bulletin` 保存了一次更正，恢复时会把旧尝试记为 `interrupted`、按旧键
   当前内容重新转换并记录 `committed` 尝试；台账中两次转换的 id/指纹/状态均可核对，最终
   公开版本仍只有一份。
4. **迁移后旧窗口更正**：已提交迁移之后，其它窗口对 `field-bulletin` 的写入通过 `storage`
   事件检出，登记为 `legacyEdits`（不自动覆盖新稿）；编辑台横幅可把该更正载入编辑框继续
   处理，或仅保留核对记录。
5. **新稿不公开备注**：每次“保存简报/发布”都把当前原稿经清洗层生成只追加的新公开版本；
   公开页与编辑台公开区只渲染 `versions` 中的快照并再次清洗，新稿里的校对说明不会外泄。

页面上的 `#migration-status`（含 `data-phase`、`data-attempt-count`、
`data-committed-attempt-count`、`data-interrupted-attempt-count`、
`data-public-version-count` 等数据属性）与 `#versions` 历史列表提供可视化核对；
控制台 `window.fieldBulletin.migrationSummary()` 可读取同一审计摘要。
