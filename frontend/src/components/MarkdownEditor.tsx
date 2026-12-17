import React, {useEffect, useRef, useState} from 'react';
import {api, ApiError} from '../api/client';

export interface MarkdownEditorProps {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  minHeight?: string;
  fillHeight?: boolean;
  onInsertTemplate?: () => void;
  templateLabel?: string;
  onUploadError?: (msg: string) => void;
}

type EditorMode = 'visual' | 'markdown' | 'preview';

interface UploadedAttachment {
  name?: string;
  url: string;
  canonicalUrl?: string;
  thumbUrl?: string;
  storage?: string;
  key?: string;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isSafeUrl(url: string): boolean {
  const u = (url || '').trim();
  return u.startsWith('http://') || u.startsWith('https://') || u.startsWith('/');
}

/** 行内 Markdown -> 安全 HTML（供所见即所得编辑区渲染） */
function inlineMarkdownToHtml(raw: string): string {
  const tokens: string[] = [];
  const stash = (html: string) => {
    const idx = tokens.length;
    tokens.push(html);
    return `\u0000T${idx}\u0000`;
  };

  let s = raw;
  // 图片 ![alt](url)
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt: string, url: string) => {
    if (!isSafeUrl(url)) return escapeHtml(_);
    const safeAlt = escapeHtml(alt || '图片');
    const safeUrl = escapeHtml(url);
    return stash(
      `<img src="${safeUrl}" data-md-src="${safeUrl}" alt="${safeAlt}" class="md-inline-img" />`,
    );
  });
  // 链接 [label](url)
  s = s.replace(/\[([^\]]+)\]\(((?:https?:\/\/|\/)[^)\s]+)\)/g, (_, label: string, url: string) =>
    stash(
      `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`,
    ),
  );
  // 行内代码 `code`
  s = s.replace(/`([^`]+)`/g, (_, code: string) => stash(`<code>${escapeHtml(code)}</code>`));

  // 其余内容先做 HTML 转义，再处理粗体 / 删除线 / 斜体
  s = escapeHtml(s);
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  s = s.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');

  return s.replace(/\u0000T(\d+)\u0000/g, (_, idx) => tokens[Number(idx)] ?? '');
}

/** 块级 Markdown -> HTML（供所见即所得编辑区渲染） */
function markdownToHtml(md: string): string {
  if (!md || !md.trim()) return '';
  const segments = md.split(/(```[\s\S]*?```)/g);
  const out: string[] = [];

  for (const seg of segments) {
    if (seg.startsWith('```') && seg.endsWith('```')) {
      const body = seg.slice(3, -3);
      const firstNl = body.indexOf('\n');
      const code = firstNl !== -1 ? body.slice(firstNl + 1) : body;
      out.push(`<pre><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`);
      continue;
    }

    const lines = seg.split(/\r?\n/);
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];

      if (!line.trim()) {
        i++;
        continue;
      }

      if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
        out.push('<hr />');
        i++;
        continue;
      }

      // GFM 表格
      if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|/.test(lines[i + 1])) {
        const parseRow = (r: string) =>
          r
            .trim()
            .replace(/^\|/, '')
            .replace(/\|$/, '')
            .split('|')
            .map((c) => c.trim());
        const headers = parseRow(line);
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
          rows.push(parseRow(lines[i]));
          i++;
        }
        const ths = headers.map((h) => `<th>${inlineMarkdownToHtml(h)}</th>`).join('');
        const trs = rows
          .map((r) => `<tr>${r.map((c) => `<td>${inlineMarkdownToHtml(c)}</td>`).join('')}</tr>`)
          .join('');
        out.push(`<table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`);
        continue;
      }

      // 标题
      const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
      if (hMatch) {
        const lvl = hMatch[1].length;
        out.push(`<h${lvl}>${inlineMarkdownToHtml(hMatch[2])}</h${lvl}>`);
        i++;
        continue;
      }

      // 引用
      if (line.trimStart().startsWith('>')) {
        const quoteLines: string[] = [];
        while (i < lines.length && lines[i].trimStart().startsWith('>')) {
          quoteLines.push(inlineMarkdownToHtml(lines[i].trimStart().replace(/^>\s?/, '')));
          i++;
        }
        out.push(`<blockquote>${quoteLines.join('<br />')}</blockquote>`);
        continue;
      }

      // 任务清单
      if (/^\s*[-*]\s+\[[ xX]\]\s+/.test(line)) {
        while (i < lines.length && /^\s*[-*]\s+\[[ xX]\]\s+/.test(lines[i])) {
          const m = lines[i].match(/^\s*[-*]\s+\[([ xX])\]\s+(.*)$/)!;
          const checked = m[1].toLowerCase() === 'x';
          out.push(
            `<div data-task="1" class="md-task-row"><input type="checkbox" ${checked ? 'checked="checked"' : ''} /><span>${inlineMarkdownToHtml(m[2])}</span></div>`,
          );
          i++;
        }
        continue;
      }

      // 无序列表
      if (/^\s*[-*]\s+/.test(line)) {
        const items: string[] = [];
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i]) && !/^\s*[-*]\s+\[[ xX]\]\s+/.test(lines[i])) {
          const m = lines[i].match(/^\s*[-*]\s+(.*)$/)!;
          items.push(`<li>${inlineMarkdownToHtml(m[1])}</li>`);
          i++;
        }
        out.push(`<ul>${items.join('')}</ul>`);
        continue;
      }

      // 有序列表
      if (/^\s*\d+\.\s+/.test(line)) {
        const items: string[] = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          const m = lines[i].match(/^\s*\d+\.\s+(.*)$/)!;
          items.push(`<li>${inlineMarkdownToHtml(m[1])}</li>`);
          i++;
        }
        out.push(`<ol>${items.join('')}</ol>`);
        continue;
      }

      // 普通段落
      out.push(`<p>${inlineMarkdownToHtml(line)}</p>`);
      i++;
    }
  }

  return out.join('');
}

/** 将所见即所得 DOM 节点无损转换回纯 Markdown */
function domNodeToMarkdown(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.textContent || '').replace(/\u00A0/g, ' ');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';

  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();

  if (tag === 'br') return '\n';
  if (tag === 'hr') return '\n---\n\n';
  if (tag === 'img') {
    const src = el.getAttribute('data-md-src') || el.getAttribute('src') || '';
    const alt = (el.getAttribute('alt') || '图片').replace(/[\[\]()]/g, '');
    if (!src) return '';
    return `![${alt}](${src})`;
  }
  if (tag === 'input' && (el as HTMLInputElement).type === 'checkbox') {
    return '';
  }

  const childrenMd = () => Array.from(el.childNodes).map(domNodeToMarkdown).join('');

  if (tag === 'strong' || tag === 'b') {
    const inner = childrenMd();
    return inner.trim() ? `**${inner}**` : '';
  }
  if (tag === 'em' || tag === 'i') {
    const inner = childrenMd();
    return inner.trim() ? `*${inner}*` : '';
  }
  if (tag === 'del' || tag === 's' || tag === 'strike') {
    const inner = childrenMd();
    return inner.trim() ? `~~${inner}~~` : '';
  }
  if (tag === 'code') {
    if (el.parentElement?.tagName.toLowerCase() === 'pre') {
      return el.textContent || '';
    }
    const inner = el.textContent || '';
    return inner ? `\`${inner}\`` : '';
  }
  if (tag === 'pre') {
    const code = (el.textContent || '').replace(/\n$/, '');
    return `\`\`\`\n${code}\n\`\`\`\n\n`;
  }
  if (tag === 'a') {
    const href = el.getAttribute('href') || '';
    const inner = childrenMd().trim() || href;
    return href ? `[${inner}](${href})` : inner;
  }
  if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4') {
    const level = Number(tag[1]);
    const inner = childrenMd().replace(/\n+/g, ' ').trim();
    return inner ? `${'#'.repeat(level)} ${inner}\n\n` : '';
  }
  if (tag === 'blockquote') {
    const inner = childrenMd().trim();
    if (!inner) return '';
    return (
      inner
        .split('\n')
        .map((l) => `> ${l}`)
        .join('\n') + '\n\n'
    );
  }
  if (tag === 'ul') {
    const items = Array.from(el.children)
      .filter((c) => c.tagName.toLowerCase() === 'li')
      .map((li) => `- ${domNodeToMarkdown(li).trim()}`);
    return items.length ? items.join('\n') + '\n\n' : '';
  }
  if (tag === 'ol') {
    const items = Array.from(el.children)
      .filter((c) => c.tagName.toLowerCase() === 'li')
      .map((li, idx) => `${idx + 1}. ${domNodeToMarkdown(li).trim()}`);
    return items.length ? items.join('\n') + '\n\n' : '';
  }
  if (tag === 'li') {
    return childrenMd().replace(/\n+$/, '');
  }
  if (tag === 'table') {
    const allRows = Array.from(el.querySelectorAll('tr'));
    if (!allRows.length) return '';
    const matrix = allRows.map((tr) =>
      Array.from(tr.children).map((cell) => domNodeToMarkdown(cell).replace(/\n+/g, ' ').trim()),
    );
    const colCount = Math.max(...matrix.map((r) => r.length), 1);
    const padRow = (r: string[]) => Array.from({ length: colCount }, (_, idx) => r[idx] || '');
    const header = padRow(matrix[0]);
    const sep = Array.from({ length: colCount }, () => '---');
    const body = matrix.slice(1).map(padRow);
    const lines = [
      `| ${header.join(' | ')} |`,
      `| ${sep.join(' | ')} |`,
      ...body.map((r) => `| ${r.join(' | ')} |`),
    ];
    return lines.join('\n') + '\n\n';
  }
  if (el.getAttribute('data-task') === '1') {
    const cb = el.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
    const checked = cb?.checked ? 'x' : ' ';
    const text = childrenMd().replace(/\n+/g, ' ').trim();
    return `- [${checked}] ${text}\n`;
  }
  if (tag === 'p' || tag === 'div') {
    const inner = childrenMd().replace(/\n+$/, '');
    if (!inner.trim()) return '\n';
    return `${inner}\n`;
  }

  return childrenMd();
}

