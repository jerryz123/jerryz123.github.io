const DEFAULT_MODEL = 'gpt-6.2-sol';
const DEFAULT_REQUEST_PROFILE = Object.freeze({
  reasoning: Object.freeze({ effort: 'low' }),
  text: Object.freeze({ verbosity: 'medium' }),
});

function getRequestProfile() {
  const out = {};
  if (DEFAULT_REQUEST_PROFILE.reasoning) out.reasoning = { ...DEFAULT_REQUEST_PROFILE.reasoning };
  if (DEFAULT_REQUEST_PROFILE.text) out.text = { ...DEFAULT_REQUEST_PROFILE.text };
  return out;
}

function buildChatRequest(history) {
  const payload = { messages: history };
  const profile = getRequestProfile();
  if (profile.reasoning) payload.reasoning = profile.reasoning;
  if (profile.text) payload.text = profile.text;
  return payload;
}

function getRequestFingerprint() {
  const profile = getRequestProfile();
  return {
    model: DEFAULT_MODEL,
    reasoning: profile.reasoning || null,
    text: profile.text || null,
  };
}

/* ChatGPT-style homepage interactions with a streaming backend. */
(function () {
  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => Array.from(el.querySelectorAll(sel));

  const chatList = $('#chatList');
  const messages = $('#messages');
  const prompt = $('#prompt');
  const form = $('#composerForm');
  const sendBtn = $('#sendBtn');
  const newChatBtn = $('#newChatBtn');
  const contentSection = document.getElementById('content');
  const jumpLatest = $('#jumpLatest');
  const app = $('#app');
  const mainPanel = $('#mainPanel');
  const chatSidebar = $('#chatSidebar');
  const historyToggle = $('#historyToggle');
  const historyClose = $('#historyClose');
  const historyBackdrop = $('#historyBackdrop');
  const mobileLayout = window.matchMedia('(max-width: 760px)');
  const styleSuggestionsEl = document.querySelector('.style-suggestions');
  const messageViews = new WeakMap();
  let followLatest = true;
  // Track selected writing style (exclusive)
  let selectedStyle = null;

  function clearSelectedStyle() {
    selectedStyle = null;
    try {
      if (styleSuggestionsEl) {
        styleSuggestionsEl.querySelectorAll('.style-suggestion[aria-pressed="true"]').forEach(b => b.setAttribute('aria-pressed', 'false'));
      }
    } catch {}
  }

  // Style suggestions: pick four from a single pool
  const STYLE_POOL = [
      "A Haiku",
      "A Personnel Dossier",
      "A FAQ",
      "Release Notes",
      "A Unix man page",
      "A Design Doc",
      "A Stack Trace",
      "A Compiler Error",
      "Chisel RTL",
      "A Socratic Dialogue",
      "A Pull Request",
      "A Github Issue",
      "A CHANGELOG",
      "A README",
      "A ELI5",
      "A Rogue AI",
      "Snoopy",
      "R2-D2",
      "Dr. Doofenshmirtz",
      "Emperor Palpatine",
      "A ASCII diagram",
      "A TL;DR",
  ];

  function renderStyleSuggestions() {
    if (!styleSuggestionsEl) return;
    const items = STYLE_POOL.slice();
    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [items[i], items[j]] = [items[j], items[i]];
    }
    const picks = items.slice(0, Math.min(4, items.length));
    styleSuggestionsEl.innerHTML = picks.map(t => {
      const active = selectedStyle === t;
      const title = escapeHtml(t);
      return `<button class="suggestion style-suggestion" type="button" aria-pressed="${active}" title="${title}">${title}</button>`;
    }).join('');
  }

  const API_BASE = (window.API_BASE || '').replace(/\/$/, '');
  // System prompt now lives in the backend (Cloudflare Worker)

  const STORAGE_KEY = 'jz_site_chats_v1';
  const CACHE_KEY = 'jz_site_reply_cache_v3';
  const CURRENT_KEY = 'jz_site_current_chat_v1';
  // Re-enable persistence in localStorage
  const store = {
    load() {
      try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || []; }
      catch { return []; }
    },
    save(chats) {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(chats)); } catch {}
    }
  };

  let chats = store.load();
  // Reply cache: maps conversation hash -> assistant content
  const cache = {
    load() { try { return JSON.parse(localStorage.getItem(CACHE_KEY)) || {}; } catch { return {}; } },
    save(obj) { try { localStorage.setItem(CACHE_KEY, JSON.stringify(obj)); } catch {} },
  };
  let replyCache = cache.load();

  // If a chat ended with a pending placeholder (e.g., refresh mid-request), drop the Thinking… text
  for (const c of chats) {
    if (!c || !Array.isArray(c.msgs) || c.msgs.length === 0) continue;
    const last = c.msgs[c.msgs.length - 1];
    if (last.who === 'assistant' && last.text === 'Thinking…') {
      last.text = '';
    }
    for (const msg of c.msgs) {
      if (msg && msg.who === 'assistant' && typeof msg.text === 'string' && msg.summary) {
        msg.text = stripTrailingSummary(msg.text, msg.summary);
      }
    }
  }
  // Restore last active chat id; if not found, show landing
  let currentId = null;
  try {
    const savedId = localStorage.getItem(CURRENT_KEY) || '';
    if (savedId && chats.some(c => c.id === savedId)) currentId = savedId;
  } catch {}

  function uid() { return Math.random().toString(36).slice(2, 10); }

  function startsAtBio(chat) {
    return chat?.kind === 'about' && chat.msgs.length === 2;
  }

  followLatest = !startsAtBio(chats.find(chat => chat.id === currentId));

  function activateChat(chat) {
    currentId = chat.id;
    try { localStorage.setItem(CURRENT_KEY, currentId); } catch {}
    followLatest = !startsAtBio(chat);
    if (!followLatest) contentSection.scrollTop = 0;
    renderAll();
  }

  const aboutLink = $('#aboutChat');
  const aboutMarkup = { ALLOWED_TAGS: ['a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'ul', 'ol', 'li', 'strong', 'em', 'br'], ALLOWED_ATTR: ['href'] };
  aboutLink.addEventListener('click', async (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !window.DOMPurify) return;
    event.preventDefault();
    if (aboutLink.hasAttribute('aria-busy')) return;
    aboutLink.setAttribute('aria-busy', 'true');
    try {
      const response = await fetch(aboutLink.href, { mode: 'same-origin' });
      if (!response.ok) throw new Error(`About page returned ${response.status}`);
      const page = new DOMParser().parseFromString(await response.text(), 'text/html');
      const article = page.querySelector('main');
      if (!article) throw new Error('About article is missing');

      const bioHtml = window.DOMPurify.sanitize(article.innerHTML, aboutMarkup);
      const bio = document.createElement('template');
      bio.innerHTML = bioHtml;
      for (const block of bio.content.querySelectorAll('h1, h2, h3, h4, h5, h6, p, li, br')) block.before('\n');
      for (const link of bio.content.querySelectorAll('a[href]')) {
        const href = link.getAttribute('href');
        if (link.textContent.trim() !== href) link.after(` (${href})`);
      }
      const text = bio.content.textContent.split('\n').map(line => line.trim()).filter(Boolean).join('\n');
      if (!text) throw new Error('About article is empty');
      if (currentId) return;

      const reply = { who: 'assistant', text, bioHtml };
      const chat = {
        id: uid(),
        title: 'About Jerry Zhao',
        kind: 'about',
        msgs: [
          { who: 'user', text: 'Tell me about Jerry Zhao.', hidden: true },
          reply,
        ],
      };
      chats.unshift(chat);
      store.save(chats);
      activateChat(chat);
      contentSection.focus({ preventScroll: true });
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) revealBio(reply);
    } catch {
      if (!currentId) window.location.assign(aboutLink.href);
    } finally {
      aboutLink.removeAttribute('aria-busy');
    }
  });

  function revealBio(reply) {
    const { bubble } = messageViews.get(reply);
    const source = document.createDocumentFragment();
    source.append(...bubble.childNodes);
    const words = [];
    const walker = document.createTreeWalker(source, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      for (const word of node.data.matchAll(/\S+\s*/g)) {
        words.push({ node, end: word.index + word[0].length });
      }
    }
    if (!words.length) {
      bubble.append(source);
      return;
    }

    const range = document.createRange();
    range.setStart(source, 0);
    const start = performance.now();
    const duration = Math.min(3600, Math.max(1200, words.length * 6));
    let visible = 0;
    followLatest = true;
    bubble.setAttribute('aria-busy', 'true');

    function reveal(now) {
      if (!bubble.isConnected) return;
      const count = Math.min(words.length, Math.max(1, Math.floor((now - start) / duration * words.length)));
      if (count === words.length) {
        bubble.replaceChildren(source);
        bubble.removeAttribute('aria-busy');
        syncLatest();
        return;
      }
      if (count !== visible) {
        const { node, end } = words[count - 1];
        range.setEnd(node, end);
        bubble.replaceChildren(range.cloneContents());
        visible = count;
        syncLatest();
      }
      requestAnimationFrame(reveal);
    }
    reveal(start);
  }

  function renderSidebar() {
    chatList.innerHTML = '';
    if (!chats.length) {
      const empty = document.createElement('p');
      empty.className = 'chat-list__empty';
      empty.textContent = 'No chats yet';
      chatList.appendChild(empty);
    }
    chats.forEach(chat => {
      const a = document.createElement('button');
      a.className = 'chat-item';
      a.type = 'button';
      a.setAttribute('data-id', chat.id);
      a.innerHTML = `
        <span class="chat-item__title">${escapeHtml(chat.title || 'Untitled')}</span>
      `;
      if (chat.id === currentId) a.setAttribute('aria-current', 'true');
      a.addEventListener('click', () => {
        activateChat(chat);
        if (historyToggle.getAttribute('aria-expanded') === 'true') setHistoryOpen(false);
        else chatList.querySelector('[aria-current="true"]')?.focus();
      });
      chatList.appendChild(a);
    });
  }

  function renderMessages() {
    const chat = chats.find(c => c.id === currentId);
    messages.replaceChildren(...(chat ? chat.msgs.filter(msg => !msg.hidden).map(messageElement) : []));
  }

  function messageElement(msg) {
    const element = document.createElement('article');
    const isAssistant = msg.who === 'assistant';
    element.className = isAssistant ? 'msg assistant' : 'msg user';
    element.innerHTML = `
      <div class="who">${isAssistant ? 'Jerry’s site' : 'You'}</div>
      <div class="bubble"></div>
      ${isAssistant ? '<p class="reply-files" hidden></p><details class="reply-summary" hidden><summary>Reasoning summary</summary><div class="bubble"></div></details>' : ''}
    `;
    const bubble = element.querySelector('.bubble');
    const summary = element.querySelector('.reply-summary');
    const files = element.querySelector('.reply-files');
    messageViews.set(msg, { element, bubble, summary, files });
    if (isAssistant) paintReply(msg);
    else bubble.textContent = msg.text || '';
    return element;
  }

  function paintReply(msg) {
    const view = messageViews.get(msg);
    if (!view) return;
    const { bubble, summary, files } = view;
    if (view.text !== msg.text || view.error !== msg.error || view.citations !== msg.citations) {
      const pending = msg.text === 'Thinking…';
      bubble.classList.toggle('thinking', pending);
      bubble.classList.toggle('reply-error', Boolean(msg.error));
      if (pending) bubble.textContent = 'Preparing a reply…';
      else if (msg.bioHtml && window.DOMPurify) bubble.innerHTML = window.DOMPurify.sanitize(msg.bioHtml, aboutMarkup);
      else renderCitedReply(bubble, msg.text || '', msg.citations);
      view.text = msg.text;
      view.error = msg.error;
    }
    if (view.citations !== msg.citations) {
      const citations = Array.isArray(msg.citations) ? msg.citations : [];
      const names = [...new Set(citations
        .filter(c => c?.type === 'file_citation' && typeof c.filename === 'string')
        .map(c => c.filename.trim()).filter(Boolean))];
      files.hidden = !names.length;
      files.textContent = names.length ? `Files cited: ${names.join(', ')}` : '';
      view.citations = msg.citations;
    }
    if (view.summaryText !== msg.summary) {
      summary.hidden = !msg.summary;
      summary.querySelector('.bubble').innerHTML = renderMarkdown(msg.summary || '');
      view.summaryText = msg.summary;
    }
  }

