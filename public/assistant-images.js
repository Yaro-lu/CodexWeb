import DOMPurify from 'dompurify';
import { renderAssistantMarkdown } from './rendering.js';
import { validAttachmentId } from './attachment-format.js';

const raster = /\.(png|jpe?g|gif|webp)$/i;

function imageURL(element, threadId) {
  // Rebuild the URL from trusted route names. Never copy a model-provided src.
  let path = element.dataset.imagePath || '';
  if (path.startsWith('/codex/api/attachments/')) {
    const id = path.slice('/codex/api/attachments/'.length);
    return validAttachmentId(id) ? '/codex/api/attachments/' + id : null;
  }
  if (!path) {
    try {
      const source = new URL(element.dataset.imageSrc);
      const id = source.pathname.split('/').pop();
      return source.origin === location.origin && validAttachmentId(id) &&
        source.pathname === '/codex/api/attachments/' + id ? source.pathname : null;
    } catch { return null; }
  }
  try { path = decodeURIComponent(path); } catch { return null; }
  if (!raster.test(path) || path.includes('\\') || path.split('/').some(s => s.startsWith('.') && s !== '.codex')) return null;
  let area, file;
  if (path.startsWith('/mnt/data/')) {
    area = 'data';
    file = path.slice('/mnt/data/'.length);
  } else {
    const match = path.match(/^\/(?:home\/[^/]+|root)\/\.codex\/visualizations\/(\d{4}\/\d{2}\/\d{2}\/([^/]+)\/.+)$/);
    if (!match || match[2] !== threadId) return null;
    area = 'visual';
    file = match[1];
  }
  return '/codex/api/output?' + new URLSearchParams({area, file});
}

function enlarge(image) {
  const viewer = document.createElement('dialog');
  viewer.className = 'assistant-viewer';
  viewer.setAttribute('aria-label', '查看图片');
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '关闭';
  close.onclick = () => viewer.close();
  const save = document.createElement('a');
  save.href = image.src;
  save.download = '';
  save.textContent = '下载原图';
  const large = image.cloneNode();
  large.loading = 'eager';
  large.onclick = () => viewer.classList.toggle('zoom');
  large.onerror = () => large.replaceWith('图片已过期或无法加载');
  const controls = document.createElement('div');
  controls.append(save, close);
  const pane = document.createElement('div');
  pane.append(large);
  viewer.append(controls, pane);
  viewer.onclose = () => viewer.remove();
  viewer.onclick = event => { if (event.target === viewer) viewer.close(); };
  document.body.append(viewer);
  viewer.showModal();
}

export function renderAssistant(body, text, threadId) {
  const fragment = DOMPurify.sanitize(renderAssistantMarkdown(text), {
    RETURN_DOM_FRAGMENT: true, FORBID_TAGS: ['img', 'iframe', 'style'], FORBID_ATTR: ['style']
  });
  for (const node of fragment.querySelectorAll('button.message-image-button, a.file-citation.image-citation')) {
    const url = imageURL(node, threadId);
    const title = node.dataset.imageTitle || '图片';
    if (!url) {
      node.replaceWith(document.createTextNode(node.textContent || title + '（无法预览）'));
      continue;
    }
    if (node.tagName === 'A') {
      node.href = url;
      node.download = '';
      continue;
    }
    const button = document.createElement('button');
    button.className = 'assistant-image';
    button.type = 'button';
    button.setAttribute('aria-label', '放大图片 ' + title);
    const image = document.createElement('img');
    image.alt = title;
    image.loading = 'lazy';
    image.decoding = 'async';
    image.onerror = () => button.replaceWith(document.createTextNode(title + '（图片已过期或不可用）'));
    button.onclick = event => { event.preventDefault(); enlarge(image); };
    button.append(image);
    node.replaceWith(button);
    image.src = url;
  }
  body.replaceChildren(fragment);
}