function htmlToMarkdown(root: HTMLElement): string {
  const raw = Array.from(root.childNodes).map(domNodeToMarkdown).join('');
  return raw.replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
}

/** 零依赖轻量 Markdown 行内解析（预览模式用） */
function renderInlineMarkdown(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const re =
    /(!\[[^\]]*\]\([^)\s]+\)|\[[^\]]+\]\((?:https?:\/\/|\/)[^)\s]+\)|`[^`]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let key = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith('![')) {
      const imgMatch = tok.match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
      if (imgMatch && isSafeUrl(imgMatch[2])) {
        parts.push(
          <a key={key++} href={imgMatch[2]} target="_blank" rel="noopener noreferrer" className="inline-block my-1.5">
            <img
              src={imgMatch[2]}
              alt={imgMatch[1] || '图片'}
              className="max-h-72 rounded-xl border border-slate-200 shadow-sm hover:opacity-95 transition-opacity"
            />
          </a>,
        );
      } else {
        parts.push(
          <span key={key++} className="text-xs text-slate-400 italic">
            {imgMatch?.[1] || tok}
          </span>,
        );
      }
    } else if (tok.startsWith('[')) {
      const linkMatch = tok.match(/^\[([^\]]+)\]\(((?:https?:\/\/|\/)[^)\s]+)\)$/);
      if (linkMatch) {
        parts.push(
          <a
            key={key++}
            href={linkMatch[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="text-indigo-600 hover:text-indigo-800 underline underline-offset-2 break-all"
          >
            {linkMatch[1]}
          </a>,
        );
      } else {
        parts.push(tok);
      }
    } else if (tok.startsWith('`')) {
      parts.push(
        <code key={key++} className="px-1.5 py-0.5 rounded bg-slate-100 text-indigo-700 font-mono text-xs">
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (tok.startsWith('**')) {
      parts.push(
        <strong key={key++} className="font-semibold text-slate-900">
          {tok.slice(2, -2)}
        </strong>,
      );
    } else if (tok.startsWith('~~')) {
      parts.push(
        <del key={key++} className="line-through text-slate-400">
          {tok.slice(2, -2)}
        </del>,
      );
    } else if (tok.startsWith('*')) {
      parts.push(
        <em key={key++} className="italic">
          {tok.slice(1, -1)}
        </em>,
      );
    }
    last = m.index + tok.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/** 零依赖轻量 Markdown 块级渲染（只读预览用） */
export const MarkdownPreview: React.FC<{ content: string }> = ({ content }) => {
  const segments = content.split(/(```[\s\S]*?```)/g);
  return (
    <div className="space-y-1.5 text-sm leading-relaxed text-slate-800 break-words">
      {segments.map((seg, sIdx) => {
        if (seg.startsWith('```') && seg.endsWith('```')) {
          const body = seg.slice(3, -3);
          const firstNl = body.indexOf('\n');
          const lang = firstNl !== -1 ? body.slice(0, firstNl).trim() : '';
          const code = firstNl !== -1 ? body.slice(firstNl + 1) : body;
          return (
            <div key={`code-${sIdx}`} className="my-2 rounded-xl overflow-hidden border border-slate-800 bg-slate-900">
              {lang && (
                <div className="px-3 py-1 bg-slate-800/90 text-[11px] font-mono text-slate-300 border-b border-slate-700/60">
                  {lang}
                </div>
              )}
              <pre className="p-3 text-xs font-mono text-slate-100 overflow-x-auto leading-relaxed">
                <code>{code}</code>
              </pre>
            </div>
          );
        }

        const lines = seg.split(/\r?\n/);
        const nodes: React.ReactNode[] = [];
        let i = 0;

        while (i < lines.length) {
          const line = lines[i];
          if (!line.trim()) {
            i++;
            continue;
          }

          if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
            nodes.push(<hr key={`hr-${sIdx}-${i}`} className="my-3 border-slate-200" />);
            i++;
            continue;
          }

          if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|/.test(lines[i + 1])) {
            const parseRow = (r: string) =>
              r
                .trim()
                .replace(/^\|/, '')
                .replace(/\|$/, '')
                .split('|')
                .map((c) => c.trim());
            const headers = parseRow(line);
            i += 2;
            const bodyRows: string[][] = [];
            while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
              bodyRows.push(parseRow(lines[i]));
              i++;
            }
            nodes.push(
              <div key={`tbl-${sIdx}-${i}`} className="my-2 overflow-x-auto">
                <table className="min-w-full text-xs border-collapse border border-slate-200 rounded-lg overflow-hidden">
                  <thead className="bg-slate-50 text-slate-700">
                    <tr>
                      {headers.map((h, hi) => (
                        <th key={hi} className="border border-slate-200 px-2.5 py-1.5 text-left font-semibold">
                          {renderInlineMarkdown(h)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {bodyRows.map((row, ri) => (
                      <tr key={ri} className="bg-white">
                        {row.map((cell, ci) => (
                          <td key={ci} className="border border-slate-200 px-2.5 py-1.5 text-slate-700">
                            {renderInlineMarkdown(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>,
            );
            continue;
          }

          const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
          if (hMatch) {
            const level = hMatch[1].length;
            const cls =
              level === 1
                ? 'text-lg font-bold text-slate-900 mt-3 mb-1 pb-1 border-b border-slate-100'
                : level === 2
                  ? 'text-base font-bold text-slate-900 mt-2.5 mb-1'
                  : level === 3
                    ? 'text-sm font-bold text-slate-800 mt-2 mb-0.5'
                    : 'text-sm font-semibold text-slate-800 mt-1.5';
            nodes.push(
              <div key={`h-${sIdx}-${i}`} className={cls}>
                {renderInlineMarkdown(hMatch[2])}
              </div>,
            );
            i++;
            continue;
          }

          if (line.trimStart().startsWith('>')) {
            const quoteText = line.trimStart().replace(/^>\s?/, '');
            nodes.push(
              <blockquote
                key={`bq-${sIdx}-${i}`}
                className="my-1 pl-3 border-l-2 border-indigo-300 bg-indigo-50/40 py-1 pr-2 rounded-r text-slate-600 text-xs"
              >
                {renderInlineMarkdown(quoteText)}
              </blockquote>,
            );
            i++;
            continue;
          }

          const taskMatch = line.match(/^(\s*)[-*]\s+\[([ xX])\]\s+(.*)$/);
          if (taskMatch) {
            const checked = taskMatch[2].toLowerCase() === 'x';
            const indentPx = Math.min(taskMatch[1].length * 8, 32);
            nodes.push(
              <div key={`task-${sIdx}-${i}`} className="flex items-start gap-2" style={{ paddingLeft: indentPx }}>
                <input
                  type="checkbox"
                  checked={checked}
                  readOnly
                  className="mt-1 rounded border-slate-300 text-indigo-600 shrink-0"
                />
                <span className={checked ? 'line-through text-slate-400' : 'text-slate-700'}>
                  {renderInlineMarkdown(taskMatch[3])}
                </span>
              </div>,
            );
            i++;
            continue;
          }

          const liMatch = line.match(/^(\s*)([-*]|\d+\.)\s+(.*)$/);
          if (liMatch) {
            const indentPx = Math.min(liMatch[1].length * 8, 32);
            const marker = liMatch[2] === '-' || liMatch[2] === '*' ? '•' : liMatch[2];
            nodes.push(
              <div key={`li-${sIdx}-${i}`} className="flex items-start gap-1.5" style={{ paddingLeft: indentPx + 4 }}>
                <span className="text-indigo-500 font-semibold shrink-0">{marker}</span>
                <span className="flex-1 text-slate-700">{renderInlineMarkdown(liMatch[3])}</span>
              </div>,
            );
            i++;
            continue;
          }

          nodes.push(
            <p key={`p-${sIdx}-${i}`} className="whitespace-pre-wrap break-words">
              {renderInlineMarkdown(line)}
            </p>,
          );
          i++;
        }

        return <React.Fragment key={`seg-${sIdx}`}>{nodes}</React.Fragment>;
      })}
    </div>
  );
};

export default function MarkdownEditor({
  value,
  onChange,
  placeholder = '直接输入描述，或粘贴 (⌘V / Ctrl+V) / 拖拽截图即时展示...',
  minHeight = '260px',
  fillHeight = false,
  onInsertTemplate,
  templateLabel = '+ 一键填充专业模板',
  onUploadError,
}: MarkdownEditorProps) {
  const [mode, setMode] = useState<EditorMode>('visual');
  const [fullscreen, setFullscreen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);

  const visualRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const lastEmittedMdRef = useRef<string | null>(null);

  // 同步外部 value 变化（如一键填充模板、打开已有工单、从源码切回可视化）到 contentEditable
  useEffect(() => {
    if (mode !== 'visual') return;
    const el = visualRef.current;
    if (!el) return;
    if (lastEmittedMdRef.current === value) return;
    el.innerHTML = markdownToHtml(value);
    lastEmittedMdRef.current = value;
  }, [value, mode]);

  useEffect(() => {
    if (!fullscreen && !lightboxSrc) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (lightboxSrc) setLightboxSrc(null);
        else setFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [fullscreen, lightboxSrc]);

  const syncVisualToMarkdown = () => {
    const el = visualRef.current;
    if (!el) return;
    const md = htmlToMarkdown(el);
    lastEmittedMdRef.current = md;
    onChange(md);
  };

  /** 插入 HTML 到可视化编辑区当前光标处 */
  const insertHtmlAtCursor = (html: string) => {
    const el = visualRef.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !el.contains(sel.anchorNode)) {
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
    document.execCommand('insertHTML', false, html);
    syncVisualToMarkdown();
  };

  /** 上传图片并获取永久可用的干净地址（TOS 使用 /api/attachments/tos/{key} 避免 1 小时签名过期） */
  const uploadFilesToPermanentUrls = async (files: File[]) => {
    const imageFiles = files.filter((f) => f.type.startsWith('image/'));
    if (!imageFiles.length) return [];
    setUploading(true);
    try {
      return await Promise.all(
        imageFiles.map(async (file) => {
          const fd = new FormData();
          fd.append('file', file);
          const res = await api.upload<UploadedAttachment>('/api/attachments/upload', fd);
          const alt = (res.name || file.name || '截图').replace(/[\[\]()]/g, '');
          const permanentUrl =
            res.storage === 'volcengine_tos' && res.key
              ? `/api/attachments/tos/${res.key
                  .replace(/^\/+/, '')
                  .split('/')
                  .map((seg) => encodeURIComponent(seg))
                  .join('/')}`
              : res.url;
          return { alt, url: permanentUrl };
        }),
      );
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '图片上传失败，请重试';
      onUploadError?.(msg);
      return [];
    } finally {
      setUploading(false);
    }
  };

  const applyMarkdownEdit = (
    transformer: (
      text: string,
      start: number,
      end: number,
    ) => { nextText: string; nextStart: number; nextEnd: number },
  ) => {
    const el = textareaRef.current;
    const text = valueRef.current;
    const start = el ? el.selectionStart : text.length;
    const end = el ? el.selectionEnd : text.length;
    const { nextText, nextStart, nextEnd } = transformer(text, start, end);
    lastEmittedMdRef.current = null;
    onChange(nextText);
    requestAnimationFrame(() => {
      const target = textareaRef.current;
      if (!target) return;
      target.focus();
      target.setSelectionRange(nextStart, nextEnd);
    });
  };

  const uploadAndInsertImages = async (files: File[]) => {
    const imageFiles = files.filter((f) => f.type.startsWith('image/'));
    if (!imageFiles.length) return;

    if (mode === 'visual') {
      const uploaded = await uploadFilesToPermanentUrls(imageFiles);
      if (!uploaded.length) return;
      const html =
        uploaded
          .map(
            (im) =>
              `<p><img src="${escapeHtml(im.url)}" data-md-src="${escapeHtml(im.url)}" alt="${escapeHtml(im.alt)}" class="md-inline-img" /></p>`,
          )
          .join('') + '<p><br /></p>';
      insertHtmlAtCursor(html);
      return;
    }

    // Markdown 源码模式
    const placeholderTag = `![正在上传图片(${imageFiles.length})...]()`;
    applyMarkdownEdit((text, start, end) => {
      const sep = start > 0 && text[start - 1] !== '\n' ? '\n' : '';
      const nextText = text.slice(0, start) + sep + placeholderTag + '\n' + text.slice(end);
      const pos = start + sep.length + placeholderTag.length + 1;
      return { nextText, nextStart: pos, nextEnd: pos };
    });

    const uploaded = await uploadFilesToPermanentUrls(imageFiles);
    if (uploaded.length) {
      const md = uploaded.map((im) => `![${im.alt}](${im.url})`).join('\n');
      lastEmittedMdRef.current = null;
      onChange(valueRef.current.replace(placeholderTag, md));
    } else {
      lastEmittedMdRef.current = null;
      onChange(valueRef.current.replace(`${placeholderTag}\n`, '').replace(placeholderTag, ''));
    }
  };

  // --- 可视化模式粘贴处理：图片直接上传并插入 <img>，文字转为干净纯文本避免带入网页杂乱样式 ---
  const handleVisualPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const items = Array.from(e.clipboardData?.items || []);
    const imageFiles: File[] = [];
    for (const item of items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) imageFiles.push(f);
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      void uploadAndInsertImages(imageFiles);
      return;
    }

    // 纯文本粘贴，避免从网页/飞书/Word 复制带入异常背景色和字号
    const plain = e.clipboardData?.getData('text/plain');
    if (plain !== undefined) {
      e.preventDefault();
      document.execCommand('insertText', false, plain);
      syncVisualToMarkdown();
    }
  };

  const handleVisualKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      document.execCommand('bold');
      syncVisualToMarkdown();
      return;
    }
    if (mod && e.key.toLowerCase() === 'i') {
      e.preventDefault();
      document.execCommand('italic');
      syncVisualToMarkdown();
      return;
    }
    if (mod && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      const url = window.prompt('请输入链接地址 (https://...)');
      if (url && isSafeUrl(url)) {
        document.execCommand('createLink', false, url.trim());
        syncVisualToMarkdown();
      }
    }
  };

  // --- Markdown 源码模式粘贴 & 快捷键 ---
  const handleTextareaPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items || []);
    const files: File[] = [];
    for (const item of items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      void uploadAndInsertImages(files);
    }
  };

  const wrapMd = (before: string, after: string, fallback: string) => {
    applyMarkdownEdit((text, start, end) => {
      const selected = text.slice(start, end);
      const inner = selected || fallback;
      const nextText = text.slice(0, start) + before + inner + after + text.slice(end);
      const selStart = start + before.length;
      return { nextText, nextStart: selStart, nextEnd: selStart + inner.length };
    });
  };

  const prefixMd = (prefix: string, fallback: string) => {
    applyMarkdownEdit((text, start, end) => {
      const lineStart = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
      const lineEndIdx = text.indexOf('\n', end);
      const lineEnd = lineEndIdx === -1 ? text.length : lineEndIdx;
      const block = text.slice(lineStart, lineEnd);
      if (!block.trim()) {
        const inserted = prefix + fallback;
        return {
          nextText: text.slice(0, lineStart) + inserted + text.slice(lineEnd),
          nextStart: lineStart + prefix.length,
          nextEnd: lineStart + inserted.length,
        };
      }
      const transformed = block
        .split('\n')
        .map((line, idx) => (prefix === '1. ' ? `${idx + 1}. ${line}` : `${prefix}${line}`))
        .join('\n');
      return {
        nextText: text.slice(0, lineStart) + transformed + text.slice(lineEnd),
        nextStart: lineStart,
        nextEnd: lineStart + transformed.length,
      };
    });
  };

  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      wrapMd('**', '**', '加粗文字');
    } else if (mod && e.key.toLowerCase() === 'i') {
      e.preventDefault();
      wrapMd('*', '*', '斜体文字');
    } else if (mod && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      wrapMd('[', '](https://)', '链接文字');
    } else if (e.key === 'Tab') {
      e.preventDefault();
      applyMarkdownEdit((text, start, end) => ({
        nextText: text.slice(0, start) + '  ' + text.slice(end),
        nextStart: start + 2,
        nextEnd: start + 2,
      }));
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    setDragging(false);
    const files = Array.from(e.dataTransfer?.files || []).filter((f) => f.type.startsWith('image/'));
    if (files.length > 0) {
      e.preventDefault();
      if (mode === 'preview') setMode('visual');
      requestAnimationFrame(() => void uploadAndInsertImages(files));
    }
  };

  // --- 统一工具栏动作（同时适配「可视化」与「Markdown」模式） ---
  const execToolbar = (action: string) => {
    if (mode === 'preview') {
      setMode('visual');
      return;
    }

    if (mode === 'visual') {
      visualRef.current?.focus();
      switch (action) {
        case 'h2':
          document.execCommand('formatBlock', false, 'h2');
          syncVisualToMarkdown();
          break;
        case 'h3':
          document.execCommand('formatBlock', false, 'h3');
          syncVisualToMarkdown();
          break;
        case 'bold':
          document.execCommand('bold');
          syncVisualToMarkdown();
          break;
        case 'italic':
          document.execCommand('italic');
          syncVisualToMarkdown();
          break;
        case 'strike':
          document.execCommand('strikeThrough');
          syncVisualToMarkdown();
          break;
        case 'ul':
          document.execCommand('insertUnorderedList');
          syncVisualToMarkdown();
          break;
        case 'ol':
          document.execCommand('insertOrderedList');
          syncVisualToMarkdown();
          break;
        case 'task':
          insertHtmlAtCursor('<div data-task="1" class="md-task-row"><input type="checkbox" /><span>待办事项</span></div><p><br /></p>');
          break;
        case 'quote':
          document.execCommand('formatBlock', false, 'blockquote');
          syncVisualToMarkdown();
          break;
        case 'inlineCode': {
          const sel = window.getSelection()?.toString() || 'code';
          insertHtmlAtCursor(`<code>${escapeHtml(sel)}</code>&nbsp;`);
          break;
        }
        case 'codeBlock':
          insertHtmlAtCursor('<pre><code>在此粘贴日志或代码</code></pre><p><br /></p>');
          break;
        case 'table':
          insertHtmlAtCursor(
            '<table><thead><tr><th>项目</th><th>说明</th><th>备注</th></tr></thead><tbody><tr><td>示例</td><td>内容</td><td>-</td></tr></tbody></table><p><br /></p>',
          );
          break;
        case 'link': {
          const url = window.prompt('请输入链接地址 (https://...)');
          if (url && isSafeUrl(url)) {
            const selText = window.getSelection()?.toString();
            if (selText) {
              document.execCommand('createLink', false, url.trim());
              syncVisualToMarkdown();
            } else {
              insertHtmlAtCursor(
                `<a href="${escapeHtml(url.trim())}" target="_blank" rel="noopener noreferrer">${escapeHtml(url.trim())}</a>&nbsp;`,
              );
            }
          }
          break;
        }
      }
      return;
    }

    // Markdown 源码模式
    switch (action) {
      case 'h2':
        prefixMd('## ', '二级标题');
        break;
      case 'h3':
        prefixMd('### ', '三级标题');
        break;
      case 'bold':
        wrapMd('**', '**', '加粗文字');
        break;
      case 'italic':
        wrapMd('*', '*', '斜体文字');
        break;
      case 'strike':
        wrapMd('~~', '~~', '删除文字');
        break;
      case 'ul':
        prefixMd('- ', '列表项');
        break;
      case 'ol':
        prefixMd('1. ', '步骤说明');
        break;
      case 'task':
        prefixMd('- [ ] ', '待办事项');
        break;
      case 'quote':
        prefixMd('> ', '引用说明');
        break;
      case 'inlineCode':
        wrapMd('`', '`', 'code');
        break;
      case 'codeBlock':
        applyMarkdownEdit((text, start, end) => {
          const prefix = start > 0 && text[start - 1] !== '\n' ? '\n\n' : '';
          const snippet = '```\n在此粘贴日志或代码\n```';
          const base = start + prefix.length;
          return {
            nextText: text.slice(0, start) + prefix + snippet + text.slice(end),
            nextStart: base + 4,
            nextEnd: base + 14,
          };
        });
        break;
      case 'table':
        applyMarkdownEdit((text, start, end) => {
          const prefix = start > 0 && text[start - 1] !== '\n' ? '\n\n' : '';
          const snippet = '| 项目 | 说明 | 备注 |\n| --- | --- | --- |\n| 示例 | 内容 | - |';
          const pos = start + prefix.length + snippet.length;
          return {
            nextText: text.slice(0, start) + prefix + snippet + text.slice(end),
            nextStart: pos,
            nextEnd: pos,
          };
        });
        break;
      case 'link':
        wrapMd('[', '](https://)', '链接文字');
        break;
    }
  };

  const toolBtnClass =
    'px-1.5 py-1 rounded-md text-xs font-medium text-slate-600 hover:text-indigo-700 hover:bg-indigo-50/80 active:bg-indigo-100 transition-colors flex items-center justify-center gap-1 select-none';

  return (
    <>
      <style>{`
        .md-visual-surface:empty::before {
          content: attr(data-placeholder);
          color: #94a3b8;
          pointer-events: none;
        }
        .md-visual-surface h1 { font-size: 1.125rem; font-weight: 700; color: #0f172a; margin: 0.5rem 0 0.25rem; }
        .md-visual-surface h2 { font-size: 1rem; font-weight: 700; color: #0f172a; margin: 0.5rem 0 0.25rem; }
        .md-visual-surface h3 { font-size: 0.875rem; font-weight: 700; color: #1e293b; margin: 0.4rem 0 0.2rem; }
        .md-visual-surface p { margin: 0.2rem 0; min-height: 1.25em; }
        .md-visual-surface ul { list-style: disc; padding-left: 1.25rem; margin: 0.25rem 0; }
        .md-visual-surface ol { list-style: decimal; padding-left: 1.25rem; margin: 0.25rem 0; }
        .md-visual-surface blockquote {
          margin: 0.35rem 0; padding: 0.25rem 0.65rem; border-left: 3px solid #a5b4fc;
          background: rgba(238, 242, 255, 0.45); border-radius: 0 0.375rem 0.375rem 0; color: #475569;
        }
        .md-visual-surface code {
          padding: 0.1rem 0.35rem; border-radius: 0.25rem; background: #f1f5f9;
          color: #4338ca; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.75rem;
        }
        .md-visual-surface pre {
          margin: 0.4rem 0; padding: 0.65rem 0.85rem; border-radius: 0.75rem;
          background: #0f172a; color: #f1f5f9; overflow-x: auto; font-size: 0.75rem; line-height: 1.5;
        }
        .md-visual-surface pre code {
          padding: 0; background: transparent; color: inherit; font-size: inherit;
        }
        .md-visual-surface table {
          width: 100%; border-collapse: collapse; margin: 0.4rem 0; font-size: 0.75rem;
        }
        .md-visual-surface th, .md-visual-surface td {
          border: 1px solid #cbd5e1; padding: 0.35rem 0.6rem; text-align: left;
        }
        .md-visual-surface th { background: #f8fafc; font-weight: 600; color: #334155; }
        .md-visual-surface a { color: #4f46e5; text-decoration: underline; }
        .md-visual-surface hr { border: 0; border-top: 1px solid #e2e8f0; margin: 0.6rem 0; }
        .md-visual-surface .md-task-row {
          display: flex; align-items: flex-start; gap: 0.4rem; margin: 0.2rem 0;
        }
        .md-visual-surface .md-task-row input[type="checkbox"] {
          margin-top: 0.25rem; accent-color: #4f46e5; cursor: pointer;
        }
        .md-visual-surface img.md-inline-img,
        .md-visual-surface img {
          display: block; max-width: 100%; max-height: 280px; width: auto; height: auto;
          margin: 0.45rem 0; border-radius: 0.75rem; border: 1px solid #e2e8f0;
          box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08); cursor: zoom-in;
        }
      `}</style>

      <div
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer.types).includes('Files')) {
            e.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDragging(false);
        }}
        onDrop={handleDrop}
        className={
          fullscreen
            ? 'fixed inset-4 z-[60] flex flex-col bg-white rounded-2xl border border-indigo-300 shadow-2xl overflow-hidden'
            : `flex flex-col bg-white rounded-xl border transition-colors overflow-hidden ${
                fillHeight ? 'flex-1 min-h-0' : ''
              } ${
                dragging
                  ? 'border-indigo-500 ring-2 ring-indigo-200'
                  : 'border-slate-200 focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-100'
              }`
        }
      >
        {/* 工具栏 */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 bg-slate-50/90 border-b border-slate-200">
          <div className="flex flex-wrap items-center gap-0.5">
            <button type="button" title="二级标题" onClick={() => execToolbar('h2')} className={toolBtnClass}>
              <span className="font-bold">H2</span>
            </button>
            <button type="button" title="三级标题" onClick={() => execToolbar('h3')} className={toolBtnClass}>
              <span className="font-semibold">H3</span>
            </button>

            <span className="w-px h-4 bg-slate-200 mx-1" />

            <button type="button" title="加粗 (⌘/Ctrl+B)" onClick={() => execToolbar('bold')} className={toolBtnClass}>
              <span className="font-bold">B</span>
            </button>
            <button type="button" title="斜体 (⌘/Ctrl+I)" onClick={() => execToolbar('italic')} className={toolBtnClass}>
              <span className="italic font-serif px-0.5">I</span>
            </button>
            <button type="button" title="删除线" onClick={() => execToolbar('strike')} className={toolBtnClass}>
              <span className="line-through">S</span>
            </button>

            <span className="w-px h-4 bg-slate-200 mx-1" />

            <button type="button" title="无序列表" onClick={() => execToolbar('ul')} className={toolBtnClass}>
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
              </svg>
            </button>
            <button type="button" title="有序列表" onClick={() => execToolbar('ol')} className={toolBtnClass}>
              <span className="font-mono text-[11px]">1.</span>
            </button>
            <button type="button" title="任务清单" onClick={() => execToolbar('task')} className={toolBtnClass}>
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m5 2a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </button>
            <button type="button" title="引用" onClick={() => execToolbar('quote')} className={toolBtnClass}>
              <span className="font-serif font-bold text-sm leading-none">“</span>
            </button>

            <span className="w-px h-4 bg-slate-200 mx-1" />

            <button type="button" title="行内代码" onClick={() => execToolbar('inlineCode')} className={toolBtnClass}>
              <span className="font-mono text-[11px]">&lt;/&gt;</span>
            </button>
            <button type="button" title="代码块（日志 / 报错栈）" onClick={() => execToolbar('codeBlock')} className={toolBtnClass}>
              <span className="font-mono text-[11px]">代码块</span>
            </button>
            <button type="button" title="插入表格" onClick={() => execToolbar('table')} className={toolBtnClass}>
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="1.9" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 5h18v14H3V5zm0 5h18M9 5v14m6-14v14" />
              </svg>
            </button>
            <button type="button" title="插入链接 (⌘/Ctrl+K)" onClick={() => execToolbar('link')} className={toolBtnClass}>
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1"
                />
              </svg>
            </button>
            <button
              type="button"
              title="上传图片并直接展示在正文"
              disabled={uploading}
              onClick={() => {
                if (mode === 'preview') setMode('visual');
                fileInputRef.current?.click();
              }}
              className={`${toolBtnClass} disabled:opacity-50`}
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
                />
              </svg>
              <span className="hidden sm:inline">{uploading ? '上传中...' : '插图'}</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                const files = Array.from(e.target.files || []);
                e.target.value = '';
                if (files.length) void uploadAndInsertImages(files);
              }}
            />
          </div>

          {/* 右侧：一键模板 + 视图模式 + 全屏 */}
          <div className="flex items-center gap-1.5 ml-auto">
            {onInsertTemplate && (
              <button
                type="button"
                onClick={() => {
                  lastEmittedMdRef.current = null;
                  if (mode === 'preview') setMode('visual');
                  onInsertTemplate();
                }}
                title="按当前工单类型一键填入专业结构化模板"
                className="text-xs font-medium text-indigo-600 hover:text-indigo-800 hover:bg-indigo-50 px-2 py-1 rounded-md transition-colors whitespace-nowrap"
              >
                {templateLabel}
              </button>
            )}

            <div className="inline-flex items-center bg-slate-200/70 p-0.5 rounded-lg text-[11px] font-medium">
              {([
                { id: 'visual', label: '富文本' },
                { id: 'markdown', label: '源码' },
                { id: 'preview', label: '预览' },
              ] as const).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    if (tab.id === 'visual') lastEmittedMdRef.current = null;
                    setMode(tab.id);
                  }}
                  className={`px-2 py-0.5 rounded-md transition-all ${
                    mode === tab.id ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              title={fullscreen ? '退出全屏 (Esc)' : '全屏编辑'}
              onClick={() => setFullscreen((v) => !v)}
              className={toolBtnClass}
            >
              {fullscreen ? (
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 9L4 4m0 0v4m0-4h4m7 5l5-5m0 0v4m0-4h-4M9 15l-5 5m0 0v-4m0 4h4m7-5l5 5m0 0v-4m0 4h-4" />
                </svg>
              ) : (
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4 8V4h4M20 8V4h-4M4 16v4h4M20 16v4h-4" />
                </svg>
              )}
            </button>
          </div>
        </div>

        {/* 编辑 / 预览区 */}
        <div
          className={fullscreen || fillHeight ? 'relative flex-1 min-h-0 flex flex-col overflow-hidden' : 'relative flex-1'}
          style={{ minHeight: fullscreen || fillHeight ? undefined : minHeight }}
        >
          {dragging && (
            <div className="absolute inset-0 z-10 bg-indigo-50/85 backdrop-blur-[1px] flex items-center justify-center pointer-events-none">
              <div className="px-4 py-2 rounded-xl bg-white border border-indigo-300 shadow-sm text-xs font-medium text-indigo-700">
                松开即可上传图片并直接展示在正文
              </div>
            </div>
          )}

          {mode === 'visual' && (
            <div
              ref={visualRef}
              contentEditable
              suppressContentEditableWarning
              data-placeholder={placeholder}
              onInput={syncVisualToMarkdown}
              onPaste={handleVisualPaste}
              onKeyDown={handleVisualKeyDown}
              onClick={(e) => {
                const target = e.target as HTMLElement;
                if (target.tagName === 'IMG') {
                  const src = (target as HTMLImageElement).src;
                  if (src) setLightboxSrc(src);
                } else if (target.tagName === 'INPUT' && (target as HTMLInputElement).type === 'checkbox') {
                  requestAnimationFrame(syncVisualToMarkdown);
                }
              }}
              className={`md-visual-surface w-full px-3.5 py-2.5 text-sm leading-relaxed text-slate-800 bg-slate-50/40 focus:bg-white focus:outline-none overflow-y-auto break-words ${
                fullscreen || fillHeight ? 'flex-1 min-h-0' : 'h-full'
              }`}
              style={
                fullscreen || fillHeight
                  ? undefined
                  : {
                      minHeight,
                      maxHeight: '54vh',
                    }
              }
            />
          )}

          {mode === 'markdown' && (
            <textarea
              ref={textareaRef}
              value={value}
              onChange={(e) => {
                lastEmittedMdRef.current = null;
                onChange(e.target.value);
              }}
              onKeyDown={handleTextareaKeyDown}
              onPaste={handleTextareaPaste}
              placeholder={placeholder}
              className={`w-full px-3.5 py-2.5 text-sm leading-relaxed text-slate-800 bg-slate-50/40 focus:bg-white focus:outline-none font-mono overflow-y-auto ${
                fullscreen || fillHeight ? 'flex-1 min-h-0 resize-none' : 'h-full resize-y'
              }`}
              style={fullscreen || fillHeight ? undefined : { minHeight }}
            />
          )}

          {mode === 'preview' && (
            <div
              className={`w-full px-4 py-3 text-sm leading-relaxed text-slate-800 bg-white overflow-y-auto ${
                fullscreen || fillHeight ? 'flex-1 min-h-0' : 'h-full'
              }`}
              style={
                fullscreen || fillHeight
                  ? undefined
                  : {
                      minHeight,
                      maxHeight: '54vh',
                    }
              }
            >
              {value.trim() ? (
                <MarkdownPreview content={value} />
              ) : (
                <div className="h-full flex items-center justify-center text-xs text-slate-400">
                  暂无描述内容，切换到「富文本」开始输入
                </div>
              )}
            </div>
          )}
        </div>

        {/* 底部状态栏 */}
        <div className="shrink-0 flex items-center justify-between px-3 py-1 bg-slate-50/80 border-t border-slate-100 text-[11px] text-slate-400">
          <span className="truncate">
            {uploading
              ? '正在上传图片至火山云 TOS...'
              : '所见即所得 · 粘贴 (⌘V / Ctrl+V) 或拖拽截图直接显示图片，点击图片可放大'}
          </span>
          <span className="font-mono shrink-0 ml-2">{value.length} 字</span>
        </div>
      </div>

      {/* 点击正文图片放大灯箱 */}
      {lightboxSrc && (
        <div
          onClick={() => setLightboxSrc(null)}
          className="fixed inset-0 z-[80] bg-black/80 backdrop-blur-xs flex items-center justify-center p-6 cursor-zoom-out"
        >
          <img
            src={lightboxSrc}
            alt="预览原图"
            onClick={(e) => e.stopPropagation()}
            className="max-w-[92vw] max-h-[88vh] rounded-xl shadow-2xl object-contain bg-white"
          />
          <button
            type="button"
            onClick={() => setLightboxSrc(null)}
            className="fixed top-5 right-5 w-9 h-9 rounded-full bg-white/15 hover:bg-white/25 text-white text-lg flex items-center justify-center"
          >
            ✕
          </button>
        </div>
      )}
    </>
  );
}
