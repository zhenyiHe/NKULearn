/**
 * Life Coach 前端逻辑
 * 功能：
 *  - 发送消息并接收火山方舟 API 的流式（SSE）回复
 *  - 解析流式事件（response.output_text.delta 等），逐字显示 AI 回复
 *  - 内置简易 Markdown 渲染器，美化 AI 回复排版
 *  - 联网搜索提示、停止生成、快捷话题等交互
 */
(function () {
  'use strict';

  /* ========== DOM 元素引用 ========== */
  const chatArea = document.getElementById('chatArea');   // 聊天主区域（可滚动）
  const messagesEl = document.getElementById('messages'); // 消息列表
  const welcomeEl = document.getElementById('welcome');   // 欢迎界面
  const inputEl = document.getElementById('input');       // 输入框
  const sendBtn = document.getElementById('sendBtn');     // 发送按钮
  const stopBtn = document.getElementById('stopBtn');     // 停止按钮
  const statusEl = document.getElementById('status');     // 状态栏
  const statusText = document.getElementById('statusText');

  /* ========== 对话状态 ========== */
  let history = [];          // 对话历史（含 user / assistant 消息），随请求发给后端
  let isGenerating = false;  // 是否正在生成
  let activeController = null; // 当前请求的 AbortController（用于停止）
  let assistantText = '';    // 当前正在生成的助手消息文本
  let searchNeedsRetry = false; // 联网搜索未开通时，标记需改用普通回答重试
  let chatCleared = false;   // 生成中途被「清空对话」中断时，跳过收尾的历史保存

  /* ========== 本地持久化 ========== */
  const STORAGE_KEY = 'life-coach-history'; // localStorage 键名：保存对话历史（预览刷新后自动恢复）

  /* ========== 简易 Markdown 渲染 ========== */
  // 转义 HTML，防止注入
  function escapeHtml(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // 行内格式：行内代码、加粗、斜体、链接
  function inlineFormat(text) {
    // 行内代码（最先处理，避免与其它标记冲突）
    text = text.replace(/`([^`]+)`/g, '<code>$1</code>');
    // 加粗 **text**
    text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    // 斜体 *text*（避免误伤加粗）
    text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
    // 链接 [text](url)，仅允许 http/https
    text = text.replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
    );
    return text;
  }

  // 按行渲染 Markdown（支持代码块 / 标题 / 列表 / 引用 / 段落）
  function renderMarkdown(md) {
    if (!md) return '';
    const lines = md.split('\n');
    let html = '';
    let inCode = false;        // 是否在代码块内
    let codeBuf = [];          // 代码块内容缓存
    let listTag = null;        // 当前列表标签：'<ul>' 或 '<ol>'

    for (const line of lines) {
      // 代码块开始 / 结束
      if (/^```/.test(line)) {
        if (inCode) {
          html += '<pre><code>' + escapeHtml(codeBuf.join('\n')) + '</code></pre>';
          codeBuf = [];
          inCode = false;
        } else {
          inCode = true;
        }
        continue;
      }
      // 代码块内：原样保留内容
      if (inCode) { codeBuf.push(line); continue; }

      const trimmed = line.trim();
      // 空行：结束当前列表
      if (!trimmed) {
        if (listTag) { html += listTag === '<ul>' ? '</ul>' : '</ol>'; listTag = null; }
        continue;
      }

      // 标题（# ~ ######）
      const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
      if (heading) {
        const lvl = heading[1].length;
        html += '<h' + lvl + '>' + inlineFormat(escapeHtml(heading[2])) + '</h' + lvl + '>';
        continue;
      }

      // 无序列表
      const ul = /^[-*]\s+(.*)$/.exec(trimmed);
      if (ul) {
        if (listTag !== '<ul>') {
          if (listTag) html += '</ol>';
          html += '<ul>';
          listTag = '<ul>';
        }
        html += '<li>' + inlineFormat(escapeHtml(ul[1])) + '</li>';
        continue;
      }

      // 有序列表
      const ol = /^\d+\.\s+(.*)$/.exec(trimmed);
      if (ol) {
        if (listTag !== '<ol>') {
          if (listTag) html += '</ul>';
          html += '<ol>';
          listTag = '<ol>';
        }
        html += '<li>' + inlineFormat(escapeHtml(ol[1])) + '</li>';
        continue;
      }

      // 非列表行：先闭合列表
      if (listTag) { html += listTag === '<ul>' ? '</ul>' : '</ol>'; listTag = null; }

      // 引用块
      const quote = /^>\s?(.*)$/.exec(trimmed);
      if (quote) {
        html += '<blockquote>' + inlineFormat(escapeHtml(quote[1])) + '</blockquote>';
        continue;
      }

      // 普通段落
      html += '<p>' + inlineFormat(escapeHtml(trimmed)) + '</p>';
    }

    // 处理未闭合的代码块 / 列表
    if (inCode) { html += '<pre><code>' + escapeHtml(codeBuf.join('\n')) + '</code></pre>'; }
    if (listTag) { html += listTag === '<ul>' ? '</ul>' : '</ol>'; }
    return html;
  }

  /* ========== 消息渲染 ========== */
  // 创建一条消息的行结构
  function createMessageEl(role) {
    const isUser = role === 'user';
    const row = document.createElement('div');
    row.className = 'msg ' + role;

    // 头像
    const avatar = document.createElement('div');
    avatar.className = 'avatar ' + (isUser ? 'user' : 'coach');
    avatar.textContent = isUser ? '我' : '睿';
    avatar.setAttribute('aria-hidden', 'true');

    // 气泡容器
    const wrap = document.createElement('div');
    wrap.className = 'bubble-wrap';
    const bubble = document.createElement('div');
    bubble.className = 'bubble ' + (isUser ? 'user' : 'coach');
    wrap.appendChild(bubble);

    row.appendChild(avatar);
    row.appendChild(wrap);
    messagesEl.appendChild(row);
    return { row, bubble };
  }

  // 显示状态气泡（正在输入 / 正在搜索）
  function showStatusBubble(text, searching) {
    hideStatusBubble();
    const row = document.createElement('div');
    row.className = 'msg coach';
    row.id = 'statusBubbleRow';

    const avatar = document.createElement('div');
    avatar.className = 'avatar coach';
    avatar.textContent = '睿';
    avatar.setAttribute('aria-hidden', 'true');

    const statusBubble = document.createElement('div');
    statusBubble.className = 'status-bubble';
    statusBubble.id = 'statusBubble';

    if (searching) {
      // 搜索状态：旋转图标 + 文字
      const ico = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      ico.setAttribute('class', 'search-ico');
      ico.setAttribute('viewBox', '0 0 24 24');
      ico.setAttribute('width', '16');
      ico.setAttribute('height', '16');
      ico.innerHTML = '<path fill="currentColor" d="M16.32 14.9l5.39 5.4a1 1 0 0 1-1.42 1.4l-5.38-5.38a8 8 0 1 1 1.41-1.41zM10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z"/>';
      statusBubble.appendChild(ico);
      const span = document.createElement('span');
      span.textContent = text;
      statusBubble.appendChild(span);
    } else {
      // 输入状态：三个跳动的圆点
      const dots = document.createElement('span');
      dots.className = 'typing-dots';
      dots.innerHTML = '<i></i><i></i><i></i>';
      statusBubble.appendChild(dots);
      const span = document.createElement('span');
      span.textContent = text;
      statusBubble.appendChild(span);
    }

    row.appendChild(avatar);
    row.appendChild(statusBubble);
    messagesEl.appendChild(row);
    scrollToBottom();
  }

  // 隐藏状态气泡
  function hideStatusBubble() {
    const el = document.getElementById('statusBubbleRow');
    if (el) el.remove();
  }

  // 滚动到底部
  function scrollToBottom() {
    chatArea.scrollTop = chatArea.scrollHeight;
  }

  /* ========== 对话历史持久化 ========== */
  // 保存对话历史到 localStorage（页面刷新/预览重载后自动恢复，不丢失上下文）
  function saveHistory() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(history));
    } catch (e) { /* 存储不可用（如隐私模式）时静默忽略 */ }
  }

  // 页面加载时恢复本地保存的对话历史
  function restoreHistory() {
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    } catch (e) { saved = null; }
    if (!Array.isArray(saved) || saved.length === 0) return;

    // 过滤出合法的消息条目（防止脏数据）
    history = saved.filter(
      (m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string'
    );
    if (!history.length) return;

    // 按历史顺序重新渲染消息
    for (const m of history) {
      const el = createMessageEl(m.role);
      if (m.role === 'assistant') {
        el.bubble.innerHTML = renderMarkdown(m.content);
      } else {
        el.bubble.textContent = m.content;
      }
    }
    // 有历史对话则隐藏欢迎界面
    welcomeEl.hidden = true;
    scrollToBottom();
  }

  // 清空对话：停止生成、清空历史与存储、恢复欢迎界面
  function clearChat() {
    if (isGenerating && activeController) {
      chatCleared = true; // 标记：中断的收尾不要保存历史
      activeController.abort(); // 若正在生成，先停止
    }
    history = [];
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) { /* 忽略 */ }
    messagesEl.innerHTML = '';
    welcomeEl.hidden = false;
    inputEl.value = '';
    autoResize();
    updateSendBtn();
    scrollToBottom();
  }

  /* ========== 状态栏控制 ========== */
  function setThinking(on) {
    statusEl.classList.toggle('thinking', on);
    statusText.textContent = on ? '思考中' : '在线';
  }

  /* ========== 发送消息 ========== */
  function send() {
    const text = inputEl.value.trim();
    if (!text || isGenerating) return;

    // 隐藏欢迎界面
    welcomeEl.hidden = true;

    // 添加用户消息并渲染
    history.push({ role: 'user', content: text });
    saveHistory(); // 立即保存用户消息（刷新后不丢失）
    const userMsg = createMessageEl('user');
    userMsg.bubble.textContent = text;

    // 清空输入框
    inputEl.value = '';
    autoResize();
    inputEl.focus();

    // 显示"正在输入"状态气泡 + 状态栏
    setThinking(true);
    showStatusBubble('正在思考', false);
    updateSendBtn();

    // 开始流式请求
    generateReply();
  }

  // 发起流式请求；useTools=false 时不启用联网搜索（用于搜索未开通后的自动重试）
  async function generateReply(useTools = true) {
    isGenerating = true;
    chatCleared = false; // 新一轮生成开始，重置清空标记
    stopBtn.hidden = false;
    assistantText = '';
    searchNeedsRetry = false;
    const controller = new AbortController();
    activeController = controller;

    // 创建助手消息气泡（先显示打字指示）
    const coachMsg = createMessageEl('assistant');
    coachMsg.bubble.textContent = '';
    hideStatusBubble();

    let searching = false; // 是否正处于联网搜索中

    try {
      const resp = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: history, tools: useTools }),
        signal: controller.signal,
      });

      if (!resp.ok) {
        let msg = '请求失败（' + resp.status + '）';
        try {
          const data = await resp.json();
          if (data.error && data.error.message) msg = data.error.message;
        } catch (e) { /* 忽略解析错误 */ }
        throw new Error(msg);
      }

      // 读取流式响应体，逐块解析
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        // 按行拆分 SSE 数据（保留最后一段不完整行）
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const line of lines) {
          searching = handleSSELine(line, coachMsg, searching, useTools) || searching;
        }
      }
    } catch (err) {
      if (err.name !== 'AbortError' && !searchNeedsRetry) {
        // 非手动停止、且非搜索重试的异常：显示错误
        if (!assistantText) {
          coachMsg.bubble.textContent = '抱歉，我遇到了一点问题：' + err.message;
        }
      }
    } finally {
      // 结束生成：复位状态
      isGenerating = false;
      activeController = null;
      stopBtn.hidden = true;
      setThinking(false);
      hideStatusBubble();

      // 生成中途被「清空对话」中断：不保存任何历史，直接结束
      if (chatCleared) {
        chatCleared = false;
        return;
      }

      // 联网搜索未开通：保留提示气泡，并自动改用普通回答重试
      if (searchNeedsRetry) {
        searchNeedsRetry = false;
        coachMsg.bubble.textContent =
          '（联网搜索功能尚未在火山方舟账号开通，已自动改用普通回答。如需实时资讯，可在控制台开通 web search。）';
        coachMsg.bubble.classList.add('note');
        scrollToBottom();
        updateSendBtn();
        generateReply(false);
        return;
      }

      // 保存本轮生成结果到历史
      const finalText = assistantText.trim();
      if (finalText) {
        coachMsg.bubble.innerHTML = renderMarkdown(finalText);
        history.push({ role: 'assistant', content: finalText });
        saveHistory(); // 保存完整一轮对话（含助手回复）
      } else if (!coachMsg.bubble.textContent) {
        coachMsg.bubble.textContent = '（未收到回复，请重试）';
      }
      scrollToBottom();
      updateSendBtn();
    }
  }

  /**
   * 处理一行 SSE 数据
   * @returns {boolean} 是否处于搜索中
   */
  function handleSSELine(line, coachMsg, searching, useTools) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return searching;

    const data = trimmed.slice(5).trim();
    if (data === '[DONE]') return searching;

    // 解析 JSON 事件
    let evt;
    try { evt = JSON.parse(data); } catch (e) { return searching; }
    if (!evt || typeof evt.type !== 'string') return searching;

    switch (evt.type) {
      // 新增文本片段：逐字追加
      case 'response.output_text.delta':
        if (searching) {
          searching = false; // 进入正文，移除搜索提示气泡
          hideStatusBubble();
        }
        if (evt.delta) {
          assistantText += evt.delta;
          coachMsg.bubble.innerHTML = renderMarkdown(assistantText);
          scrollToBottom();
        }
        break;

      // 检测到联网搜索调用
      case 'response.output_item.added':
        if (evt.item && evt.item.type === 'web_search_call') {
          searching = true;
          coachMsg.bubble.textContent = '';
          showStatusBubble('正在联网搜索…', true);
        }
        break;

      // 生成失败
      case 'response.failed':
        const msg =
          (evt.response && evt.response.error && evt.response.error.message) ||
          '生成失败，请重试';
        // 联网搜索未开通：标记自动重试（仅当本轮启用了搜索且尚未生成正文）
        const isSearchActivationErr =
          /web\s?search/i.test(msg) && /(not\s*activated|activate|未开通|开通)/i.test(msg);
        if (isSearchActivationErr && useTools && !assistantText) {
          searchNeedsRetry = true;
        } else if (!assistantText) {
          coachMsg.bubble.textContent = '抱歉，' + msg;
        }
        break;

      // 其它可能出现的搜索相关事件
      default:
        if (evt.type.indexOf('web_search') !== -1) {
          if (!searching) {
            searching = true;
            coachMsg.bubble.textContent = '';
            showStatusBubble('正在联网搜索…', true);
          }
        }
        break;
    }
    return searching;
  }

  /* ========== 停止生成 ========== */
  function stop() {
    if (activeController) activeController.abort();
  }

  /* ========== 输入框自动增高 ========== */
  function autoResize() {
    inputEl.style.height = 'auto';
    inputEl.style.height = Math.min(inputEl.scrollHeight, 140) + 'px';
  }

  // 发送按钮可用状态
  function updateSendBtn() {
    sendBtn.disabled = isGenerating || !inputEl.value.trim();
  }

  /* ========== 事件绑定 ========== */
  // 发送按钮点击
  sendBtn.addEventListener('click', send);

  // 清空对话按钮点击
  document.getElementById('clearBtn').addEventListener('click', clearChat);

  // 停止按钮点击
  stopBtn.addEventListener('click', stop);

  // 输入框：Enter 发送（Shift+Enter 换行）
  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  });

  // 输入框输入时：自动增高 + 更新按钮状态
  inputEl.addEventListener('input', () => {
    autoResize();
    updateSendBtn();
  });

  // 快捷话题点击
  document.getElementById('suggestions').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    inputEl.value = chip.dataset.text;
    autoResize();
    send();
  });

  // 初始化按钮状态
  updateSendBtn();

  // 恢复本地保存的历史对话（页面刷新 / 预览重载后不丢上下文）
  restoreHistory();
})();