function coerceSummaryText(val) {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (Array.isArray(val)) return val.map(coerceSummaryText).join('');
  if (typeof val === 'object') {
    if (typeof val.text === 'string') return val.text;
    if (Array.isArray(val.summary)) return val.summary.map(coerceSummaryText).join('');
    if (Array.isArray(val.summary_delta)) return val.summary_delta.map(coerceSummaryText).join('');
    if (typeof val.delta === 'string') return val.delta;
    if (Array.isArray(val.delta)) return val.delta.map(coerceSummaryText).join('');
  }
  return '';
}

function stripTrailingSummary(text, summary) {
  if (!text || !summary) return text || '';
  const cleanedSummary = summary.trim();
  if (!cleanedSummary) return text;
  const idx = text.lastIndexOf(cleanedSummary);
  if (idx === -1) return text;
  const tailStart = idx;
  const tail = text.slice(tailStart);
  // Require the summary to be at the end (allowing trailing whitespace)
  const tailRemainder = tail.replace(cleanedSummary, '');
  if (/^\s*$/.test(tailRemainder)) {
    return text.slice(0, tailStart).replace(/\s+$/, '');
  }
  return text;
}

  function setTitleFromFirstUserLine(chat) {
    if (chat.kind === 'about') return;
    const firstUser = chat.msgs.find(m => m.who === 'user');
    if (firstUser) chat.title = truncate(firstUser.text.replace(/\n/g, ' '), 36);
  }

  function renderAll() {
    renderSidebar();
    renderMessages();
    const started = !!currentId; // landing when no active chat
    mainPanel.classList.toggle('is-landing', !started);
    if (!started) {
      renderStyleSuggestions();
    } else {
      // Leaving landing: clear any active style
      if (selectedStyle) clearSelectedStyle();
    }
    if (contentSection) contentSection.classList.toggle('hide-welcome', started);
    syncLatest();
  }

  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }
  function truncate(s, n) { return s.length > n ? s.slice(0, n - 1) + '…' : s; }

  async function onSubmit(e) {
    e.preventDefault();
    const baseText = prompt.value.trim();
    if (!baseText) return;
    let text = baseText;
    if (selectedStyle) {
      text = `${baseText} In the style of ${selectedStyle}`;
      // Clear active style once leaving landing via send
      clearSelectedStyle();
    }

    let chat = chats.find(c => c.id === currentId);
    if (!chat) {
      // Create a new chat when sending from the landing page
      chat = { id: uid(), title: 'New chat', msgs: [] };
      chats.unshift(chat);
      currentId = chat.id;
      try { localStorage.setItem(CURRENT_KEY, currentId); } catch {}
    }
    followLatest = true;
    chat.msgs.push({ who: 'user', text });
    setTitleFromFirstUserLine(chat);
    // Persist the user message immediately
    store.save(chats);

    // Check cache: if we already have a reply for this exact conversation state, reuse it
    const key = convoKey(chat, false);
    if (replyCache[key]) {
      const cached = replyCache[key];
      const cachedText = typeof cached === 'string' ? cached : (cached && typeof cached === 'object' ? cached.text || '' : '');
      const cachedSummary = cached && typeof cached === 'object' ? cached.summary || '' : '';
      const citations = Array.isArray(cached?.citations) ? cached.citations : undefined;
      chat.msgs.push({ who: 'assistant', text: cachedText, summary: cachedSummary, citations });
      store.save(chats);
      prompt.value = '';
      sendBtn.disabled = true;
      autosize();
      renderAll();
      return;
    }

    // Placeholder assistant bubble; show Thinking… until first tokens arrive
    const reply = { who: 'assistant', text: 'Thinking…', summary: '' };
    chat.msgs.push(reply);

    prompt.value = '';
    sendBtn.disabled = true;
    autosize();
    renderAll();

    try {
      await streamCompletion(chat, reply, key);
    } catch (err) {
      console.error('Chat request failed', err);
      reply.text = 'The reply could not be completed. Please try sending your message again.';
      reply.error = true;
      delete reply.citations;
      updateStreamingReply(reply);
    } finally {
      sendBtn.disabled = !prompt.value.trim();
    }
  }

  function updateStreamingReply(reply) {
    if (!messageViews.get(reply)?.element.isConnected) return;
    paintReply(reply);
    syncLatest();
  }

  async function streamCompletion(chat, reply, key) {
    if (!API_BASE) throw new Error('API_BASE is not set. Edit config.js.');
    const res = await fetch(`${API_BASE}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildChatRequest(buildHistoryForAPI(chat))),
    });
    if (!res.ok) {
      const text = await safeText(res);
      throw new Error(`HTTP ${res.status}: ${text.slice(0, 500)}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let text = '';
    let finished = false;
    let paintFrame = null;

    while (!finished) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      if (done && buffer) lines.push(buffer);
      for (const line of lines) {
        if (!line.trimStart().startsWith('data:')) continue;
        const data = line.trimStart().slice(5).trim();
        if (data === '[DONE]') {
          finished = true;
          break;
        }
        let event;
        try { event = JSON.parse(data); } catch { continue; }
        if (!event) continue;
        if (typeof event.answer?.text === 'string') {
          text = event.answer.text;
          reply.text = text;
          if (Array.isArray(event.answer.citations)) reply.citations = event.answer.citations;
          continue;
        }
        const summaryDelta = coerceSummaryText(event.summary_delta || event.delta?.summary || event.data?.summary_delta);
        const summary = coerceSummaryText(event.summary).trim();
        const delta = event.choices?.[0]?.delta?.content;
        if (summaryDelta) {
          reply.summary += summaryDelta;
        } else if (summary) {
          reply.summary = summary;
          text = stripTrailingSummary(text, summary);
          if (reply.text !== 'Thinking…') reply.text = text;
        } else if (delta) {
          text += delta;
          reply.text = text;
        }
      }
      if (!finished && !done && paintFrame === null) {
        paintFrame = requestAnimationFrame(() => {
          paintFrame = null;
          updateStreamingReply(reply);
        });
      }
      if (done) finished = true;
    }

    if (paintFrame !== null) cancelAnimationFrame(paintFrame);
    reply.text = stripTrailingSummary(text, reply.summary);
    updateStreamingReply(reply);
    if (chats.includes(chat)) {
      replyCache[key] = { text: reply.text, summary: reply.summary, citations: reply.citations };
      cache.save(replyCache);
      store.save(chats);
    }
  }

  function stripCitationMarkers(text) {
    const prefixes = ['filecite\uE202', 'cite\uE202'];
    return text.replace(/\uE200([^\uE200\uE201\r\n]*)(\uE201|$)/g, (marker, body, end) => {
      const isCitation = prefixes.some(prefix => body.startsWith(prefix) || (!end && prefix.startsWith(body)));
      return isCitation ? '' : marker;
    });
  }

  function renderCitedReply(bubble, text, citations = []) {
    if (!Array.isArray(citations) || !citations.some(c => c?.type === 'url_citation')) {
      bubble.innerHTML = renderMarkdown(text);
      return;
    }
    const chars = Array.from(text);
    const links = [];
    const inserts = new Map();
    const seen = new Set();
    for (const citation of citations) {
      if (citation?.type !== 'url_citation' || typeof citation.url !== 'string') continue;
      let url;
      try { url = new URL(citation.url); } catch { continue; }
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) continue;
      const end = Number.isInteger(citation.end) && citation.end > 0 ? citation.end : chars.length;
      const newline = chars.indexOf('\n', end - 1);
      const position = newline < 0 ? chars.length : newline;
      const key = `${position}:${url.href}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const number = links.length + 1;
      const link = document.createElement('a');
      link.className = 'web-citation';
      link.href = url.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = `[${number}]`;
      link.title = citation.title || url.hostname;
      link.setAttribute('aria-label', `Source ${number}: ${link.title}`);
      links.push(link);
      inserts.set(position, (inserts.get(position) || '') + ` \uE210${number}\uE211`);
    }

    // Clean raw markers before inserting placeholders, keeping the original citation offsets.
    let start = 0;
    let markedText = '';
    for (const [position, markers] of [...inserts].sort(([a], [b]) => a - b)) {
      markedText += stripCitationMarkers(chars.slice(start, position).join('')) + markers;
      start = position;
    }
    bubble.innerHTML = renderMarkdown(markedText + chars.slice(start).join(''));
    if (!links.length) return;

    // Insert validated links as DOM nodes so source metadata never becomes HTML or Markdown.
    const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) {
      if (walker.currentNode.data.includes('\uE210')) nodes.push(walker.currentNode);
    }
    for (const node of nodes) {
      const parts = node.data.split(/(\uE210\d+\uE211)/);
      const excluded = node.parentElement.closest('a, code, pre');
      const fragment = document.createDocumentFragment();
      parts.forEach((part, i) => {
        if (i % 2 === 0) fragment.append(part);
        else {
          const link = links[Number(part.slice(1, -1)) - 1];
          if (link && !excluded) fragment.append(link);
        }
      });
      node.replaceWith(fragment);
    }
    const remaining = links.filter(link => !bubble.contains(link));
    if (remaining.length) {
      const sources = document.createElement('p');
      sources.textContent = 'Web sources: ';
      sources.append(...remaining);
      bubble.append(sources);
    }
  }

  function renderMarkdown(text) {
    text = stripCitationMarkers(text);
    try {
      if (window.marked && window.DOMPurify) {
        return window.DOMPurify.sanitize(window.marked.parse(text));
      }
    } catch {}
    return escapeHtml(text || '');
  }

  function isNearLatest() {
    return contentSection.scrollHeight - contentSection.clientHeight - contentSection.scrollTop <= 24;
  }

  function updateJumpButton() {
    jumpLatest.hidden = !currentId || isNearLatest();
    if (jumpLatest.hidden && document.activeElement === jumpLatest) {
      contentSection.focus({ preventScroll: true });
    }
  }

  function syncLatest() {
    if (currentId && followLatest) contentSection.scrollTop = contentSection.scrollHeight;
    updateJumpButton();
  }

  contentSection.addEventListener('scroll', () => {
    if (!currentId) return;
    followLatest = isNearLatest();
    updateJumpButton();
  }, { passive: true });
  jumpLatest.addEventListener('click', () => {
    contentSection.focus({ preventScroll: true });
    followLatest = true;
    syncLatest();
  });
  const chatResize = new ResizeObserver(syncLatest);
  chatResize.observe(contentSection);
  chatResize.observe(messages);

  async function fetchCompletion(chat) {
    if (!API_BASE) throw new Error('API_BASE is not set. Edit config.js.');
    // Build chat history into OpenAI format
    const history = buildHistoryForAPI(chat);
    const res = await fetch(`${API_BASE}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildChatRequest(history)),
    });
    if (!res.ok) {
      const t = await safeText(res);
      throw new Error(`HTTP ${res.status}: ${t.slice(0, 500)}`);
    }
    const data = await res.json();
    return data;
  }

  async function safeText(res) {
    try { return await res.text(); } catch { return ''; }
  }

  function autosize() {
    prompt.style.height = 'auto';
    prompt.style.height = prompt.scrollHeight + 'px';
  }

  function setHistoryOpen(open, restoreFocus = true) {
    const wasOpen = historyToggle.getAttribute('aria-expanded') === 'true';
    chatSidebar.classList.toggle('is-open', open);
    historyToggle.setAttribute('aria-expanded', String(open));
    chatSidebar.inert = mobileLayout.matches && !open;
    mainPanel.inert = open;
    if (open) {
      chatSidebar.setAttribute('role', 'dialog');
      chatSidebar.setAttribute('aria-modal', 'true');
      historyClose.focus({ preventScroll: true });
    } else {
      chatSidebar.removeAttribute('role');
      chatSidebar.removeAttribute('aria-modal');
      if (wasOpen && restoreFocus) historyToggle.focus();
    }
  }

  historyToggle.addEventListener('click', () => setHistoryOpen(true));
  historyClose.addEventListener('click', () => setHistoryOpen(false));
  historyBackdrop.addEventListener('click', () => setHistoryOpen(false));
  chatSidebar.addEventListener('keydown', (event) => {
    if (historyToggle.getAttribute('aria-expanded') !== 'true') return;
    if (event.key === 'Escape') {
      event.preventDefault();
      setHistoryOpen(false);
    } else if (event.key === 'Tab') {
      const controls = [...chatSidebar.querySelectorAll('button, a[href], summary')]
        .filter(control => control.getClientRects().length);
      const first = controls[0];
      const last = controls.at(-1);
      if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    }
  });

  function syncMobileViewport() {
    const viewport = window.visualViewport;
    if (mobileLayout.matches && viewport?.scale === 1) {
      app.style.setProperty('--mobile-viewport-height', `${viewport.height}px`);
    } else {
      app.style.removeProperty('--mobile-viewport-height');
    }
  }

  window.visualViewport?.addEventListener('resize', syncMobileViewport);
  mobileLayout.addEventListener('change', () => {
    const wasOpen = historyToggle.getAttribute('aria-expanded') === 'true';
    const focusInSidebar = chatSidebar.contains(document.activeElement);
    setHistoryOpen(false, false);
    if (mobileLayout.matches && focusInSidebar) historyToggle.focus();
    if (!mobileLayout.matches && wasOpen) newChatBtn.focus();
    syncMobileViewport();
  });
  chatSidebar.inert = mobileLayout.matches;
  syncMobileViewport();

  function goToLanding(focusComposer = true) {
    currentId = null;
    try { localStorage.setItem(CURRENT_KEY, ''); } catch {}
    // Re-roll the style suggestions when returning to the landing view
    clearSelectedStyle();
    renderStyleSuggestions();
    renderAll();
    setHistoryOpen(false, !focusComposer);
    if (focusComposer) prompt.focus();
  }

  $('#brandHome').addEventListener('click', () => goToLanding(!mobileLayout.matches));
  $('#mobileHome').addEventListener('click', () => goToLanding(false));

  // Clear chats button
  const clearBtn = document.getElementById('clearChatsBtn');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      if (!chats.length || !window.confirm('Clear all chats on this device?')) return;
      chats = [];
      currentId = null;
      store.save(chats);
      try { localStorage.setItem(CURRENT_KEY, ''); } catch {}
      // Also clear the reply cache
      replyCache = {};
      cache.save(replyCache);
      renderAll();
      clearBtn.focus();
    });
  }

  // Style suggestions: toggle single selected style; applied on send
  if (styleSuggestionsEl) {
    styleSuggestionsEl.addEventListener('click', (e) => {
      e.preventDefault();
      const btn = e.target.closest('.style-suggestion');
      if (!btn) return;
      const style = btn.textContent.trim();
      if (selectedStyle === style) {
        selectedStyle = null;
        btn.setAttribute('aria-pressed', 'false');
      } else {
        selectedStyle = style;
        // Clear previous selection in the UI
        styleSuggestionsEl.querySelectorAll('.style-suggestion[aria-pressed="true"]').forEach(b => b.setAttribute('aria-pressed', 'false'));
        btn.setAttribute('aria-pressed', 'true');
      }
      // Return focus to the input so Enter submits as expected
      try { prompt.focus(); } catch {}
    });
  }

  // Theme toggle removed; site stays in dark mode.

  // Events
  form.addEventListener('submit', onSubmit);
  prompt.addEventListener('input', () => { sendBtn.disabled = !prompt.value.trim(); autosize(); });
  prompt.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  newChatBtn.addEventListener('click', () => goToLanding());

  // Init
  try { if (window.marked) window.marked.setOptions({ gfm: true, breaks: false }); } catch {}
  // Clear any stale style on load or bfcache restore
  window.addEventListener('pageshow', () => clearSelectedStyle());
  renderStyleSuggestions();
  sendBtn.disabled = !prompt.value.trim();
  autosize();
  renderAll();
})();

