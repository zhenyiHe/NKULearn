# 睿见 · Life Coach

基于火山方舟 **DeepSeek-V4-Flash**（Responses API）的个人 AI 人生教练对话网站。

AI 扮演一名专业、温暖、真诚的「人生教练」，通过与用户的持续对话，提供深度倾听、有力提问与可执行的成长建议，帮助用户认识自己、明确目标并逐步成长。

---

## 一、页面用途

- **首页 / 欢迎页**：首次进入时展示教练自我介绍与快捷话题入口，引导用户开始对话。
- **对话页**：用户与 AI 教练进行实时流式对话，AI 回复支持 Markdown 排版（标题、列表、加粗、代码块、引用等），并在需要实时信息时自动联网搜索。
- **状态反馈**：顶部状态栏显示「在线 / 思考中」；生成期间显示「正在思考」动画；联网搜索时显示「正在联网搜索…」。
- **会话持久化**：对话历史自动保存到浏览器 `localStorage`，页面刷新或预览面板重载后自动恢复，不丢失上下文；顶部「清空对话」按钮可随时开始全新对话。

## 二、布局结构

```
┌────────────────────────────────┐
│  Header（品牌 + 清空/状态指示）   │
├────────────────────────────────┤
│  Chat Area（可滚动）             │
│    ├─ Welcome（欢迎 + 快捷话题）  │
│    └─ Messages（消息列表）        │
├────────────────────────────────┤
│  Input Area（输入框 + 发送/停止） │
└────────────────────────────────┘
```

- 整体采用 **Flexbox 纵向布局**，主容器铺满视口（`height: 100%`）。
- 聊天区域 `flex: 1` 自动撑开并支持滚动；头部与输入区固定不滚动。
- 头部右侧为「清空对话」按钮 + 状态指示（`header-actions` 横向排列）。
- 消息行内部使用 `flex` 横向排列（头像 + 气泡），用户消息通过 `row-reverse` 实现右对齐。
- 内容统一限定最大宽度 `780px` 居中显示，桌面端呈现精致窄栏效果。

## 三、样式说明

| 项目 | 说明 |
| --- | --- |
| 配色 | 主色青绿 `#2f6d68`（信任、宁静）+ 点缀暖琥珀 `#e9a23b`（温暖、积极），背景为暖米白渐变 |
| 字体 | 系统字体栈（PingFang SC / Microsoft YaHei 等），`-webkit-font-smoothing` 优化 |
| 圆角/阴影 | 气泡 `16px` 圆角 + 柔和阴影，头部/输入区毛玻璃背景（`backdrop-filter`） |
| 动画 | 欢迎区上浮入场、状态圆点呼吸、输入三点跳动、搜索图标旋转 |
| 响应式 | `max-width: 640px` 断点：收窄内边距、隐藏次要文案、气泡加宽 |
| 无障碍 | 语义化标签、`aria-live="polite"` 播报、`aria-label` 图标说明 |

## 四、项目结构

```
Life_Coach/
├── server.js              # 本地开发服务器（静态服务 + 路由到共享代理）
├── api/
│   └── chat.js            # Vercel 无服务器函数（POST /api/chat，流式）
├── lib/
│   └── chat.js            # 共享聊天代理逻辑（密匙/模型从环境变量读取）
├── vercel.json            # Vercel 部署配置（静态目录 / 路由）
├── package.json           # 项目描述与启动脚本
├── .env.example           # 环境变量示例（复制为 .env 使用）
├── .gitignore             # 忽略 .env / node_modules，防止密匙泄漏
├── README.md              # 本说明文档
└── public/
    ├── index.html         # 前端页面（语义化 HTML）
    ├── style.css          # 样式（Flexbox + 响应式）
    └── script.js          # 前端逻辑（流式解析 + Markdown 渲染）
```

## 五、运行方式

> 要求 Node.js >= 22.9（`--env-file-if-exists` 参数；内置全局 `fetch`，零依赖）。

```bash
# 1. 准备环境变量：复制示例文件为 .env 并填入真实 API Key
#    （Windows 可直接复制文件后重命名）
cp .env.example .env

# 2. 启动（自动加载 .env）
npm start
# 或：node --env-file-if-exists=.env server.js
```

启动后浏览器访问：<http://localhost:3000>

