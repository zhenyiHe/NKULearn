/**
 * Life Coach 本地开发服务器（零依赖，使用 Node.js 内置模块）
 * 功能：
 *  1. 托管 public 目录下的静态页面（index.html / style.css / script.js）
 *  2. 提供 POST /api/chat 接口：复用 lib/chat.js 中的流式代理逻辑
 *  3. 处理 CORS（跨域）问题；API Key 只从环境变量读取，绝不硬编码
 *
 * 运行方式：
 *  - 推荐：node --env-file-if-exists=.env server.js（自动加载 .env，缺失时忽略）
 *  - 或：node server.js（需先在终端设置 ARK_API_KEY 环境变量）
 * 注意：部署到 Vercel 时请使用 api/chat.js 无服务器函数，本文件仅用于本地开发。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
// 共享的聊天代理逻辑与配置（密匙/模型均从环境变量读取）
const { handleChat, ARK_API_KEY, MODEL, TEMPERATURE, TIMEOUT_MS } = require('./lib/chat');

/* ========== 配置项 ========== */
const PORT = process.env.PORT || 3000;                                  // 服务端口
const PUBLIC_DIR = path.join(__dirname, 'public');                      // 静态文件目录

// 启动前校验：API Key 必须通过环境变量提供，未配置时给出明确指引并退出
if (!ARK_API_KEY) {
  console.error('==============================================');
  console.error(' 错误：未配置 ARK_API_KEY 环境变量！');
  console.error('----------------------------------------------');
  console.error(' 本地开发：先复制 .env.example 为 .env，填入你的方舟 API Key，');
  console.error('           然后运行  node --env-file-if-exists=.env server.js');
  console.error(' Vercel：在项目 Settings → Environment Variables 添加 ARK_API_KEY');
  console.error('==============================================');
  process.exit(1);
}

/* ========== MIME 类型映射（用于静态文件响应） ========== */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

/* ========== 静态文件服务 ========== */
function serveStatic(req, res) {
  // 解析请求路径，默认首页为 index.html
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    pathname = '/';
  }
  if (pathname === '/') pathname = '/index.html';

  // 拼接完整路径并防止目录穿越
  const filePath = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      // 文件不存在：返回 404
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

/* ========== 创建 HTTP 服务器 ========== */
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api/chat') {
    handleChat(req, res); // 流式代理（逻辑在 lib/chat.js）
  } else {
    serveStatic(req, res);
  }
});

// 启动服务
server.listen(PORT, () => {
  console.log(`==============================================`);
  console.log(`  Life Coach 本地服务已启动`);
  console.log(`  本地访问: http://localhost:${PORT}`);
  console.log(`  模型: ${MODEL}（火山方舟 Responses API）`);
  console.log(`  超时: ${TIMEOUT_MS / 1000} 秒 | 温度: ${TEMPERATURE}`);
  console.log(`  Vercel 部署请使用 api/chat.js（见 README）`);
  console.log(`==============================================`);
});
