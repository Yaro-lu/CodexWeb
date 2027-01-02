import { renderAssistant } from './assistant-images.js';
import { agentMessageText } from './rendering.js';
import { MAX_ATTACHMENTS, IMAGE_BYTES, TEXT_BYTES, ATTACHMENT_ACCEPT, attachmentKind, validAttachmentId, formatAttachmentText, parseAttachmentText } from './attachment-format.js';

const $ = id => document.getElementById(id);
const mobile = document.body.hasAttribute('data-mobile');
const key = mobile ? 'nas-codex-mobile-v1' : 'nas-codex-v1';
const saved = () => { try { return JSON.parse(localStorage.getItem(key) || '{}'); } catch { return {}; } };
const state = { ws: null, ready: false, booting: false, loading: false, pending: new Map(), threads: [], models: [], active: null,
  items: new Map(), turns: new Map(), messageNodes: new Map(), busy: false, busyTurn: null, submitting: false, listCursor: null,
  historyCursor: null, loadingOlder: false, historyScrollTop: 0, selection: 0, resumed: new Set(), approvals: new Map(),
  preferences: saved(), reconnect: null, events: null, transport: 'ws', outputTimer: null, attachments: [], uploading: false };
function persist() { localStorage.setItem(key, JSON.stringify(state.preferences)); }
function status(text, error = false) { $('status').textContent = text; $('status').classList.toggle('error', error); }
function titleOf(thread) { return thread?.name || thread?.title || thread?.preview || thread?.firstUserMessage || '未命名对话'; }
function api(path) { return new URL(path, mobile ? location.origin + '/codex/' : location.href); }
function draftKey() { return state.active?.id || 'new'; }
function saveDraft() {
  state.preferences.drafts ||= {}; state.preferences.drafts[draftKey()] = $('prompt').value;
  state.preferences.attachments ||= {}; state.preferences.attachments[draftKey()] = state.attachments; persist();
}
function restoreDraft() {
  $('prompt').value = state.preferences.drafts?.[draftKey()] || '';
  state.attachments = (state.preferences.attachments?.[draftKey()] || []).filter(file => validAttachmentId(file?.id)).slice(0, MAX_ATTACHMENTS); renderAttachments();
}
let lastPrompt, lastWidth;
function previewing() {
  return document.body.dataset.locked === 'preview';
}
export function syncControls() {
  const pending = previewing();
  const blocked = pending || !state.ready || state.syncFailed || state.submitting || state.booting || state.loading;
  $('prompt').disabled = pending ? state.submitting || state.loading || state.booting : blocked;
  if (mobile && document.body.dataset.chat) {
    for (const selector of ['#chat header', '#approval', '#conversation-panel', '#attachments', '#retry']) {
      document.querySelector(selector).inert = pending;
    }
  }
  if (mobile) {
    const prompt = $('prompt');
    if (prompt.value !== lastPrompt || prompt.clientWidth !== lastWidth) {
      lastPrompt = prompt.value; lastWidth = prompt.clientWidth;
      prompt.style.height = 'auto';
      prompt.style.height = prompt.scrollHeight + 'px';
    }
    $('send').dataset.busy = String(state.busy);
    $('permission').classList.toggle('full', $('permission').value === 'full-access');
  }
  $('send').disabled = blocked || state.uploading || (!state.busy && !$('prompt').value.trim() && !state.attachments.length);
  $('send').textContent = state.busy ? '停止 ■' : '发送 ↑';
  $('model').disabled = blocked || state.busy;
  $('effort').disabled = blocked || state.busy;
  $('permission').disabled = blocked || state.busy;
  $('new-chat').disabled = state.submitting || state.uploading;
  $('attach').disabled = blocked || state.uploading || state.busy || state.attachments.length >= MAX_ATTACHMENTS;
  $('conversations').disabled = state.submitting || state.uploading;
  $('older').disabled = pending || !state.ready || state.loading || state.loadingOlder;
  $('older').textContent = state.loadingOlder ? '正在加载…' : '加载更早的消息';
}
function attachmentElement(file, remove) {
  const row = document.createElement('div'); row.className = 'attachment'; row.dataset.attachmentId = file.id;
  const link = document.createElement('a'); link.className = 'attachment-link'; link.href = api('./api/attachments/' + file.id).href; link.target = '_blank'; link.rel = 'noopener'; link.title = file.name;
  if (file.kind === 'image') { const img = document.createElement('img'); img.src = link.href; img.alt = file.name; img.loading = 'lazy'; link.append(img); }
  else { const icon = document.createElement('span'); icon.className = 'attachment-icon'; icon.textContent = '▤'; link.append(icon); }
  const name = document.createElement('span'); name.className = 'attachment-name'; name.textContent = file.name; link.append(name); row.append(link);
  if (remove) { const button = document.createElement('button'); button.type = 'button'; button.className = 'attachment-remove'; button.textContent = '×'; button.setAttribute('aria-label', '移除附件 ' + file.name); button.onclick = () => { if (!state.submitting) remove(); }; row.append(button); }
  return row;
}
function renderAttachments() {
  $('attachments').replaceChildren(...state.attachments.map(file => attachmentElement(file, () => {
    state.attachments = state.attachments.filter(item => item.id !== file.id); saveDraft(); renderAttachments(); syncControls();
  })));
  $('attachments').hidden = !state.attachments.length;
}
async function uploadFiles(files) {
  if (previewing() || state.uploading || state.submitting || state.loading || state.booting || !state.ready || state.busy) return;
  if (files.length + state.attachments.length > MAX_ATTACHMENTS) { status('每条消息最多添加 5 个附件。', true); return; }
  for (const file of files) {
    const kind = attachmentKind(file.name);
    if (!kind) { status('支持 PNG、JPEG、WebP 图片和常见文本、代码、日志文件。', true); return; }
    if (!file.size || file.size > (kind === 'image' ? IMAGE_BYTES : TEXT_BYTES)) { status(!file.size ? '文件为空。' : kind === 'image' ? '图片最大 8MB。' : '文本文件最大 1MB。', true); return; }
  }
  state.uploading = true; syncControls();
  try {
    for (const file of files) {
      status('正在上传：' + file.name);
      const url = api('./api/attachments'); url.searchParams.set('name', file.name);
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
      const attachment = await response.json();
      if (!response.ok) throw new Error(attachment.error || '上传失败，请重试。');
      state.attachments.push(attachment); saveDraft(); renderAttachments();
    }
    status('附件已添加');
  } catch (error) { status(error.message, true); }
  finally { state.uploading = false; syncControls(); $('prompt').focus(); }
}
function rpc(method, params = {}) {
  const id = crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  if (state.transport === 'sse') return fetch(api('./api/rpc'), { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, method, params }), cache: 'no-store' }).then(async response => {
    const result = await response.json();
    if (!response.ok || result.type !== 'rpc/result') throw new Error(result.error || '请求失败');
    return result.result;
  });
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('连接已断开，请稍后重试。'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { state.pending.delete(id); reject(new Error('请求尚未确认，请刷新历史核对后再发送。')); }, 65000);
    state.pending.set(id, { resolve, reject, timer });
    state.ws.send(JSON.stringify({ type: 'rpc', id, method, params }));
  });
}
function rejectPending() {
  for (const p of state.pending.values()) { clearTimeout(p.timer); p.reject(new Error('连接中断，未自动重发；请核对对话记录。')); }
  state.pending.clear();
}
function phoneLocked() {
  return mobile && document.body.dataset.chat && (document.hidden || document.body.dataset.locked);
}
export function probeChat() {
  const ws = state.ws;
  if (!state.ready || state.syncFailed || state.booting || state.loading ||
      state.transport !== 'ws' || ws?.readyState !== WebSocket.OPEN) return false;
  return new Promise(resolve => {
    function finish(alive) {
      clearTimeout(timeout);
      ws.removeEventListener('message', receive);
      ws.removeEventListener('close', closed);
      resolve(alive && state.ws === ws && state.ready && ws.readyState === WebSocket.OPEN);
    }
    function receive(event) {
      if (event.data === '{"type":"pong"}') finish(true);
    }
    const closed = () => finish(false);
    const timeout = setTimeout(closed, 1800);
    ws.addEventListener('message', receive);
    ws.addEventListener('close', closed);
    try { ws.send(JSON.stringify({ type: 'ping' })); } catch { closed(); }
  });
}
export function resumeChat() {
  if (!state.submitting || !state.ready) connect();
}
function connect() {
  if (phoneLocked()) return;
  if (mobile) { state.ready = false; state.ws?.close(); rejectPending(); syncControls(); }
  clearTimeout(state.reconnect); state.events?.close();
  const url = api('./ws'); url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  state.transport = 'ws';
  const ws = new WebSocket(url); state.ws = ws;
  let opened = false;
  const timer = setTimeout(() => { if (!opened && state.ws === ws) { ws.close(); connectEvents(); } }, 5000);
  ws.onopen = () => { opened = true; clearTimeout(timer); };
  ws.onmessage = event => { if (ws !== state.ws || state.transport !== 'ws') return; try { onMessage(JSON.parse(event.data)); } catch (error) { status(error.message, true); } };
  ws.onclose = () => {
    clearTimeout(timer); if (state.ws !== ws || state.transport === 'sse') return;
    state.ready = false; rejectPending(); syncControls(); status('连接中断，正在重连…');
    if (!opened) connectEvents(); else state.reconnect = setTimeout(connect, 2500);
  };
  ws.onerror = () => {};
}
function connectEvents() {
  if (phoneLocked() || (state.transport === 'sse' && state.events)) return;
  state.transport = 'sse';
  const events = new EventSource(api('./api/events')); state.events = events;
  events.onmessage = event => { if (events !== state.events || state.transport !== 'sse') return; try { onMessage(JSON.parse(event.data)); } catch (error) { status(error.message, true); } };
  events.onerror = () => { if (events !== state.events || state.transport !== 'sse') return; state.ready = false; syncControls(); status('连接中断，正在重连…'); $('retry').hidden = false; };
}
function onMessage(message) {
  if (message.type === 'rpc/result' || message.type === 'rpc/error') {
    const p = state.pending.get(message.id); if (!p) return;
    state.pending.delete(message.id); clearTimeout(p.timer);
    if (message.type === 'rpc/error') p.reject(new Error(message.error || '请求失败')); else p.resolve(message.result);
  } else if (message.type === 'bridge/status') {
    state.ready = message.status === 'connected'; syncControls(); $('retry').hidden = state.ready;
    if (state.ready) bootstrap(); else status('Codex 正在连接…');
  } else if (message.type === 'codex/notification') notification(message.payload);
  else if (message.type === 'codex/request') {
    state.approvals.set(message.payload.id, message.payload); renderApprovals();
  }
}
async function bootstrap() {
  if (state.booting) return; state.booting = true; state.syncFailed = false; syncControls();
  try {
    const selected = state.active?.id || state.preferences.active;
    state.resumed.clear();
    const selection = state.selection;
    const models = async () => {
      const list = []; let cursor;
      do { const page = await rpc('model/list', cursor ? { cursor } : {}); list.push(...(page.data || [])); cursor = page.nextCursor; } while (cursor);
      return list;
    };
    const [config, available, initial] = await Promise.all([
      fetch(api('./api/config'), { cache:'no-store' }).then(r=>{
        if(!r.ok) throw new Error('无法加载聊天设置，请重连。');
        return r.json();
      }),
      models(),
      selected ? readThread(selected).catch(error=>({error})) : null,
    ]);
    $('permission').hidden = config.embedFullAccess !== true;
    state.models = available;
    renderModels();
    if (!mobile) await refreshThreads();
    if (selected && selection===state.selection) {
      if (initial.error) throw initial.error;
      await openThread(selected, initial);
    }
    else { status('已连接'); syncControls(); }
  } catch (error) { state.syncFailed = true; status(error.message, true); $('retry').hidden = false; }
  finally { state.booting = false; syncControls(); }
}
function renderModels(selected) {
  const preferred = selected || state.preferences.settings?.[draftKey()]?.model || state.active?.model || state.preferences.newModel;
  $('model').replaceChildren();
  for (const model of state.models) { const option = document.createElement('option'); option.value = model.model || model.id; option.textContent = model.displayName || option.value; $('model').append(option); }
  if (preferred && !Array.from($('model').options).some(option => option.value === preferred)) {
    const option = document.createElement('option'); option.value = preferred; option.textContent = preferred + '（原会话）'; $('model').append(option);
  }
  $('model').value = preferred || state.models.find(model => model.isDefault)?.model || state.models[0]?.model || state.models[0]?.id || '';
  $('permission').value = !$('permission').hidden && state.preferences.settings?.[draftKey()]?.permissionMode === 'full-access'
    ? 'full-access' : 'read-only';
  renderEfforts(); syncControls();
}
function renderEfforts() {
  const model = state.models.find(model => (model.model || model.id) === $('model').value);
  const effort = state.preferences.settings?.[draftKey()]?.effort || state.active?.reasoningEffort || model?.defaultReasoningEffort || 'medium';
  const labels = { minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高', ultra: 'Ultra', none: '无' };
  $('effort').replaceChildren();
  for (const item of model?.supportedReasoningEfforts || [{ reasoningEffort: 'medium' }]) {
    const option = document.createElement('option'); option.value = item.reasoningEffort; option.textContent = labels[option.value] || option.value; $('effort').append(option);
  }
  $('effort').value = Array.from($('effort').options).some(option => option.value === effort) ? effort : model?.defaultReasoningEffort || $('effort').options[0]?.value;
}
function saveSettings() {
  state.preferences.settings ||= {};
  state.preferences.settings[draftKey()] = { model: $('model').value, effort: $('effort').value, permissionMode: $('permission').value };
  if (!state.active) state.preferences.newModel = $('model').value;
  persist();
}
async function refreshThreads(more = false) {
  const page = await rpc('thread/list', more && state.listCursor ? { cursor: state.listCursor } : {});
  state.threads = more ? [...state.threads, ...(page.data || [])] : page.data || [];
  state.threads = [...new Map(state.threads.map(thread => [thread.id, thread])).values()];
  state.listCursor = page.nextCursor; renderThreads();
}
function renderThreads() {
  const query = $('search').value.trim().toLowerCase(); $('conversation-list').replaceChildren();
  for (const thread of state.threads.filter(thread => titleOf(thread).toLowerCase().includes(query))) {
    const button = document.createElement('button'); button.className = 'thread'; button.type = 'button'; button.dataset.threadId = thread.id;
    button.title = titleOf(thread); button.setAttribute('aria-current', String(thread.id === state.active?.id));
    const title = document.createElement('span'); title.className = 'thread-title'; title.textContent = titleOf(thread);
    const meta = document.createElement('span'); meta.className = 'thread-meta';
    const updated = thread.updatedAt || thread.createdAt;
    meta.textContent = (updated ? new Date(updated > 1e12 ? updated : updated * 1000).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '') + (thread.status?.type === 'active' ? ' · 运行中' : '');
    button.append(title, meta); button.onclick = () => { toggleList(false); openThread(thread.id).catch(error => status(error.message, true)); };
    $('conversation-list').append(button);
  }
  if (!$('conversation-list').children.length) { const empty = document.createElement('div'); empty.className = 'list-empty'; empty.textContent = query ? '没有匹配的对话，可加载更多后再搜索。' : '暂无对话，点击右上角 ＋ 开始。'; $('conversation-list').append(empty); }
  $('more').hidden = !state.listCursor;
}
function toggleList(open = $('conversation-panel').hidden) {
  $('conversation-panel').hidden = !open; $('conversations').setAttribute('aria-expanded', String(open));
  if (open) { renderThreads(); if (!mobile) $('search').focus(); refreshThreads().catch(error => status(error.message, true)); }
}
// Cached text is display-only. Never hydrate actions, permissions or live state from it.
const cacheName = 'codex-recent-v1';
let cacheGeneration = 0, previewId = null;
const pack = bytes => {
  let raw = '';
  for (let i=0;i<bytes.length;i+=8192) raw += String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(raw);
};
function cipherOptions(id, iv) {
  return {name:'AES-GCM', iv, additionalData:new TextEncoder().encode(id)};
}
async function savePreview() {
  const id = state.active?.id;
  if (!id || !window.transcriptKey || document.body.dataset.signedOut) return;
  const generation = ++cacheGeneration;
  const messages = [...$('transcript').children].slice(-10).map(node=>{
    const user=node.classList.contains('user');
    const raw=state.messageNodes.get(node.dataset.itemId)?.raw || '';
    const text=user ? parseAttachmentText(raw).text : raw;
    return {user,text:text.length>6000 ? text.slice(0,6000)+'…' : text};
  }).filter(m=>m.text);
  const data = new TextEncoder().encode(JSON.stringify({title:titleOf(state.active).slice(0,120),messages}));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = await crypto.subtle.encrypt(cipherOptions(id,iv),await window.transcriptKey,data);
  if(generation!==cacheGeneration || document.body.dataset.signedOut)return;
  const record={id,iv:pack(iv),body:pack(new Uint8Array(bytes)),time:Date.now()};
  const prior=JSON.parse(localStorage.getItem(cacheName)||'[]').filter(x=>x.id!==id && Date.now()-x.time<7*86400000);
  const entries=messages.length ? [record,...prior].slice(0,8) : prior;
  while(entries.length && JSON.stringify(entries).length>800000) entries.pop();
  localStorage.setItem(cacheName,JSON.stringify(entries));
}
function hidePreview(){
  previewId=null;
  $('preview')?.remove();
  delete $('chat').dataset.preview;
}
async function showPreview(id){
  if(!window.transcriptKey || !id || previewId===id)return;
  hidePreview();
  previewId=id;
  const item=JSON.parse(localStorage.getItem(cacheName)||'[]').find(x=>x.id===id);
  if(!item || Date.now()-item.time>=7*86400000)return;
  const unpack = s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
  const plain=await crypto.subtle.decrypt(cipherOptions(id,unpack(item.iv)),await window.transcriptKey,unpack(item.body));
  if(previewId!==id)return;
  const data=JSON.parse(new TextDecoder().decode(plain));
  const pane=document.createElement('div');pane.id='preview';
  for(const m of data.messages){
    const row=document.createElement('article');row.className='message '+(m.user?'user':'assistant');
    const body=document.createElement('div');body.className='body';
    if(m.user)body.textContent=m.text;
    else renderAssistant(body, m.text, id);
    row.append(body);pane.append(row);
  }
  if(!pane.childElementCount)return;
  const label=document.createElement('small');label.textContent='本机缓存 · 等待服务器同步';pane.append(label);
  if(!state.active)$('current-title').textContent=data.title;
  $('chat').dataset.preview='true';
  $('messages').append(pane);
  $('messages').scrollTop=$('messages').scrollHeight;
}
if($('clear-cache')) $('clear-cache').onclick=()=>{
  cacheGeneration++;localStorage.removeItem(cacheName);hidePreview();
  $('clear-cache').textContent='已清除本机聊天缓存';
  setTimeout(()=>$('clear-cache').textContent='清除本机聊天缓存',1800);
};

function resetTranscript() {
  hidePreview();
  state.items.clear(); state.turns.clear(); state.messageNodes.clear(); state.busy = false; state.busyTurn = null;
  state.historyCursor = null; state.loadingOlder = false; state.historyScrollTop = 0;
  $('older').hidden = true; renderMessages();
}
function readThread(id) {
  return Promise.all([rpc('thread/read',{threadId:id}),rpc('thread/turns/list',{threadId:id})]);
}
async function openThread(id, initial) {
  if (state.submitting || state.uploading) return;
  saveDraft(); const selection = ++state.selection; status('读取对话…');
  state.loading = true; state.loadingOlder = false; syncControls();
  try {
  if(!initial && state.active?.id!==id)showPreview(id).catch(()=>{});
  const [result, page] = initial || await readThread(id);
  if (selection !== state.selection) return;
  state.syncFailed = false; state.active = result.thread; state.preferences.active = id; persist(); resetTranscript();
  $('current-title').textContent = titleOf(state.active); $('current-title').title = titleOf(state.active);
  renderModels(); restoreDraft(); renderThreads(); renderApprovals();
  try { await loadHistory(false, selection, page); } catch (error) { status('历史加载失败：' + error.message, true); throw error; }
  if (selection !== state.selection) return;
  status(state.busy ? '正在生成…' : '已连接'); syncControls();
  } finally { if (selection === state.selection) { hidePreview(); state.loading = false; syncControls(); } }
}
function addItem(item, turnId) {
  if (!item || !['userMessage', 'agentMessage'].includes(item.type)) return;
  const previous = state.items.get(item.id);
  state.items.set(item.id, { ...previous, ...item, turnId });
}
async function loadHistory(more = false, selection = state.selection, initialPage) {
  const id = state.active?.id; if (!id) return;
  const params = { threadId: id, ...(more && state.historyCursor ? { cursor: state.historyCursor } : {}) };
  const page = initialPage || await rpc('thread/turns/list', params);
  if (state.active?.id !== id || selection !== state.selection) return;
  const messages = $('messages');
  const distanceFromBottom = messages.scrollHeight - messages.scrollTop;
  const turns = [...(page.data || [])].reverse();
  for (const turn of turns) {
    if (!state.turns.has(turn.id)) state.turns.set(turn.id, turn);
    for (const item of turn.items || []) addItem(item, turn.id);
    if (!more && state.turns.get(turn.id).status === 'inProgress') { state.busy = true; state.busyTurn = turn.id; }
  }
  state.historyCursor = page.nextCursor; $('older').hidden = !page.nextCursor;
  // A page contains recent turns newest first; keep older pages ahead of them.
  if (more) state.turns = new Map([...turns.map(turn => [turn.id, turn]), ...state.turns]);
  renderMessages(!more);
  if(!more)savePreview().catch(()=>{});
  if (more) messages.scrollTop = messages.scrollHeight - distanceFromBottom;
  state.historyScrollTop = messages.scrollTop;
  syncControls();
}
async function loadOlderHistory() {
  if (!state.historyCursor || !state.ready || state.loading || state.loadingOlder) return;
  const selection = state.selection;
  state.loadingOlder = true; syncControls();
  try { await loadHistory(true, selection); }
  catch (error) { if (selection === state.selection) status('历史加载失败：' + error.message, true); }
  finally {
    if (selection === state.selection) { state.loadingOlder = false; syncControls(); }
  }
}
function renderMessages(scroll = false) {
  const container = $('messages'), nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 50;
  const fragment = document.createDocumentFragment();
  const ordered = [...state.turns.keys()];
  const items = [...state.items.values()].sort((a, b) => ordered.indexOf(a.turnId) - ordered.indexOf(b.turnId));
  for (const item of items) {
    const raw = item.type === 'userMessage' ? (item.content || []).filter(part => part.type === 'text' || part.type === 'inputText').map(part => part.text || '').join('\n') : agentMessageText(item);
    // Keep existing image elements while another message streams. Recreating them
    // would repeatedly fetch private, uncached attachments.
    const cached = state.messageNodes.get(item.id);
    if (cached?.raw === raw && cached.type === item.type) { fragment.append(cached.node); continue; }
    const { text, attachments } = item.type === 'userMessage' ? parseAttachmentText(raw) : { text: raw, attachments: [] };
    if (!text && !attachments.length) continue;
    const article = document.createElement('article'); article.className = 'message ' + (item.type === 'userMessage' ? 'user' : 'assistant'); article.dataset.itemId = item.id;
    const role = document.createElement('div'); role.className = 'role'; role.textContent = item.type === 'userMessage' ? '你' : 'Codex';
    const body = document.createElement('div'); body.className = 'body';
    if (item.type === 'userMessage') {
      body.textContent = text;
      if (attachments.length) { const files = document.createElement('div'); files.className = 'message-attachments'; files.append(...attachments.map(file => attachmentElement(file))); body.append(files); }
    }
    else renderAssistant(body, text, state.active?.id);
    article.append(role, body); fragment.append(article); state.messageNodes.set(item.id, { raw, type: item.type, node: article });
  }
  for (const id of state.messageNodes.keys()) if (!state.items.has(id)) state.messageNodes.delete(id);
  $('transcript').replaceChildren(fragment); $('empty').hidden = state.items.size > 0;
  if (scroll || nearBottom) container.scrollTop = container.scrollHeight;
}
function scheduleRender() { if (state.outputTimer) return; state.outputTimer = setTimeout(() => { state.outputTimer = null; renderMessages(); }, 70); }
function notification(message) {
  const p = message.params || {};
  if (message.method === 'serverRequest/resolved') { state.approvals.delete(p.requestId); renderApprovals(); return; }
  if (message.method === 'thread/name/updated' && p.threadId === state.active?.id) {
    state.active.name = p.threadName || p.name; $('current-title').textContent = titleOf(state.active); return;
  }
  if (p.threadId !== state.active?.id) return;
  if (message.method === 'turn/started') {
    state.turns.set(p.turn.id, p.turn); state.busy = true; state.busyTurn = p.turn.id; status('正在生成…');
  } else if (message.method === 'item/started' || message.method === 'item/completed') {
    addItem(p.item, p.turnId);
    if (message.method === 'item/started' && !['userMessage', 'agentMessage'].includes(p.item?.type)) status('正在处理…');
    if (p.item?.type === 'userMessage') { for (const [id, item] of state.items) if (item.optimistic) state.items.delete(id); }
    scheduleRender();
  } else if (message.method === 'item/agentMessage/delta') {
    const item = state.items.get(p.itemId) || { id: p.itemId, type: 'agentMessage', text: '', turnId: p.turnId };
    item.text = (item.text || '') + (p.delta || ''); state.items.set(p.itemId, item); scheduleRender();
  } else if (message.method === 'turn/completed') {
    state.turns.set(p.turn.id, p.turn); for (const item of p.turn.items || []) addItem(item, p.turn.id);
    state.busy = false; state.busyTurn = null;
    status(p.turn.status === 'failed' ? p.turn.error?.message || '生成失败，可重试。' : p.turn.status === 'interrupted' ? '已停止' : '已完成', p.turn.status === 'failed');
    renderMessages(); savePreview().catch(()=>{});
    if(!mobile || !$('conversation-panel').hidden)refreshThreads().catch(() => {});
  } else if (message.method === 'error') status(p.error?.message || p.message || 'Codex 返回错误', true);
  syncControls();
}
function renderApprovals() {
  $('approval').replaceChildren();
  for (const [id, request] of state.approvals) {
    if (request.params?.threadId !== state.active?.id) continue;
    const card = document.createElement('div'); card.className = 'approval-card';
    const text = document.createElement('div'); text.textContent = 'Codex 需要你的确认';
    const detail = document.createElement('pre'); detail.textContent = request.params?.command || request.params?.reason || request.method;
    card.append(text, detail);
    for (const [label, decision] of [['允许本次', 'accept'], ['拒绝', 'decline']]) {
      const button = document.createElement('button'); button.textContent = label; button.type = 'button';
      button.onclick = async () => {
        button.disabled = true;
        try {
          const response = { type: 'codex/response', requestId: id, result: { decision } };
          if (state.transport === 'sse') {
            const result = await fetch(api('./api/codex/respond'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(response) });
            if (!result.ok) throw new Error('确认未送达，请重试。');
          } else state.ws.send(JSON.stringify(response));
          state.approvals.delete(id); renderApprovals();
        } catch (error) { status(error.message, true); button.disabled = false; }
      };
      card.append(button);
    }
    $('approval').append(card); status('等待确认'); $('messages').scrollTop = $('messages').scrollHeight;
  }
}
async function send(event) {
  event.preventDefault(); if (previewing() || state.syncFailed || state.submitting || state.uploading || state.loading || state.booting || !state.ready) return;
  if (state.busy) { try { await rpc('turn/interrupt', { threadId: state.active.id, turnId: state.busyTurn }); status('正在停止…'); } catch (error) { status(error.message, true); } return; }
  const text = $('prompt').value.trim(); if (!text && !state.attachments.length) return;
  const model = state.models.find(model => (model.model || model.id) === $('model').value);
  if (state.attachments.some(file => file.kind === 'image') && model?.inputModalities && !model.inputModalities.includes('image')) { status('当前模型不支持图片，请切换模型。', true); return; }
  const attachments = [...state.attachments];
  const permissionMode = $('permission').hidden ? 'read-only' : $('permission').value;
  state.submitting = true; syncControls(); status('正在发送…'); saveSettings();
  try {
    if (!state.active) {
      const result = await rpc('thread/start', { model: $('model').value, permissionMode });
      state.active = result.thread; state.preferences.active = result.thread.id;
      state.preferences.settings[result.thread.id] = { ...state.preferences.settings.new };
      delete state.preferences.settings.new.permissionMode;
      state.preferences.drafts ||= {}; state.preferences.drafts[result.thread.id] = text; delete state.preferences.drafts.new; persist();
      state.preferences.attachments ||= {}; state.preferences.attachments[result.thread.id] = attachments; delete state.preferences.attachments.new; persist();
      state.active.name = (text || attachments[0]?.name || '新对话').slice(0, 60); $('current-title').textContent = state.active.name;
      state.resumed.add(result.thread.id);
    } else if (!state.resumed.has(state.active.id)) {
      await rpc('thread/resume', { threadId: state.active.id, model: $('model').value, excludeTurns: true, permissionMode }); state.resumed.add(state.active.id);
    }
    const optimistic = crypto.randomUUID?.() || String(Date.now());
    state.items.set(optimistic, { id: optimistic, type: 'userMessage', content: [{ type: 'text', text: formatAttachmentText(text, attachments) }], optimistic: true });
    renderMessages(true);
    const result = await rpc('turn/start', { threadId: state.active.id, model: $('model').value, effort: $('effort').value, permissionMode, input: [{ type: 'text', text }], attachmentIds: attachments.map(file => file.id) });
    // The start notification can precede this response. Never re-mark a completed turn busy.
    if (!state.turns.has(result.turn.id) || state.turns.get(result.turn.id)?.status === 'inProgress') { state.busy = true; state.busyTurn = result.turn.id; }
    $('prompt').value = ''; state.attachments = []; renderAttachments(); saveDraft(); status(state.busy ? '正在生成…' : '已完成');
  } catch (error) { status(error.message, true); }
  finally { state.submitting = false; syncControls(); }
}
function newChat() {
  if (state.submitting || state.uploading) return;
  saveDraft(); state.selection++; state.active = null; state.preferences.active = null;
  if (state.preferences.settings?.new) delete state.preferences.settings.new.permissionMode;
  persist();
  state.syncFailed = !state.models.length; state.loading = false; resetTranscript(); $('current-title').textContent = '新对话'; $('current-title').title = ''; renderModels(); restoreDraft(); renderApprovals(); toggleList(false); status(state.ready ? '已连接' : '正在连接…'); syncControls(); $('prompt').focus();
}
function theme() { const value = localStorage.getItem('nas_theme') || 'light'; document.documentElement.dataset.theme = value; }
$('conversations').onclick = () => toggleList(); $('new-chat').onclick = newChat;
$('search').oninput = renderThreads; $('refresh').onclick = () => refreshThreads().catch(error => status(error.message, true));
$('more').onclick = () => refreshThreads(true).catch(error => status(error.message, true));
$('older').onclick = loadOlderHistory;
$('messages').addEventListener('scroll', () => {
  const scrollTop = $('messages').scrollTop;
  const reachedTop = scrollTop <= 36 && scrollTop < state.historyScrollTop;
  state.historyScrollTop = scrollTop;
  if (reachedTop) loadOlderHistory();
});
$('model').onchange = () => { renderEfforts(); saveSettings(); }; $('effort').onchange = saveSettings;
$('permission').onchange = () => {
  if (mobile && $('permission').value === 'full-access' && !confirm('完全访问允许 Codex 直接修改服务器文件、运行命令并联网，且无需逐次审批。为此对话开启？')) $('permission').value = 'read-only';
  saveSettings(); syncControls();
};
$('composer').onsubmit = send; $('prompt').oninput = () => { saveDraft(); syncControls(); };
$('attachment-input').accept = ATTACHMENT_ACCEPT;
$('attach').onclick = () => $('attachment-input').click();
$('attachment-input').onchange = () => { const files = Array.from($('attachment-input').files || []); $('attachment-input').value = ''; if (files.length) uploadFiles(files); };
$('composer').addEventListener('paste', event => {
  const files = Array.from(event.clipboardData?.items || []).filter(item => item.kind === 'file').map(item => item.getAsFile()).filter(Boolean);
  if (files.length) { event.preventDefault(); uploadFiles(files); }
});
$('prompt').onkeydown = event => { if ((!mobile || event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); if (!state.busy) send(event); } };
$('retry').onclick = connect;
document.addEventListener('keydown', event => { if (event.key === 'Escape') toggleList(false); });
document.addEventListener('click', event => { if (!$('conversation-panel').hidden && !$('conversation-panel').contains(event.target) && !$('conversations').contains(event.target)) toggleList(false); });
if (!mobile) { window.addEventListener('storage', theme); window.addEventListener('message', event => { if (event.origin === location.origin && event.data?.type === 'nas:theme') theme(); }); }
window.addEventListener('pagehide', () => { if (!document.body.dataset.signedOut) saveDraft(); state.events?.close(); state.ws?.close(); clearTimeout(state.reconnect); });
if (mobile) {
  const scheme = matchMedia('(prefers-color-scheme: dark)');
  const apply = () => document.documentElement.dataset.theme = scheme.matches ? 'dark' : 'light';
  apply(); scheme.addEventListener('change', apply);
  window.addEventListener('online', () => { if (!state.ready) connect(); });
  if (!document.body.dataset.chat) window.addEventListener('pageshow', event => { if (event.persisted) connect(); });
} else theme();
restoreDraft(); showPreview(state.preferences.active).catch(()=>{}); connect();
