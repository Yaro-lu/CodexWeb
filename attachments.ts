import { mkdirSync, realpathSync, lstatSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { attachmentKind, validAttachmentId, IMAGE_BYTES, TEXT_BYTES, MAX_ATTACHMENTS } from './public/attachment-format.js';

export class AttachmentError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
export type Attachment = { id: string; name: string; kind: 'image' | 'text'; size: number; path: string; mime: string };
const imageMime: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
export class AttachmentStore {
  root: string;
  private uploads = 0;
  constructor(root: string) {
    mkdirSync(root, { recursive: true, mode: 0o700 }); this.root = realpathSync(root);
  }
  async save(body: AsyncIterable<Uint8Array>, originalName: string, contentLength?: string): Promise<Attachment> {
    const name = Array.from(originalName.split(/[\\/]/).pop()!.replace(/[\x00-\x1f\x7f<>]/g, '_').trim()).slice(-160).join('');
    const kind = attachmentKind(name);
    if (!kind) throw new AttachmentError('支持 PNG、JPEG、WebP 图片和常见文本、代码、日志文件。');
    const limit = kind === 'image' ? IMAGE_BYTES : TEXT_BYTES;
    if (contentLength && (!/^\d+$/.test(contentLength) || Number(contentLength) > limit)) throw new AttachmentError(kind === 'image' ? '图片最大 8MB。' : '文本文件最大 1MB。', 413);
    if (this.uploads >= 2) throw new AttachmentError('已有附件正在上传，请稍后重试。', 429);
    this.uploads++;
    const id = randomUUID(), directory = join(this.root, id), path = join(directory, 'file' + extname(name).toLowerCase());
    let file: Awaited<ReturnType<typeof open>> | undefined;
    try {
      mkdirSync(directory, { mode: 0o700 }); file = await open(path, 'wx', 0o600);
      let size = 0, header = Buffer.alloc(0);
      for await (const data of body) {
        const chunk = Buffer.from(data); size += chunk.length;
        if (size > limit) continue; // Drain oversized requests without retaining their bytes.
        if (header.length < 32) header = Buffer.concat([header, chunk.subarray(0, 32 - header.length)]);
        await file.writeFile(chunk);
      }
      await file.close(); file = undefined;
      if (size > limit) throw new AttachmentError(kind === 'image' ? '图片最大 8MB。' : '文本文件最大 1MB。', 413);
      if (!size) throw new AttachmentError('文件为空。');
      const ext = extname(name).toLowerCase();
      if (kind === 'image') {
        const valid = ext === '.png' ? header.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
          : ext === '.webp' ? header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP'
          : header[0] === 255 && header[1] === 216 && header[2] === 255;
        if (!valid) throw new AttachmentError('图片内容与扩展名不符，请选择 PNG、JPEG 或 WebP 图片。');
      } else {
        let text: string;
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path)); }
        catch { throw new AttachmentError('文本文件请使用 UTF-8 编码。'); }
        if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) throw new AttachmentError('文件包含二进制内容，请上传文本文件。');
      }
      const attachment: Attachment = { id, name, kind, size, path, mime: kind === 'image' ? imageMime[ext] : 'text/plain; charset=utf-8' };
      writeFileSync(join(directory, 'metadata.json'), JSON.stringify({ ...attachment, createdAt: new Date().toISOString() }), { flag: 'wx', mode: 0o600 });
      return attachment;
    } catch (error) {
      await file?.close().catch(() => {}); rmSync(directory, { recursive: true, force: true }); throw error;
    } finally { this.uploads--; }
  }
  get(id: unknown): Attachment {
    if (!validAttachmentId(id)) throw new AttachmentError('无效的附件标识。', 404);
    try {
      const directory = join(this.root, id as string), metadata = join(directory, 'metadata.json');
      if (lstatSync(directory).isSymbolicLink() || !lstatSync(metadata).isFile() || lstatSync(metadata).isSymbolicLink()) throw new Error();
      const a = JSON.parse(readFileSync(metadata, 'utf8'));
      const path = join(directory, 'file' + extname(a.name).toLowerCase());
      if (a.id !== id || !['image', 'text'].includes(a.kind) || attachmentKind(a.name) !== a.kind
        || !lstatSync(path).isFile() || lstatSync(path).isSymbolicLink() || realpathSync(directory) !== directory || realpathSync(path) !== path) throw new Error();
      return { id: a.id, name: a.name, kind: a.kind, size: lstatSync(path).size, path, mime: a.kind === 'image' ? imageMime[extname(a.name).toLowerCase()] : 'text/plain; charset=utf-8' };
    } catch { throw new AttachmentError('附件不存在或已不可用，请重新上传。', 404); }
  }
  resolve(ids: unknown): Attachment[] {
    if (!Array.isArray(ids) || ids.length > MAX_ATTACHMENTS || new Set(ids).size !== ids.length) throw new AttachmentError('每条消息最多添加 5 个不同的附件。');
    return ids.map(id => this.get(id));
  }
}
