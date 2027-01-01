import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, link, symlink, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openImage } from '../gateway/output.mjs';

test('exported images use a pinned regular file below the allowed directory', async t => {
  const root = await mkdtemp(join(tmpdir(), 'output-test-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  await mkdir(join(root, 'demo'));
  const p = join(root, 'demo', '样例.png');
  await writeFile(p, png);
  const { image, mime, size } = await openImage(root, 'demo/样例.png');
  assert.equal(mime, 'image/png');
  assert.equal(size, png.length);
  assert.deepEqual(await image.readFile(), png);
  await image.close();

  await symlink('demo', join(root, 'alias'));
  await symlink(p, join(root, 'alias.png'));
  await writeFile(join(root, 'bad.png'), '<svg onload="alert(1)"/>');
  await writeFile(join(root, 'large.png'), png);
  await truncate(join(root, 'large.png'), 8 * 1024 * 1024 + 1);
  for (const path of ['../demo/样例.png', '/demo/样例.png', 'alias/样例.png', 'alias.png',
    'bad.png', 'large.png', 'a.svg', '.hidden.png', 'demo/../demo/样例.png']) {
    await assert.rejects(openImage(root, path), path);
  }
  await link(p, join(root, 'hard.png'));
  await assert.rejects(openImage(root, 'hard.png'));
});