// Compute a stable key for the conversation state up to the last user turn.
// If excludeTrailingAssistant is true, drop a trailing assistant message (e.g., placeholder) from the hash.
function convoKey(chat, excludeTrailingAssistant = false) {
  const msgs = chat.msgs.slice();
  if (excludeTrailingAssistant && msgs.length && msgs[msgs.length - 1].who === 'assistant') {
    msgs.pop();
  }
  // Only include up to the last user message inclusive
  let lastUserIdx = -1;
  for (let i = msgs.length - 1; i >= 0; i--) { if (msgs[i].who === 'user') { lastUserIdx = i; break; } }
  const subset = lastUserIdx >= 0 ? msgs.slice(0, lastUserIdx + 1) : msgs;
  const payload = JSON.stringify({
    system: 'site-assistant:v2',
    request: getRequestFingerprint(),
    msgs: subset.map(m => ({ r: m.who, c: m.text })),
  });
  return hashStr(payload);
}

function hashStr(s) {
  // djb2
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h) + s.charCodeAt(i);
  // Convert to unsigned hex
  return (h >>> 0).toString(16);
}

// Build message history for the API: include turns up to and including the last user message.
// Skip any trailing assistant placeholder like 'Thinking…' or empty content.
function buildHistoryForAPI(chat) {
  const msgs = Array.isArray(chat?.msgs) ? chat.msgs : [];
  let lastUserIdx = -1;
  for (let i = msgs.length - 1; i >= 0; i--) { if (msgs[i].who === 'user') { lastUserIdx = i; break; } }
  const subset = lastUserIdx >= 0 ? msgs.slice(0, lastUserIdx + 1) : msgs;
  const out = [];
  for (const m of subset) {
    if (!m || typeof m.text !== 'string') continue;
    const role = m.who === 'user' ? 'user' : 'assistant';
    const content = m.text;
    if (role === 'assistant' && (content === '' || content === 'Thinking…')) continue;
    out.push({ role, content });
  }
  return out;
}
