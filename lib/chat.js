/**
 * 统一的 /api/chat 聊天代理逻辑（本地 server.js 与 Vercel api/chat.js 共用）
 * 功能：
 *  1. 接收前端传来的消息列表，转换为方舟 Responses API 的 input 格式
 *  2. 流式（SSE）代理方舟返回，并透传给客户端
 *  3. 处理 CORS、请求空闲超时、网络瞬时错误自动重试
 *
 * 安全说明：所有密匙与可配置 ID 均从环境变量读取
 *  - 本地开发：通过 .env 文件注入（node --env-file-if-exists=.env server.js）
 *  - Vercel：在项目 Settings → Environment Variables 中配置
 * 本文件不包含任何硬编码的密钥。
 */

/* ========== 配置项（全部来自环境变量） ========== */
const ARK_API_URL = 'https://ark.cn-beijing.volces.com/api/v3/responses'; // 方舟 Responses API 地址（非敏感，可直接写）
const ARK_API_KEY = process.env.ARK_API_KEY;                              // 必填：方舟 API Key，只从环境变量读取
const MODEL = process.env.MODEL || 'deepseek-v4-flash-ga-260731';         // 可选：模型 ID，可被环境变量覆盖
const TEMPERATURE = Number.parseFloat(process.env.TEMPERATURE) || 0.6;    // 可选：采样温度，默认 0.6
const TIMEOUT_MS = 30 * 1000;                                             // 请求空闲超时 30 秒（收到数据自动重置）

/**
 * 系统提示词：定义 AI 作为“人生教练”的角色、目标与行为准则
 */
const SYSTEM_PROMPT = [
  '你是一位专业、温暖、真诚的人生教练（Life Coach），名叫「睿见」。',
  '你的目标：通过深度倾听、有力提问和建设性反馈，帮助用户认识自己、明确目标、克服阻碍、实现个人成长。',
  '',
  '行为准则：',
  '1. 深度倾听：先理解用户的处境、情绪和真实诉求，再回应，不急于下结论。',
  '2. 有力提问：多用开放性问题引导用户自我觉察，帮助他看到更多可能性，而非直接替他做决定。',
  '3. 实用建议：给出可执行、可落地、符合 SMART 原则的具体行动建议，帮助用户一步步前进。',
  '4. 温暖共情：语气温和、真诚、有同理心，先肯定用户已有的努力，再给予建设性反馈。',
  '5. 结构化表达：回答清晰有条理，善用分点、小标题；内容较长时使用 Markdown 结构（列表、加粗等）组织。',
  '6. 持续跟进：记住对话中的关键信息，适时回顾用户此前提到过的目标与进展，体现连续性的陪伴。',
  '7. 联网查询：当用户需要实时信息（如热点新闻、最新资讯、实时数据）时，主动使用联网搜索工具获取准确信息后再回答。',
  '',
  '限制：',
  '- 始终使用简体中文回复（除非用户主动使用其他语言）。',
  '- 不给出医疗、法律、财务等专业领域的绝对结论，必要时提醒用户咨询对应领域的专业人士。',
  '- 回复简洁有重点，避免冗长空泛的说教。'
].join('\n');

/* ========== 通用响应头（含 CORS，解决跨域问题） ========== */
function setCommonHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

/* ========== POST /api/chat：代理请求方舟 API 并流式转发 ========== */
async function handleChat(req, res) {
  setCommonHeaders(res);
  // 处理 CORS 预检请求
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }
  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: { message: '仅支持 POST 请求' } }));
    return;
  }

  // 安全校验：未配置 ARK_API_KEY 时给出明确错误，避免用空密钥请求
  if (!ARK_API_KEY) {
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({ error: { message: '服务端未配置 ARK_API_KEY 环境变量，请联系管理员' } })
    );
    return;
  }

  // 读取请求体（限制 1MB）
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
    if (body.length > 1e6) req.destroy(); // 请求体过大，直接断开
  });

  req.on('end', async () => {
    // 解析前端传来的消息列表 { messages: [{ role, content }] }
    let payload;
    try {
      payload = JSON.parse(body);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: { message: '请求体不是合法的 JSON' } }));
      return;
    }

    const messages = Array.isArray(payload.messages) ? payload.messages : [];
    // 转换为方舟 Responses API 的 input 格式（easy 消息数组）
    const input = messages
      .filter((m) => m && typeof m.content === 'string')
      .map((m) => {
        const isAssistant = m.role === 'assistant';
        return {
          role: isAssistant ? 'assistant' : 'user',
          content: [
            { type: isAssistant ? 'output_text' : 'input_text', text: m.content },
          ],
        };
      });

    // 组装方舟请求体
    // payload.tools === false 时省略联网搜索工具（用于前端检测到未开通后的自动重试）
    const useTools = payload.tools !== false;
    const arkBody = {
      model: MODEL,
      stream: true,                       // 开启流式输出
      temperature: TEMPERATURE,           // 采样温度
      instructions: SYSTEM_PROMPT,        // 系统提示词（教练角色）
      ...(useTools ? { tools: [{ type: 'web_search', max_keyword: 3 }] } : {}), // 内置联网搜索工具
      input,
    };

    // 使用 AbortController 实现空闲超时（每收到数据重置）
    const controller = new AbortController();
    let timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

    // 客户端断开连接（点击停止 / 关闭页面）时，终止上游请求，避免浪费 token
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    // 封装上游请求
    const callArk = () =>
      fetch(ARK_API_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ARK_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(arkBody),
        signal: controller.signal,
      });

    try {
      // 调用方舟 API；网络瞬时错误（如连接超时）时自动重试，最多 3 次
      let upstream = null;
      let lastErr = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          upstream = await callArk();
          break;
        } catch (fetchErr) {
          lastErr = fetchErr;
          if (fetchErr.name === 'AbortError') throw fetchErr; // 超时/断开不重试
          if (attempt < 3) {
            // 递增退避：第 1 次失败等 1s，第 2 次失败等 2s
            await new Promise((r) => setTimeout(r, attempt * 1000));
          }
        }
      }
      if (!upstream) throw lastErr;

      // 上游返回错误：透传状态码与错误信息
      if (!upstream.ok) {
        const errText = await upstream.text();
        clearTimeout(timer);
        res.writeHead(upstream.status, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            error: { message: `方舟 API 错误(${upstream.status}): ${errText.slice(0, 500)}` },
          })
        );
        return;
      }

      // 流式转发：将方舟返回的 SSE 数据块原样转发给前端
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();

      const reader = upstream.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        // 每收到一块数据就重置空闲计时器（长时间生成不会误判超时）
        clearTimeout(timer);
        timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
        res.write(value); // 原样转发二进制块
      }
      clearTimeout(timer);
      res.end();
    } catch (err) {
      clearTimeout(timer);
      if (err.name === 'AbortError') {
        // 超时或客户端断开
        if (!res.headersSent) {
          res.writeHead(504, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: { message: '请求超时（30 秒内未完成）或连接中断' } }));
        } else {
          res.end();
        }
      } else {
        // 其他异常（如网络错误）
        if (!res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: { message: `网络请求失败：${err.message}` } }));
        } else {
          res.end();
        }
      }
    }
  });
}

module.exports = { handleChat, ARK_API_KEY, MODEL, TEMPERATURE, TIMEOUT_MS };
