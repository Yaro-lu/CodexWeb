import { constants as flags } from 'node:fs';
import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import { pipeline } from 'node:stream/promises';

const formats = new Map([
  ['.png', ['image/png', '89504e470d0a1a0a']],
  ['.jpg', ['image/jpeg', 'ffd8ff']],
  ['.jpeg', ['image/jpeg', 'ffd8ff']],
  ['.gif', ['image/gif', '47494638']],
  ['.webp', ['image/webp', '52494646']],
]);
const limit = 8 * 1024 * 1024;

// Only the two read-only export mounts are visible here. Pin the parent directory
// while opening each child so replacing a path component cannot redirect the read.
export async function openImage(root, relative) {
  const parts = relative.split('/');
  const format = formats.get(extname(relative).toLowerCase());
  if (!format || relative.length > 1024 || parts.length > 12 ||
      parts.some(part => !part || part.startsWith('.') || /[\\\x00-\x1f\x7f]/.test(part))) throw Error('path');
  const [mime, magic] = format;
  let dir = await open(root, flags.O_RDONLY | flags.O_DIRECTORY | flags.O_NOFOLLOW);
  let image;
  try {
    const name = parts.pop();
    for (const part of parts) {
      const parent = dir;
      dir = await open(`/proc/self/fd/${parent.fd}/${part}`, flags.O_RDONLY | flags.O_DIRECTORY | flags.O_NOFOLLOW);
      await parent.close();
    }
    image = await open(`/proc/self/fd/${dir.fd}/${name}`, flags.O_RDONLY | flags.O_NONBLOCK | flags.O_NOFOLLOW);
    const stat = await image.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 12 || stat.size > limit) throw Error('file');
    const header = Buffer.alloc(12);
    await image.read(header, 0, 12, 0);
    if (!header.toString('hex').startsWith(magic) ||
        (mime === 'image/webp' && header.toString('ascii', 8) !== 'WEBP')) throw Error('format');
    return { image, mime, name, size: stat.size };
  } catch (error) {
    await image?.close();
    throw error;
  } finally {
    await dir.close();
  }
}

export async function serveImage(req, res) {
  const params = new URL(req.url, 'http://localhost').searchParams;
  const area = params.get('area');
  const root = area === 'data' ? '/exports/data' : area === 'visual' ? '/exports/visual' : null;
  const file = root && await openImage(root, params.get('file') || '').catch(() => null);
  if (!file) { res.writeHead(404); return res.end(); }
  const { image, mime, name, size } = file;
  try {
    res.writeHead(200, {
      'Content-Type': mime, 'Content-Length': size,
      'Content-Disposition': "inline; filename*=UTF-8''" + encodeURIComponent(name).replace(/'/g, '%27'),
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    await pipeline(image.createReadStream({ start: 0, end: size - 1, autoClose: false }), res);
  } finally {
    await image.close();
  }
}