> 提示：若未配置 `ARK_API_KEY`，服务会启动失败并给出明确指引，避免使用空密钥请求。

### 配置说明

| 配置项 | 读取位置 | 默认值 |
| --- | --- | --- |
| API Key | 环境变量 `ARK_API_KEY`（**必填**，无默认值） | 无 |
| 端口 | 环境变量 `PORT`（本地） | `3000` |
| 模型 | 环境变量 `MODEL` | `deepseek-v4-flash-ga-260731` |
| 温度 | 环境变量 `TEMPERATURE` | `0.6` |
| 超时 | `lib/chat.js` 内 `TIMEOUT_MS` | `30s`（空闲超时，收到数据自动重置） |

> 安全说明：API Key **只通过环境变量提供**（本地 `.env` / Vercel Environment Variables），代码中不包含任何硬编码密钥；密钥仅存在于服务端，前端通过 `/api/chat` 代理调用，不会泄露到浏览器。

## 六、API 说明

### `POST /api/chat`

- **请求体**：`{ "messages": [{ "role": "user" | "assistant", "content": "文本" }] }`
- **响应**：`text/event-stream`，透传方舟 Responses API 的 SSE 事件流
- **CORS**：已开启跨域支持（`Access-Control-Allow-Origin: *`）

后端会把消息转换为方舟 Responses API 的 `input` 格式，并附加系统提示词（教练角色）、联网搜索工具（`web_search`）、流式（`stream: true`）与温度 0.6 后转发。

## 七、部署到 Vercel

### 需要在 Vercel 配置的环境变量

| 变量名 | 必填 | 说明 | 示例 |
| --- | --- | --- | --- |
| `ARK_API_KEY` | ✅ 必填 | 火山方舟 API Key（方舟控制台获取，形如 `ark-xxx`） | `ark-xxxxxxxx` |
| `MODEL` | 选填 | 模型 ID | `deepseek-v4-flash-ga-260731` |
| `TEMPERATURE` | 选填 | 采样温度（默认 0.6） | `0.6` |

> `PORT` 无需在 Vercel 配置（平台自动分配端口）；代码中不含任何硬编码密钥。

### 一步一步部署

1. **准备代码仓库**：把项目推送到 GitHub / GitLab。`.env` 已被 `.gitignore` 忽略、不会上传，请勿提交任何含真实密钥的文件。
2. **导入项目**：登录 <https://vercel.com> → **Add New… → Project** → 选择本仓库并 **Import**。
3. **框架预设**：Framework Preset 选择 **Other**（无框架，无需构建命令）。
4. **配置环境变量**：在项目配置页 **Environment Variables** 中，添加 `ARK_API_KEY`（必填），可选 `MODEL` / `TEMPERATURE`。建议 Production / Preview / Development 三个环境都填写。
5. **点击 Deploy**：等待构建完成。Vercel 会自动：
   - 将 `public/` 作为静态站点根目录（`vercel.json` 已配置路由）；
   - 将 `api/chat.js` 映射为 `/api/chat` 接口（已开启流式 SSE，执行时限 60s）。
6. **访问站点**：打开部署生成的 `https://你的项目名.vercel.app` 即可使用。

### 部署后注意事项

- **执行时限**：`api/chat.js` 已设 `maxDuration: 60`（Hobby/免费版上限）。若长回答被截断，可升级 Pro 后调大。
- **联网搜索**：若方舟账号未开通 `web_search` 插件，前端会自动降级为普通回答并提示，不影响使用。

## 八、优化建议

- **多会话管理**：支持新建/切换多个对话主题。
- **Markdown 增强**：接入成熟库（如 marked）替换内置简易渲染器。
- **多平台部署**：本地用 `server.js`，Vercel 用 `api/chat.js`；也可部署到 Render / Railway 等支持常驻 Node 的平台。

## 九、常见问题

- **控制台出现 `net::ERR_ABORTED`**：多发生在 Trae/IDE 内置预览面板中——预览基于 Vite 热更新机制，问答过程中刷新页面会中断在途请求，属于预览环境行为，非代码问题。日常使用建议直接在浏览器打开 <http://localhost:3000/> 获得干净体验；已内置对话自动保存，即使预览刷新，聊天记录也会自动恢复，不会丢失。
