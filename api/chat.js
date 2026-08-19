/**
 * Vercel 无服务器函数：POST /api/chat
 * Vercel 会自动把 /api/chat.js 映射为 /api/chat 路由。
 * 复用 lib/chat.js 的流式代理逻辑；密匙 / 模型均从 Vercel 环境变量读取，
 * 代码中不包含任何硬编码密钥。
 */
const { handleChat } = require('../lib/chat');

/**
 * Vercel 无服务器入口：把请求交给统一的代理逻辑处理
 * （req/res 为 Node 风格的 IncomingMessage / ServerResponse，与本地兼容）
 */
module.exports = async function handler(req, res) {
  await handleChat(req, res);
};

/**
 * Vercel 函数配置：
 *  - supportsStreaming: 开启流式响应（SSE 逐字输出必需）
 *  - maxDuration: 提高执行时限到 60 秒（Hobby/免费版上限），
 *    避免较长的 AI 生成被平台提前截断；Pro 版可依需调大（上限 300s）
 */
module.exports.config = {
  supportsStreaming: true,
  maxDuration: 60,
};
