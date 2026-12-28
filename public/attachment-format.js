export const MAX_ATTACHMENTS = 5;
export const IMAGE_BYTES = 8 * 1024 * 1024;
export const TEXT_BYTES = 1024 * 1024;
export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp'];
export const TEXT_EXTENSIONS = ['txt', 'md', 'log', 'csv', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'xml', 'html', 'css', 'scss', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'py', 'go', 'rs', 'java', 'c', 'h', 'cpp', 'hpp', 'sql', 'sh', 'bash', 'zsh', 'env'];
export const ATTACHMENT_ACCEPT = [...IMAGE_EXTENSIONS, ...TEXT_EXTENSIONS].map(ext => '.' + ext).join(',');
export const validAttachmentId = id => typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
export function attachmentKind(name) {
  const ext = String(name).toLowerCase().split('.').pop();
  return IMAGE_EXTENSIONS.includes(ext) ? 'image' : TEXT_EXTENSIONS.includes(ext) ? 'text' : null;
}
const START = '\n\n<webui_attachments>\n';
const END = '\n</webui_attachments>';
export function formatAttachmentText(text, attachments) {
  if (!attachments.length) return text;
  const files = attachments.map(({ id, name, kind, path }) => ({ id, name, kind, ...(path ? { path } : {}) }));
  return (text || '请查看我上传的附件。') + START + JSON.stringify(files) + END;
}
export function parseAttachmentText(text) {
  const start = text.lastIndexOf(START);
  if (start < 0 || !text.endsWith(END)) return { text, attachments: [] };
  try {
    const files = JSON.parse(text.slice(start + START.length, -END.length));
    if (!Array.isArray(files) || !files.length || files.length > MAX_ATTACHMENTS || files.some(file =>
      !validAttachmentId(file?.id) || typeof file.name !== 'string' || !['image', 'text'].includes(file.kind))) return { text, attachments: [] };
    return { text: text.slice(0, start), attachments: files };
  } catch { return { text, attachments: [] }; }
}
