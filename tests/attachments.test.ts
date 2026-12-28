import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AttachmentStore } from '../attachments';
import { embedParams } from '../embed-policy';
import { formatAttachmentText, parseAttachmentText, TEXT_BYTES } from '../public/attachment-format.js';

const roots: string[] = [];
function store() { const root = mkdtempSync(join(tmpdir(), 'webui-attachment-')); roots.push(root); return new AttachmentStore(root); }
async function* chunks(...values: (Buffer | string)[]) { for (const value of values) yield typeof value === 'string' ? Buffer.from(value) : value; }
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
describe('uploaded attachment boundary', () => {
  test('streams split UTF-8 bytes to a persistent file and reloads its metadata', async () => {
    const files = store(), data = Buffer.from('中文日志\nmarker=ATTACHMENT-TEST\n');
    const a = await files.save(chunks(data.subarray(0, 2), data.subarray(2)), '../中文日志.txt');
    expect(a.name).toBe('中文日志.txt'); expect(readFileSync(a.path)).toEqual(data);
    expect(new AttachmentStore(files.root).get(a.id)).toEqual(a);
  });
  test('rejects unsupported types, binary text, invalid encoding and disguised images', async () => {
    const files = store();
    await expect(files.save(chunks('x'), 'file.pdf')).rejects.toThrow('支持');
    await expect(files.save(chunks(Buffer.from([0, 1, 2])), 'file.log')).rejects.toThrow('二进制');
    await expect(files.save(chunks(Buffer.from([0xff])), 'file.txt')).rejects.toThrow('UTF-8');
    await expect(files.save(chunks('not an image'), 'file.png')).rejects.toThrow('图片内容');
    expect(readdirSync(files.root)).toEqual([]);
  });
  test('enforces limits with and without Content-Length and removes partial uploads', async () => {
    const files = store();
    await expect(files.save(chunks('x'), 'large.txt', String(TEXT_BYTES + 1))).rejects.toThrow('1MB');
    await expect(files.save(chunks(Buffer.alloc(TEXT_BYTES, 97), 'extra'), 'large.txt')).rejects.toThrow('1MB');
    async function* interrupted() { yield Buffer.from('partial'); throw new Error('client disconnected'); }
    await expect(files.save(interrupted(), 'partial.txt')).rejects.toThrow('disconnected');
    expect(readdirSync(files.root)).toEqual([]);
  });
  test('blocks path traversal, symlinks, unknown IDs and duplicate/oversized batches', async () => {
    const files = store(), a = await files.save(chunks('safe'), 'safe.txt');
    expect(() => files.get('../metadata.json')).toThrow(); expect(() => files.get('00000000-0000-4000-8000-000000000000')).toThrow();
    expect(() => files.resolve([a.id, a.id])).toThrow(); expect(() => files.resolve(Array(6).fill(a.id))).toThrow();
    unlinkSync(a.path); symlinkSync('/etc/passwd', a.path); expect(() => files.get(a.id)).toThrow();
  });
  test('only trusted uploaded IDs become CLI file references or image inputs', async () => {
    const files = store();
    const image = await files.save(chunks(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY9sAAAAASUVORK5CYII=', 'base64')), 'test.png');
    const text = await files.save(chunks('marker=TEST'), 'marker.log');
    const params = embedParams('turn/start', { input: [{ type: 'text', text: '' }], attachmentIds: [image.id, text.id], sandboxPolicy: { type: 'dangerFullAccess' } }, '/workspace', ids => files.resolve(ids));
    expect(params.input[1]).toEqual({ type: 'localImage', path: image.path });
    expect(params.input).toHaveLength(2); expect(params.sandboxPolicy).toEqual({ type: 'readOnly' });
    const parsed = parseAttachmentText(params.input[0].text);
    expect(parsed.attachments.map((a: any) => a.path)).toEqual([image.path, text.path]);
    expect(() => embedParams('turn/start', { input: [{ type: 'localImage', path: '/etc/passwd' }], attachmentIds: [image.id] }, '/workspace', ids => files.resolve(ids))).toThrow();
    expect(() => embedParams('turn/start', { input: [{ type: 'text', text: 'x' }], attachmentIds: ['/etc/passwd'] }, '/workspace', ids => files.resolve(ids))).toThrow();
  });
  test('history metadata roundtrips without treating arbitrary user text as attachments', () => {
    const file = { id: '00000000-0000-4000-8000-000000000000', name: '日志.txt', kind: 'text', path: '/safe/file.txt' };
    const value = formatAttachmentText('我的问题', [file]); expect(parseAttachmentText(value)).toEqual({ text: '我的问题', attachments: [file] });
    const invalid = '问题\n\n<webui_attachments>\n[{"id":"../../secret","name":"x","kind":"image"}]\n</webui_attachments>';
    expect(parseAttachmentText(invalid)).toEqual({ text: invalid, attachments: [] });
  });
});
