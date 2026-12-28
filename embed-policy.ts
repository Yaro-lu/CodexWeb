import { realpathSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { formatAttachmentText } from './public/attachment-format.js';
import type { Attachment } from './attachments';

const METHODS = new Set(['account/rateLimits/read', 'model/list', 'thread/list', 'thread/read', 'thread/turns/list',
  'thread/items/list', 'thread/loaded/list', 'thread/start', 'thread/resume', 'turn/start', 'turn/interrupt']);
const MUTATIONS = new Set(['thread/start', 'thread/resume', 'turn/start', 'turn/interrupt']);

export function isEmbedMethod(method: unknown) { return typeof method === 'string' && METHODS.has(method); }
export function isEmbedMutation(method: string) { return MUTATIONS.has(method); }
export function allowedEmbedPath(path: string) {
  return /^\/api\/attachments(?:\/[a-f0-9-]+)?$/.test(path) || ['/', '/embed.html', '/embed.css', '/embed.bundle.js', '/api/health', '/api/config',
    '/api/events', '/api/rpc', '/api/codex/respond'].includes(path);
}
export function embedCwd(cwd: unknown, roots: string[], fallback: string) {
  const target = typeof cwd === 'string' && cwd ? cwd : fallback;
  let canonical: string;
  try { canonical = realpathSync(resolve(target)); }
  catch { throw new Error('会话原目录未映射，可查看历史，暂不能续聊。'); }
  if (!statSync(canonical).isDirectory() || !roots.some(root => canonical === root || canonical.startsWith(root + sep))) {
    throw new Error('该会话的工作目录不在网页允许的项目范围内。');
  }
  return canonical;
}
// Expand the permission mode to a server-defined policy and forward only selected fields.
export function embedParams(method: string, input: any, cwd: string, attachments?: (ids: unknown) => Attachment[], fullAccessAvailable = false) {
  const p = input && typeof input === 'object' ? input : {};
  const pick = (...keys: string[]) => Object.fromEntries(keys.filter(key => p[key] !== undefined).map(key => [key, p[key]]));
  if (!isEmbedMethod(method)) throw new Error('此接口未开放。');
  if (method === 'account/rateLimits/read') return {};
  const fullAccess = p.permissionMode === 'full-access';
  if (fullAccess && !fullAccessAvailable) throw new Error('完全访问仅对已配置鉴权的网页聊天开放。');
  const approvalPolicy = fullAccess ? 'never' : 'on-request';
  if (method === 'thread/start' || method === 'thread/resume') return {
    ...pick('threadId', 'model'), ...(method === 'thread/resume' ? { excludeTurns: true } : {}),
    cwd, sandbox: fullAccess ? 'danger-full-access' : 'read-only', approvalPolicy,
    // Preserve per-turn model choices without writing global config.toml.
    ephemeral: false,
  };
  if (method === 'turn/start') {
    const files = p.attachmentIds === undefined ? [] : attachments ? attachments(p.attachmentIds) : (() => { throw new Error('附件上传未启用。'); })();
    if (!Array.isArray(p.input) || p.input.length !== 1 || p.input[0]?.type !== 'text'
      || typeof p.input[0]?.text !== 'string' || (!p.input[0].text.trim() && !files.length) || p.input[0].text.length > 32000) {
      throw new Error('请输入不超过 32000 字的文本，或添加附件。');
    }
    return { ...pick('threadId', 'model', 'effort'), input: [{ type: 'text', text: formatAttachmentText(p.input[0].text, files) },
      ...files.filter(file => file.kind === 'image').map(file => ({ type: 'localImage', path: file.path }))],
      cwd, approvalPolicy, sandboxPolicy: { type: fullAccess ? 'dangerFullAccess' : 'readOnly' } };
  }
  if (method === 'turn/interrupt') return pick('threadId', 'turnId');
  if (method === 'thread/list') return { ...pick('cursor'), limit: 50, sortKey: 'updated_at', sortDirection: 'desc',
    sourceKinds: ['cli', 'vscode', 'exec', 'appServer'], archived: false };
  if (method === 'model/list') return { ...pick('cursor'), limit: 50, includeHidden: false };
  if (method === 'thread/read') return { ...pick('threadId'), includeTurns: false };
  if (method === 'thread/loaded/list') return {};
  // The compact transcript shows the user message and final reply for each turn.
  if (method === 'thread/turns/list') return { ...pick('threadId', 'cursor'), limit: 5, sortDirection: 'desc', itemsView: 'summary' };
  return { ...pick('threadId', 'turnId', 'cursor'), limit: 20, sortDirection: 'desc', itemsView: 'full' };
}

export class EmbedReplayCache {
  entries = new Map<string, { signature: string; promise: Promise<any>; at: number }>();
  async run(id: unknown, method: string, params: any, operation: () => Promise<any>) {
    if (typeof id !== 'string' || id.length < 16 || id.length > 100) throw new Error('无效的请求标识。');
    const signature = JSON.stringify([method, params]);
    const previous = this.entries.get(id);
    if (previous) {
      if (previous.signature !== signature) throw new Error('请求标识重复，请刷新后重试。');
      return previous.promise;
    }
    for (const [key, entry] of this.entries) if (Date.now() - entry.at > 3600_000) this.entries.delete(key);
    if (this.entries.size > 1000) throw new Error('请求过多，请稍后重试。');
    const promise = Promise.resolve().then(operation);
    this.entries.set(id, { signature, promise, at: Date.now() });
    return promise;
  }
}

// Return only Codex usage windows. Other limits, credits and account fields stay on the server.
export function codexUsage(data: any) {
  const limits = data?.rateLimitsByLimitId?.codex ?? data?.rateLimits;
  if (limits?.limitId && limits.limitId !== 'codex') return { windows: [] };
  const windows = [limits?.primary, limits?.secondary]
    .filter(w => Number.isFinite(w?.usedPercent) && w.usedPercent >= 0 && w.usedPercent <= 100)
    .map(w => ({
      remaining: Math.round((100 - w.usedPercent) * 10) / 10,
      minutes: Number.isFinite(w.windowDurationMins) ? w.windowDurationMins : null,
      resetsAt: Number.isFinite(w.resetsAt) && w.resetsAt > 0 ? w.resetsAt : null,
    }));
  return { windows };
}
