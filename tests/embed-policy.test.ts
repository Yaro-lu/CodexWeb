import { describe, expect, test } from 'bun:test';
import { codexUsage, embedParams, isEmbedMethod, allowedEmbedPath, EmbedReplayCache } from '../embed-policy';

describe('compact browser boundary', () => {
  test('blocks config edits, logout, terminal and filesystem endpoints', () => {
    for (const method of ['config/value/write','config/batchWrite','account/logout','command/exec','fs/readFile','thread/delete']) expect(isEmbedMethod(method)).toBe(false);
    for (const path of ['/terminal','/api/folders','/api/review/patch','/api/auth/setup']) expect(allowedEmbedPath(path)).toBe(false);
  });
  test('raw sandbox and provider overrides are ignored even with full access available', () => {
    const result = embedParams('thread/resume', { threadId:'t',model:'chosen',sandbox:'danger-full-access',approvalPolicy:'never',config:{model:'other'},developerInstructions:'injected',ephemeral:true }, '/workspace', undefined, true);
    expect(result.sandbox).toBe('read-only'); expect(result.approvalPolicy).toBe('on-request'); expect(result.ephemeral).toBe(false);
    expect(result.model).toBe('chosen'); expect(result).not.toHaveProperty('config'); expect(result).not.toHaveProperty('developerInstructions');
  });
  test('expands full access for an authenticated chat and restores read-only on the next turn', () => {
    for (const method of ['thread/start', 'thread/resume']) {
      const input = { threadId: 't', permissionMode: 'full-access' };
      expect(() => embedParams(method, input, '/workspace')).toThrow('完全访问');
      expect(embedParams(method, input, '/workspace', undefined, true)).toMatchObject({ sandbox: 'danger-full-access', approvalPolicy: 'never' });
    }
    const input = { threadId: 't', input: [{ type: 'text', text: 'test' }] };
    expect(() => embedParams('turn/start', { ...input, permissionMode: 'full-access' }, '/workspace')).toThrow('完全访问');
    expect(embedParams('turn/start', { ...input, permissionMode: 'full-access' }, '/workspace', undefined, true)).toMatchObject({
      approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' },
    });
    expect(embedParams('turn/start', { ...input, permissionMode: 'read-only' }, '/workspace', undefined, true)).toMatchObject({
      approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly' },
    });
  });
  test('tool inputs cannot be substituted for chat text', () => {
    expect(() => embedParams('turn/start',{input:[{type:'localImage',path:'/secret'}]},'/workspace')).toThrow();
    expect(() => embedParams('turn/start',{input:[{type:'text',text:'x'.repeat(32001)}]},'/workspace')).toThrow();
  });
  test('history reads fetch five recent summaries at a time and resume without hydrating all turns', () => {
    const request = { threadId: 't', limit: 1000, itemsView: 'full' };
    const firstPage = { threadId: 't', limit: 5, sortDirection: 'desc', itemsView: 'summary' };
    expect(embedParams('thread/turns/list', request, '/workspace')).toEqual(firstPage);
    expect(embedParams('thread/turns/list', { ...request, cursor: 'older' }, '/workspace')).toEqual({ ...firstPage, cursor: 'older' });
    expect(embedParams('thread/resume', { threadId: 't', excludeTurns: false }, '/workspace').excludeTurns).toBe(true);
  });
  test('same request replay executes once, including simultaneous submissions', async () => {
    const cache = new EmbedReplayCache(); let calls = 0;
    const operation = async () => { calls++; await new Promise(resolve => setTimeout(resolve,10)); return 'sent'; };
    const responses = await Promise.all([cache.run('unique-request-0001','turn/start',{text:'a'},operation),cache.run('unique-request-0001','turn/start',{text:'a'},operation)]);
    expect(calls).toBe(1); expect(responses).toEqual(['sent','sent']);
    expect(cache.run('unique-request-0001','turn/start',{text:'changed'},operation)).rejects.toThrow();
  });
});

test('quota read accepts no browser overrides and exposes only Codex windows', () => {
  expect(isEmbedMethod('account/rateLimits/read')).toBe(true);
  expect(isEmbedMethod('account/read')).toBe(false);
  expect(embedParams('account/rateLimits/read', { accountId:'other', refreshToken:true }, '/')).toEqual({});
  const primary = {windowDurationMins:10080,usedPercent:21,resetsAt:1799025632};
  expect(codexUsage({rateLimitsByLimitId:{codex:{primary,credits:{balance:'private'}}}})).toEqual({
    windows:[{minutes:10080,remaining:79,resetsAt:1799025632}]
  });
  expect(codexUsage({rateLimits:{primary:{usedPercent:100},secondary:{usedPercent:0}}}).windows.map(w=>w.remaining)).toEqual([0,100]);
  expect(codexUsage({rateLimits:{limitId:'other',primary}}).windows).toEqual([]);
  expect(codexUsage({rateLimits:{primary:{usedPercent:null}}}).windows).toEqual([]);
});
