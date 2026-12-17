import React, {useEffect, useRef, useState} from 'react';
import {api, ApiError, getAuthToken, getOperatorId} from '../api/client';
import {FrostCornerOverlay, SnowfallInputOverlay} from '../components/SnowfallInputOverlay';
import {formatLocalDateTime} from '../utils/constants';

// 轻量零依赖 Markdown 渲染器（支持代码块一键复制、链接、引用块、标题、列表、表格、粗体与行内代码）
function renderInline(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let key = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith('`')) {
      parts.push(
        <code key={key++} className="px-1.5 py-0.5 rounded bg-slate-200/70 text-indigo-700 font-mono text-[12px]">
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (tok.startsWith('**')) {
      parts.push(
        <strong key={key++} className="font-semibold text-slate-900">
          {tok.slice(2, -2)}
        </strong>,
      );
    } else if (tok.startsWith('[')) {
      const linkMatch = tok.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
      if (linkMatch) {
        parts.push(
          <a
            key={key++}
            href={linkMatch[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="text-indigo-600 hover:text-indigo-800 underline underline-offset-2"
          >
            {linkMatch[1]}
          </a>,
        );
      } else {
        parts.push(tok);
      }
    }
    last = m.index + tok.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

const CodeBlock: React.FC<{ lang: string; code: string }> = ({ lang, code }) => {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    void navigator.clipboard?.writeText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };
  return (
    <div className="rounded-xl overflow-hidden border border-slate-800 bg-slate-900 my-1.5">
      <div className="px-3 py-1.5 bg-slate-800/90 flex items-center justify-between text-[11px] text-slate-300">
        <span className="font-mono">{lang || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="px-2 py-0.5 rounded bg-slate-700 hover:bg-slate-600 text-slate-100 text-[10px] font-medium transition-colors"
        >
          {copied ? '已复制 ✓' : '复制代码'}
        </button>
      </div>
      <pre className="p-3 text-xs font-mono text-slate-100 overflow-x-auto leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
};

const SimpleMarkdown: React.FC<{ content: string }> = ({ content }) => {
  const segments = content.split(/(```[\s\S]*?```)/g);
  return (
    <div className="space-y-2 text-sm leading-relaxed break-words">
      {segments.map((seg, sIdx) => {
        if (seg.startsWith('```') && seg.endsWith('```')) {
          const body = seg.slice(3, -3);
          const firstNl = body.indexOf('\n');
          const lang = firstNl !== -1 ? body.slice(0, firstNl).trim() : '';
          const inner = firstNl !== -1 ? body.slice(firstNl + 1) : body;
          return <CodeBlock key={sIdx} lang={lang} code={inner} />;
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
          // 表格块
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
              <div key={`tbl-${sIdx}-${i}`} className="overflow-x-auto my-1.5">
                <table className="w-full text-xs border-collapse border border-slate-200 rounded-lg overflow-hidden">
                  <thead>
                    <tr className="bg-slate-100/90">
                      {headers.map((h, hi) => (
                        <th key={hi} className="border border-slate-200 px-2.5 py-1.5 text-left font-semibold text-slate-700">
                          {renderInline(h)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {bodyRows.map((row, ri) => (
                      <tr key={ri} className="bg-white">
                        {row.map((cell, ci) => (
                          <td key={ci} className="border border-slate-200 px-2.5 py-1.5 text-slate-700">
                            {renderInline(cell)}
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
          // 标题
          const hMatch = line.match(/^(#{1,3})\s+(.+)$/);
          if (hMatch) {
            const level = hMatch[1].length;
            const cls = level === 1 ? 'text-base font-bold text-slate-900 mt-2' : level === 2 ? 'text-sm font-bold text-slate-900 mt-1.5' : 'text-xs font-bold text-slate-800 mt-1';
            nodes.push(
              <div key={`h-${sIdx}-${i}`} className={cls}>
                {renderInline(hMatch[2])}
              </div>,
            );
            i++;
            continue;
          }
          // 引用块
          if (line.trim().startsWith('> ')) {
            nodes.push(
              <div key={`bq-${sIdx}-${i}`} className="pl-3 border-l-2 border-indigo-300 text-slate-600 text-xs italic">
                {renderInline(line.trim().slice(2))}
              </div>,
            );
            i++;
            continue;
          }
          // 列表项
          const liMatch = line.match(/^\s*([-*]|\d+\.)\s+(.+)$/);
          if (liMatch) {
            nodes.push(
              <div key={`li-${sIdx}-${i}`} className="flex items-start gap-1.5 pl-1">
                <span className="text-indigo-500 font-semibold shrink-0">{liMatch[1] === '-' || liMatch[1] === '*' ? '•' : liMatch[1]}</span>
                <span className="flex-1">{renderInline(liMatch[2])}</span>
              </div>,
            );
            i++;
            continue;
          }
          nodes.push(
            <p key={`p-${sIdx}-${i}`} className="whitespace-pre-wrap">
              {renderInline(line)}
            </p>,
          );
          i++;
        }
        return <React.Fragment key={sIdx}>{nodes}</React.Fragment>;
      })}
    </div>
  );
};

interface Props {
  isSuperAdmin?: boolean;
  projectId?: string;
  statusRefreshKey?: number;
  onGoSettings?: () => void;
  onToast?: (msg: string) => void;
}

interface AiStatus {
  enabled: boolean;
  provider?: string;
  model?: string;
  capability: string;
  tokensUsedToday: number;
  tokensBudgetToday: number;
  activeProfileId?: string;
  profiles?: { id: string; name: string; model: string; provider: string }[];
}

interface SourceCitation {
  type: 'web' | 'knowledge' | 'issue';
  title: string;
  url?: string;
  ref?: string;
}

interface UploadedAttachment {
  filename: string;
  size: number;
  charCount: number;
  truncated?: boolean;
  content: string;
}

interface SlashCommand {
  cmd: string;
  label: string;
  desc: string;
  template: string;
  enableWebSearch?: boolean;
}

const SLASH_COMMANDS: SlashCommand[] = [
  { cmd: '/待办', label: '待办工单汇总', desc: '查询并按优先级整理我名下未闭环工单', template: '帮我查询我名下所有未关闭的待办工单，按优先级和截止日期用表格汇总。' },
  { cmd: '/排期', label: '延期风险分析', desc: '排查当前项目即将逾期与高优阻塞项', template: '分析当前项目的未关闭工单，列出已逾期或3天内到期的任务，并给出排期建议。' },
  { cmd: '/拆解', label: '需求拆解子单', desc: '把复杂需求拆分为可执行的原子子工单', template: '请帮我把以下需求拆解为清晰的原子子工单（含标题、验收标准和建议优先级）：\n' },
  { cmd: '/日报', label: '生成工作日报', desc: '结合工单进展输出今日总结与明日计划', template: '请查询我近期的工单处理情况，帮我整理一份简洁的工作日报（今日完成、进行中、风险与明日计划）。' },
  { cmd: '/联网', label: '联网检索问答', desc: '开启联网搜索获取最新资料并附来源链接', template: '请联网搜索以下问题并附带参考来源链接：\n', enableWebSearch: true },
  { cmd: '/代码审查', label: '代码评审建议', desc: '排查潜在 Bug、性能与安全隐患', template: '请对以下代码进行 Review，重点指出潜在 Bug、边界条件和可优化点：\n```\n\n```' },
  { cmd: '/总结', label: '提炼核心结论', desc: '将长文本或附件提炼为要点与行动项', template: '请总结以下内容的核心结论、关键风险以及待跟进的行动项（Action Items）：\n' },
  { cmd: '/翻译', label: '技术文档互译', desc: '专业中英文技术文档准确翻译', template: '请将以下技术内容翻译为流畅专业的中文（若为中文则译为英文）：\n' },
];

interface ConversationItem {
  id: string;
  title: string;
  status: string;
  pinned: boolean;
  messageCount: number;
  lastMessageAt: string | null;
}

interface ToolCallItem {
  id: string;
  name: string;
  args?: Record<string, unknown>;
  status: 'running' | 'done' | 'error' | 'confirm';
  summary?: string;
  ok?: boolean;
}

interface ChatMessageItem {
  id: string;
  serverId?: string;
  role: 'user' | 'assistant' | 'tool';
  content: string;
  createdAt?: string | null;
  toolCalls?: ToolCallItem[];
  sources?: SourceCitation[];
  feedback?: 'up' | 'down' | null;
  pendingConfirm?: {
    toolCallId: string;
    name: string;
    args: Record<string, unknown>;
    handled?: 'approved' | 'rejected';
  } | null;
  error?: string;
}

const TOOL_LABELS: Record<string, string> = {
  list_issues: '查询工单列表',
  get_issue_context: '读取工单详情上下文',
  get_system_meta: '读取系统状态与项目配置',
  claim_issue: '认领工单',
  start_issue: '开始处理工单',
  add_issue_comment: '添加工单评论',
  resolve_issue: '解决工单',
  create_subticket: '创建原子子工单',
  search_knowledge: '检索系统知识库',
  web_search: '联网搜索',
  save_user_memory: '保存长期记忆',
};

const QUICK_PROMPTS = [
  {
    title: '查看我的待办工单',
    desc: '调用工单查询工具汇总名下未闭环任务',
    prompt: '请帮我查询我名下所有未关闭的工单，按优先级整理成一个简洁清单。',
  },
  {
    title: '系统状态与项目概览',
    desc: '读取当前项目的状态枚举与配置信息',
    prompt: '请帮我查看当前系统有哪些项目以及工单状态枚举配置。',
  },
  {
    title: '使用指南知识检索',
    desc: '从系统文档检索准确操作步骤',
    prompt: '怎么在系统里拆解原子子工单并指派处理人？请给出操作步骤。',
  },
  {
    title: '写操作二次确认演示',
    desc: '体验受控写操作（需人工确认才执行）',
    prompt: '帮我查一下最近的一条未关闭工单，并给它添加一条评论：「AI 助手演示测试进展正常」。',
  },
];

async function streamSse(
  url: string,
  body: Record<string, unknown>,
  onEvent: (event: string, data: Record<string, unknown>) => void,
  signal?: AbortSignal,
): Promise<void> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Operator-Id': getOperatorId(),
  };
  const token = getAuthToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    const msg = errJson?.error?.message || errJson?.detail || `请求失败 (HTTP ${res.status})`;
    throw new Error(msg);
  }
  if (!res.body) throw new Error('浏览器不支持流式响应');

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const dispatchBlock = (block: string) => {
    const lines = block.split(/\r?\n/);
    let evName = 'message';
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith('event:')) {
        evName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (!dataLines.length) return;
    const raw = dataLines.join('\n');
    try {
      const parsed = JSON.parse(raw);
      onEvent(evName, parsed && typeof parsed === 'object' ? parsed : { value: parsed });
    } catch {
      onEvent(evName, { text: raw });
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    // 统一将 sse-starlette 的 CRLF (\r\n) 规范化为 \n，保证每个 SSE 事件块实时逐字渲染
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    let idx = buffer.indexOf('\n\n');
    while (idx !== -1) {
      const block = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 2);
      if (block) dispatchBlock(block);
      idx = buffer.indexOf('\n\n');
    }
  }
  const tail = buffer.replace(/\r\n/g, '\n').trim();
  if (tail) {
    for (const part of tail.split(/\n\n+/)) {
      if (part.trim()) dispatchBlock(part.trim());
    }
  }
}

function formatAiError(rawMsg?: string | null, code?: string | null): string | undefined {
  const msg = (rawMsg || '').trim();
  const c = (code || '').trim();
  if (!msg && !c) return undefined;
  if (msg) {
    const jsonStart = msg.indexOf('{');
    if (jsonStart !== -1) {
      try {
        const parsed = JSON.parse(msg.slice(jsonStart));
        const inner = parsed?.error?.message || parsed?.message;
        if (typeof inner === 'string' && inner.trim()) {
          return c ? `${inner.trim()}（${c}）` : inner.trim();
        }
      } catch {
        // 保留原始文本
      }
    }
    return c && !msg.includes(c) ? `${msg}（${c}）` : msg;
  }
  return `错误码：${c}`;
}

function parseAiErrorMeta(errorText: string): { title: string; code: string; detail: string } {
  const codeMatch = errorText.match(/[（(]([A-Z0-9_]{3,})[）)]\s*$/) || errorText.match(/^错误码：([A-Z0-9_]+)$/);
  const code = codeMatch?.[1] || '';
  const detail = codeMatch ? errorText.replace(/[（(][A-Z0-9_]{3,}[）)]\s*$/, '').replace(/^错误码：[A-Z0-9_]+$/, '').trim() : errorText;
  const titleMap: Record<string, string> = {
    AI_RATE_LIMITED: '模型触发限流 / 配额已达上限',
    AI_AUTH_FAILED: '模型 API Key 鉴权失败',
    AI_TIMEOUT: '模型服务响应超时',
    AI_NOT_ENABLED: '尚未配置可用模型',
    AI_PROVIDER_ERROR: '上游模型服务异常',
  };
  return {
    title: titleMap[code] || 'AI 请求未完成',
    code,
    detail: detail || (code ? `服务返回错误码 ${code}，请稍后重试或切换其他模型。` : errorText),
  };
}

export const AiAssistantPage: React.FC<Props> = ({ isSuperAdmin = false, projectId = 'ALL', statusRefreshKey = 0, onGoSettings, onToast }) => {
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [convSearch, setConvSearch] = useState('');
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [pageError, setPageError] = useState('');
  const [editingTitleId, setEditingTitleId] = useState<string | null>(null);
  const [editingTitleVal, setEditingTitleVal] = useState('');
  const [selectedProfileId, setSelectedProfileId] = useState<string>('');
  const [webSearchEnabled, setWebSearchEnabled] = useState(false);
  const [attachments, setAttachments] = useState<UploadedAttachment[]>([]);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [slashOpen, setSlashOpen] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const [recording, setRecording] = useState(false);
  const [snowEnabled, setSnowEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem('tp_ai_snow_enabled') !== '0';
    } catch {
      return true;
    }
  });
  const toggleSnow = (next: boolean) => {
    setSnowEnabled(next);
    try {
      localStorage.setItem('tp_ai_snow_enabled', next ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  };

  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);

  const filteredSlashCommands = slashOpen
    ? SLASH_COMMANDS.filter((c) => {
        const q = input.trim().toLowerCase();
        if (!q.startsWith('/')) return true;
        return c.cmd.toLowerCase().includes(q) || c.label.toLowerCase().includes(q) || c.desc.toLowerCase().includes(q);
      })
    : [];

  const applySlashCommand = (cmd: SlashCommand) => {
    setInput(cmd.template);
    setSlashOpen(false);
    setSlashIndex(0);
    if (cmd.enableWebSearch) setWebSearchEnabled(true);
    textareaRef.current?.focus();
  };

  const handleSwitchModel = async (profileId: string) => {
    if (profileId === '__manage__') {
      onGoSettings?.();
      return;
    }
    setSelectedProfileId(profileId);
    try {
      await api.put('/api/ai/user-models/active', { profileId });
      await loadStatusAndConvs(convSearch);
      onToast?.('已切换模型');
    } catch (err) {
      onToast?.(err instanceof ApiError ? err.message : '切换模型失败');
    }
  };

  const handleFileUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploadingFile(true);
    setPageError('');
    try {
      for (const file of Array.from(files).slice(0, 5)) {
        const fd = new FormData();
        fd.append('file', file);
        const headers: Record<string, string> = { 'X-Operator-Id': getOperatorId() };
        const token = getAuthToken();
        if (token) headers['Authorization'] = `Bearer ${token}`;
        const res = await fetch('/api/ai/upload', { method: 'POST', headers, body: fd });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(json?.error?.message || `上传 ${file.name} 失败`);
        }
        setAttachments((prev) => [...prev.slice(0, 4), json as UploadedAttachment]);
        onToast?.(`已附加 ${json.filename}（${json.charCount} 字）`);
      }
    } catch (err) {
      setPageError(err instanceof Error ? err.message : '文件上传失败');
    } finally {
      setUploadingFile(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleToggleVoice = () => {
    if (recording) {
      recognitionRef.current?.stop();
      recognitionRef.current = null;
      setRecording(false);
      return;
    }
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;
    if (!SpeechRec) {
      onToast?.('当前浏览器不支持原生语音识别，请使用 Chrome / Edge');
      return;
    }
    const rec = new SpeechRec() as {
      lang: string;
      interimResults: boolean;
      continuous: boolean;
      onresult: (ev: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void;
      onerror: () => void;
      onend: () => void;
      start: () => void;
      stop: () => void;
    };
    rec.lang = 'zh-CN';
    rec.interimResults = false;
    rec.continuous = false;
    rec.onresult = (ev) => {
      let text = '';
      for (let i = 0; i < ev.results.length; i++) {
        text += ev.results[i][0]?.transcript || '';
      }
      if (text.trim()) {
        setInput((prev) => (prev ? `${prev} ${text.trim()}` : text.trim()));
      }
    };
    rec.onerror = () => {
      setRecording(false);
      onToast?.('语音识别已中断，请检查麦克风权限');
    };
    rec.onend = () => {
      setRecording(false);
      recognitionRef.current = null;
    };
    recognitionRef.current = rec;
    setRecording(true);
    rec.start();
  };

  const handleFeedback = async (msgId: string, serverId: string | undefined, rating: 'up' | 'down') => {
    const targetId = serverId || msgId;
    const current = messages.find((m) => m.id === msgId)?.feedback;
    const nextRating = current === rating ? null : rating;
    setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, feedback: nextRating } : m)));
    try {
      await api.post(`/api/ai/messages/${encodeURIComponent(targetId)}/feedback`, { rating: nextRating });
      if (nextRating === 'up') onToast?.('感谢你的点赞反馈');
      else if (nextRating === 'down') onToast?.('已记录你的反馈，我们会持续优化');
    } catch {
      onToast?.('反馈保存失败');
    }
  };

  const loadStatusAndConvs = async (kw = convSearch) => {
    try {
      const [st, convRes] = await Promise.all([
        api.get<AiStatus>('/api/ai/status', { fresh: true }),
        api.get<{ items: ConversationItem[]; total: number }>(
          `/api/ai/conversations?keyword=${encodeURIComponent(kw)}&page=1&size=50`,
          { fresh: true },
        ),
      ]);
      setStatus(st);
      if (st.activeProfileId) setSelectedProfileId(st.activeProfileId);
      setConversations(convRes.items || []);
    } catch (err) {
      setPageError(err instanceof ApiError ? err.message : '加载 AI 助手状态失败');
    }
  };

  useEffect(() => {
    void loadStatusAndConvs(convSearch);
  }, [statusRefreshKey]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadStatusAndConvs(convSearch);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [convSearch]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      bottomRef.current?.scrollIntoView({ behavior: streaming ? 'auto' : 'smooth', block: 'end' });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [messages, streaming]);

  const openConversation = async (convId: string) => {
    if (streaming) return;
    setActiveConvId(convId);
    setLoadingMessages(true);
    setPageError('');
    try {
      const res = await api.get<{
        items: {
          id: string;
          role: string;
          status?: string;
          runId?: string | null;
          content: string;
          createdAt?: string | null;
          toolCallId?: string | null;
          toolCalls?: { id: string; name: string; arguments: Record<string, unknown> }[];
          errorCode?: string | null;
          errorMessage?: string | null;
          feedback?: 'up' | 'down' | null;
        }[];
      }>(`/api/ai/conversations/${encodeURIComponent(convId)}/messages?limit=100`, { fresh: true });
      const rawItems = res.items || [];

      // 1. 提取历史 TOOL 消息摘要与引用溯源，关联回对应的工具调用卡片
      const toolResultMap = new Map<string, { summary: string; ok: boolean; sources: SourceCitation[] }>();
      for (const m of rawItems) {
        if (String(m.role || '').toLowerCase() !== 'tool' || !m.toolCallId) continue;
        const rawText = (m.content || '').trim();
        const firstLine = rawText.split(/\r?\n/)[0] || '';
        let ok = true;
        let summary = firstLine;
        const sources: SourceCitation[] = [];
        try {
          const parsed = JSON.parse(rawText);
          if (parsed && typeof parsed === 'object' && ('error' in parsed || 'code' in parsed)) {
            ok = false;
            summary = parsed.error?.message || parsed.message || rawText.slice(0, 120);
          } else if (parsed && typeof parsed === 'object') {
            if (Array.isArray(parsed.results)) {
              for (const r of parsed.results.slice(0, 6)) {
                if (r?.url) sources.push({ type: 'web', title: String(r.title || r.url).slice(0, 100), url: String(r.url) });
                else if (r?.source) sources.push({ type: 'knowledge', title: String(r.heading || r.source).slice(0, 80), ref: String(r.source) });
              }
            } else if (Array.isArray(parsed.items)) {
              for (const it of parsed.items.slice(0, 6)) {
                if (it?.key) sources.push({ type: 'issue', title: `${it.key} ${String(it.title || '').slice(0, 40)}`.trim(), ref: String(it.key) });
              }
            } else if (parsed.key) {
              sources.push({ type: 'issue', title: `${parsed.key} ${String(parsed.title || '').slice(0, 40)}`.trim(), ref: String(parsed.key) });
            }
          }
        } catch {
          if (firstLine.startsWith('{"code":') || firstLine.includes('"error"')) {
            ok = false;
          }
        }
        toolResultMap.set(m.toolCallId, {
          summary: summary.slice(0, 160) || (ok ? '已完成' : '执行失败'),
          ok,
          sources,
        });
      }

      // 2. 兼容后端大写 role（USER / ASSISTANT），并按 runId 合并同一轮多步工具调用的助手消息
      const mapped: (ChatMessageItem & { _runId?: string })[] = [];
      for (const m of rawItems) {
        const role = String(m.role || '').toLowerCase();
        if (role !== 'user' && role !== 'assistant') continue;

        const rawCalls = m.toolCalls || [];
        let text = m.content || '';
        if (!text) {
          const doneCall = rawCalls.find((tc) => tc.name === 'done' || tc.name === 'ask_user');
          if (doneCall?.arguments) {
            text = String(doneCall.arguments.text || doneCall.arguments.question || '');
          }
        }
        const visibleCalls: ToolCallItem[] = rawCalls
          .filter((tc) => tc.name !== 'done' && tc.name !== 'ask_user')
          .map((tc) => {
            const tr = toolResultMap.get(tc.id);
            const ok = tr ? tr.ok : true;
            return {
              id: tc.id,
              name: tc.name,
              args: tc.arguments,
              status: (ok ? 'done' : 'error') as 'done' | 'error',
              ok,
              summary: tr?.summary,
            };
          });
        const errText = formatAiError(m.errorMessage, m.errorCode);

        if (role === 'assistant' && !text.trim() && visibleCalls.length === 0 && !errText) {
          continue;
        }

        const msgSources: SourceCitation[] = [];
        for (const tc of rawCalls) {
          const tr = toolResultMap.get(tc.id);
          if (tr?.sources?.length) msgSources.push(...tr.sources);
        }

        const runId = m.runId || '';
        const prev = mapped[mapped.length - 1];
        if (role === 'assistant' && prev && prev.role === 'assistant' && runId && prev._runId === runId) {
          if (visibleCalls.length > 0) {
            prev.toolCalls = [...(prev.toolCalls || []), ...visibleCalls];
          }
          if (msgSources.length > 0) {
            prev.sources = [...(prev.sources || []), ...msgSources];
          }
          if (text.trim()) {
            prev.content = prev.content ? `${prev.content}\n\n${text}` : text;
          }
          if (m.feedback) {
            prev.feedback = m.feedback;
          }
          if (errText) {
            prev.error = prev.error ? `${prev.error}\n${errText}` : errText;
          }
          prev.serverId = m.id;
          continue;
        }

        mapped.push({
          id: m.id,
          serverId: m.id,
          role: role as 'user' | 'assistant',
          content: text,
          createdAt: m.createdAt,
          toolCalls: visibleCalls,
          sources: msgSources,
          feedback: m.feedback ?? null,
          error: errText,
          _runId: runId,
        });
      }

      setMessages(mapped);
    } catch (err) {
      setPageError(err instanceof ApiError ? err.message : '加载会话历史失败');
    } finally {
      setLoadingMessages(false);
    }
  };

  const startNewChat = () => {
    if (streaming) {
      abortRef.current?.abort();
      setStreaming(false);
    }
    setActiveConvId(null);
    setMessages([]);
    setPageError('');
  };

  const handleTogglePin = async (conv: ConversationItem, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await api.patch(`/api/ai/conversations/${encodeURIComponent(conv.id)}`, { pinned: !conv.pinned });
      await loadStatusAndConvs();
    } catch (err) {
      onToast?.(err instanceof ApiError ? err.message : '操作失败');
    }
  };

  const handleRenameSubmit = async (convId: string) => {
    const next = editingTitleVal.trim();
    setEditingTitleId(null);
    if (!next) return;
    try {
      await api.patch(`/api/ai/conversations/${encodeURIComponent(convId)}`, { title: next });
      await loadStatusAndConvs();
    } catch (err) {
      onToast?.(err instanceof ApiError ? err.message : '重命名失败');
    }
  };

  const handleDeleteConv = async (convId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await api.del(`/api/ai/conversations/${encodeURIComponent(convId)}`);
      if (activeConvId === convId) startNewChat();
      await loadStatusAndConvs();
      onToast?.('已删除对话');
    } catch (err) {
      onToast?.(err instanceof ApiError ? err.message : '删除失败');
    }
  };

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || streaming) return;
    if (status && !status.enabled) {
      setPageError('当前尚未配置可用模型，请点击右上角「AI 配置」添加个人 API Key。');
      return;
    }

    const pendingAttachments = [...attachments];
    setPageError('');
    setSlashOpen(false);
    if (!overrideText) setInput('');
    setAttachments([]);

    const displayUserContent =
      pendingAttachments.length > 0
        ? `${text}\n\n${pendingAttachments.map((a) => `📎 ${a.filename}（${a.charCount} 字）`).join('  ')}`
        : text;

    const userMsgId = `u_${Date.now()}`;
    const aiMsgId = `a_${Date.now() + 1}`;
    setMessages((prev) => [
      ...prev,
      { id: userMsgId, role: 'user', content: displayUserContent, createdAt: new Date().toISOString() },
      { id: aiMsgId, role: 'assistant', content: '', toolCalls: [], sources: [], pendingConfirm: null },
    ]);

    setStreaming(true);
    const controller = new AbortController();
    abortRef.current = controller;
    let resolvedConvId = activeConvId;

    try {
      await streamSse(
        '/api/ai/chat',
        {
          conversationId: activeConvId,
          content: text,
          modelProfileId: selectedProfileId || undefined,
          webSearch: webSearchEnabled,
          attachments: pendingAttachments.map((a) => ({ filename: a.filename, content: a.content })),
          context: {
            view: 'ai',
            projectId: projectId !== 'ALL' ? projectId : undefined,
          },
        },
        (evName, data) => {
          if (evName === 'message.start') {
            if (typeof data.conversationId === 'string') {
              resolvedConvId = data.conversationId;
              setActiveConvId(data.conversationId);
            }
            if (typeof data.messageId === 'string') {
              const sid = data.messageId;
              setMessages((prev) => prev.map((m) => (m.id === aiMsgId ? { ...m, serverId: sid } : m)));
            }
          } else if (evName === 'content.delta' && typeof data.text === 'string') {
            setMessages((prev) =>
              prev.map((m) => (m.id === aiMsgId ? { ...m, content: m.content + String(data.text) } : m)),
            );
          } else if (evName === 'tool.call') {
            const tcId = String(data.toolCallId || `tc_${Date.now()}`);
            const tcName = String(data.name || 'tool');
            const tcArgs = (data.args as Record<string, unknown>) || {};
            // 内置 done / ask_user 工具直接提取最终文本渲染为正文，不显示内部工具卡片
            if (tcName === 'done' || tcName === 'ask_user') {
              const finalText = String(tcArgs.text || tcArgs.question || '');
              if (finalText) {
                setMessages((prev) =>
                  prev.map((m) => (m.id === aiMsgId && !m.content ? { ...m, content: finalText } : m)),
                );
              }
              return;
            }
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== aiMsgId) return m;
                const existing = m.toolCalls || [];
                if (existing.some((t) => t.id === tcId)) return m;
                return {
                  ...m,
                  toolCalls: [...existing, { id: tcId, name: tcName, args: tcArgs, status: 'running' }],
                };
              }),
            );
          } else if (evName === 'tool.result') {
            const tcId = String(data.toolCallId || '');
            const ok = Boolean(data.ok);
            const summary = String(data.summary || (ok ? '执行成功' : '执行失败'));
            const newSources = Array.isArray(data.sources) ? (data.sources as SourceCitation[]) : [];
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== aiMsgId) return m;
                const list = (m.toolCalls || []).map((t) =>
                  t.id === tcId ? { ...t, status: (ok ? 'done' : 'error') as 'done' | 'error', ok, summary } : t,
                );
                const mergedSources = newSources.length > 0 ? [...(m.sources || []), ...newSources] : m.sources;
                return { ...m, toolCalls: list, sources: mergedSources };
              }),
            );
          } else if (evName === 'confirm.required') {
            const tcId = String(data.toolCallId || '');
            const tcName = String(data.name || '');
            const tcArgs = (data.args as Record<string, unknown>) || {};
            setMessages((prev) =>
              prev.map((m) =>
                m.id === aiMsgId
                  ? {
                      ...m,
                      pendingConfirm: { toolCallId: tcId, name: tcName, args: tcArgs },
                    }
                  : m,
              ),
            );
          } else if (evName === 'error') {
            const msg = formatAiError(
              typeof data.message === 'string' ? data.message : 'AI 服务返回错误',
              typeof data.code === 'string' ? data.code : '',
            ) || 'AI 服务返回错误';
            setMessages((prev) =>
              prev.map((m) => (m.id === aiMsgId ? { ...m, error: msg } : m)),
            );
          }
        },
        controller.signal,
      );
      if (resolvedConvId) setActiveConvId(resolvedConvId);
      await loadStatusAndConvs();
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        const msg = err instanceof Error ? err.message : '发送失败，请重试';
        setMessages((prev) => prev.map((m) => (m.id === aiMsgId ? { ...m, error: msg } : m)));
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  };

  const handleConfirmTool = async (msgId: string, toolCallId: string, approve: boolean) => {
    if (!activeConvId || streaming) return;
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId && m.pendingConfirm
          ? { ...m, pendingConfirm: { ...m.pendingConfirm, handled: approve ? 'approved' : 'rejected' } }
          : m,
      ),
    );
    setStreaming(true);
    const followId = `a_cf_${Date.now()}`;
    setMessages((prev) => [...prev, { id: followId, role: 'assistant', content: '', toolCalls: [] }]);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await streamSse(
        `/api/ai/conversations/${encodeURIComponent(activeConvId)}/confirm`,
        { toolCallId, approve },
        (evName, data) => {
          if (evName === 'content.delta' && typeof data.text === 'string') {
            setMessages((prev) =>
              prev.map((m) => (m.id === followId ? { ...m, content: m.content + String(data.text) } : m)),
            );
          } else if (evName === 'tool.call') {
            const tcId = String(data.toolCallId || toolCallId);
            setMessages((prev) =>
              prev.map((m) =>
                m.id === followId
                  ? {
                      ...m,
                      toolCalls: [
                        ...(m.toolCalls || []),
                        { id: tcId, name: String(data.name || ''), args: (data.args as Record<string, unknown>) || {}, status: 'running' },
                      ],
                    }
                  : m,
              ),
            );
          } else if (evName === 'tool.result') {
            const tcId = String(data.toolCallId || toolCallId);
            const ok = Boolean(data.ok);
            const summary = String(data.summary || (ok ? '执行成功' : '已取消'));
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== followId) return m;
                const exists = (m.toolCalls || []).some((t) => t.id === tcId);
                const nextList = exists
                  ? (m.toolCalls || []).map((t) => (t.id === tcId ? { ...t, status: (ok ? 'done' : 'error') as 'done' | 'error', ok, summary } : t))
                  : [...(m.toolCalls || []), { id: tcId, name: '操作确认', status: (ok ? 'done' : 'error') as 'done' | 'error', ok, summary }];
                return { ...m, toolCalls: nextList };
              }),
            );
          } else if (evName === 'error') {
            setMessages((prev) =>
              prev.map((m) => (m.id === followId ? { ...m, error: String(data.message || '确认执行失败') } : m)),
            );
          }
        },
        controller.signal,
      );
      await loadStatusAndConvs();
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        const msg = err instanceof Error ? err.message : '确认操作失败';
        setMessages((prev) => prev.map((m) => (m.id === followId ? { ...m, error: msg } : m)));
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  };


  return (
    <div className="soft-card rounded-2xl overflow-hidden flex flex-col lg:flex-row" style={{ height: 'calc(100vh - 102px)' }}>
      {/* 左侧会话列表栏 */}
      <aside className="w-full lg:w-72 shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200/80 bg-slate-50/50 flex flex-col max-h-60 lg:max-h-none">
        <div className="p-3 border-b border-slate-200/70 space-y-2">
          <button
            type="button"
            onClick={startNewChat}
            className="w-full py-2 px-3 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-1.5 transition-all"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2.4" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
            </svg>
            新建对话
          </button>
          <input
            value={convSearch}
            onChange={(e) => setConvSearch(e.target.value)}
            placeholder="搜索历史会话..."
            className="w-full px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-indigo-400"
          />
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {conversations.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400">暂无历史对话</div>
          ) : (
            conversations.map((c) => {
              const active = c.id === activeConvId;
              return (
                <div
                  key={c.id}
                  onClick={() => void openConversation(c.id)}
                  className={`group px-2.5 py-2 rounded-xl cursor-pointer transition-all border ${
                    active
                      ? 'bg-indigo-50/90 border-indigo-200 text-indigo-900'
                      : 'bg-transparent border-transparent hover:bg-white hover:border-slate-200/70 text-slate-700'
                  }`}
                >
                  {editingTitleId === c.id ? (
                    <input
                      autoFocus
                      value={editingTitleVal}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setEditingTitleVal(e.target.value)}
                      onBlur={() => void handleRenameSubmit(c.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleRenameSubmit(c.id);
                        if (e.key === 'Escape') setEditingTitleId(null);
                      }}
                      className="w-full px-2 py-0.5 text-xs bg-white border border-indigo-400 rounded-md focus:outline-none"
                    />
                  ) : (
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-xs font-medium truncate flex items-center gap-1 min-w-0">
                        {c.pinned && <span title="已置顶" className="text-amber-500 text-[10px]">★</span>}
                        <span className="truncate">{c.title || '新对话'}</span>
                      </span>
                      <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          title={c.pinned ? '取消置顶' : '置顶'}
                          onClick={(e) => void handleTogglePin(c, e)}
                          className="p-1 rounded hover:bg-slate-200/70 text-slate-400 hover:text-amber-600 text-[10px]"
                        >
                          ★
                        </button>
                        <button
                          type="button"
                          title="重命名"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingTitleId(c.id);
                            setEditingTitleVal(c.title || '');
                          }}
                          className="p-1 rounded hover:bg-slate-200/70 text-slate-400 hover:text-indigo-600 text-[10px]"
                        >
                          ✎
                        </button>
                        <button
                          type="button"
                          title="删除"
                          onClick={(e) => void handleDeleteConv(c.id, e)}
                          className="p-1 rounded hover:bg-rose-100 text-slate-400 hover:text-rose-600 text-[10px]"
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  )}
                  {c.lastMessageAt && (
                    <div className="mt-0.5 text-[10px] text-slate-400 font-mono">
                      {formatLocalDateTime(c.lastMessageAt).slice(5)}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

      </aside>

      {/* 右侧对话工作区 */}
      <div className="flex-1 flex flex-col min-w-0 bg-white">
        {/* 未启用提示横幅（所有成员均可直接去配置个人 API Key） */}
        {status && !status.enabled && (
          <div className="px-4 py-2.5 bg-amber-50 border-b border-amber-200/80 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-800">
            <span>
              当前尚未配置可用模型，请点击右上角「AI 配置」添加个人 API Key（支持 DeepSeek / 通义千问 / 智谱 / OpenAI / Claude / Gemini 等）。
            </span>
            {onGoSettings && (
              <button
                type="button"
                onClick={onGoSettings}
                className="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold shrink-0"
              >
                去配置 AI
              </button>
            )}
          </div>
        )}

        {pageError && (
          <div className="mx-4 mt-3 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
            {pageError}
          </div>
        )}

        {/* 消息流区域 */}
        <div className="flex-1 overflow-y-auto px-4 lg:px-8 py-5 space-y-4">
          {loadingMessages ? (
            <div className="py-16 text-center text-xs text-slate-400">正在加载会话记录...</div>
          ) : messages.length === 0 ? (
            <div className="max-w-2xl mx-auto py-8 space-y-6">
              <div className="text-center space-y-2">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-indigo-500 via-violet-500 to-fuchsia-500 text-white flex items-center justify-center mx-auto shadow-md shadow-indigo-200">
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z" />
                  </svg>
                </div>
                <h2 className="text-lg font-bold text-slate-900">极简 AI 协同助手</h2>
                <p className="text-xs text-slate-500">
                  已直连工单系统 MCP 工具与知识库，支持自然语言查单、排查进展、拆解子单与规范问答（写操作自动二次确认）。
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {QUICK_PROMPTS.map((q) => (
                  <button
                    key={q.title}
                    type="button"
                    onClick={() => void handleSend(q.prompt)}
                    className="p-3.5 rounded-2xl border border-slate-200/80 bg-slate-50/50 hover:border-indigo-300 hover:bg-indigo-50/40 text-left transition-all group"
                  >
                    <div className="text-xs font-bold text-slate-800 group-hover:text-indigo-700">{q.title}</div>
                    <div className="text-[11px] text-slate-500 mt-1 leading-relaxed">{q.desc}</div>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages
              .filter((m, idx) => {
                if (m.role === 'user') return true;
                const hasBody = Boolean(m.content || m.error || m.pendingConfirm || (m.toolCalls && m.toolCalls.length > 0));
                return hasBody || (streaming && idx === messages.length - 1);
              })
              .map((m) => {
                const isErrorOnly =
                  m.role === 'assistant' &&
                  Boolean(m.error) &&
                  !m.content &&
                  !m.pendingConfirm &&
                  !(m.toolCalls && m.toolCalls.length > 0);
                return (
              <div key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`max-w-[85%] lg:max-w-[78%] text-sm leading-relaxed ${
                    m.role === 'user'
                      ? 'rounded-3xl px-4 py-2.5 bg-white border border-slate-200/90 text-slate-800 shadow-2xs'
                      : isErrorOnly
                        ? 'rounded-2xl p-0 bg-transparent border-0'
                        : 'rounded-2xl px-4 py-3 bg-slate-50 border border-slate-200/80 text-slate-800'
                  }`}
                >
                  {/* 工具调用过程卡片 */}
                  {m.toolCalls && m.toolCalls.length > 0 && (
                    <div className="mb-2.5 space-y-1.5">
                      {m.toolCalls.map((tc) => (
                        <div
                          key={tc.id}
                          className="px-2.5 py-1.5 rounded-xl bg-white border border-slate-200/80 text-xs flex items-center justify-between gap-2"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                tc.status === 'running'
                                  ? 'bg-indigo-500 animate-pulse'
                                  : tc.status === 'done'
                                    ? 'bg-emerald-500'
                                    : 'bg-rose-500'
                              }`}
                            />
                            <span className="font-semibold text-slate-700 truncate">
                              {TOOL_LABELS[tc.name] || tc.name}
                            </span>
                          </div>
                          <span className="text-[11px] text-slate-500 truncate max-w-[55%]">
                            {tc.status === 'running' ? '执行中...' : tc.summary || (tc.ok ? '已完成' : '失败')}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* 正文内容 */}
                  {m.role === 'user' ? (
                    <div className="whitespace-pre-wrap">{m.content}</div>
                  ) : m.content ? (
                    <SimpleMarkdown content={m.content} />
                  ) : !m.error && !m.pendingConfirm && streaming ? (
                    <div className="flex items-center gap-1.5 text-xs text-slate-400">
                      <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-bounce" />
                      <span>思考中...</span>
                    </div>
                  ) : null}

                  {/* 写操作二次确认卡片 */}
                  {m.pendingConfirm && (
                    <div className="mt-3 p-3 rounded-xl bg-amber-50/90 border border-amber-200 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-amber-900">
                          ⚠️ 需要确认写操作：{TOOL_LABELS[m.pendingConfirm.name] || m.pendingConfirm.name}
                        </span>
                        <span className="text-[10px] font-mono text-amber-700">{m.pendingConfirm.name}</span>
                      </div>
                      <pre className="p-2 rounded-lg bg-white/90 border border-amber-200/70 text-[11px] font-mono text-slate-700 overflow-x-auto">
                        {JSON.stringify(m.pendingConfirm.args, null, 2)}
                      </pre>
                      {m.pendingConfirm.handled ? (
                        <div className="text-xs font-semibold text-slate-600">
                          {m.pendingConfirm.handled === 'approved' ? '✓ 已确认执行' : '✕ 已取消该操作'}
                        </div>
                      ) : (
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            disabled={streaming}
                            onClick={() => void handleConfirmTool(m.id, m.pendingConfirm!.toolCallId, false)}
                            className="px-3 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={streaming}
                            onClick={() => void handleConfirmTool(m.id, m.pendingConfirm!.toolCallId, true)}
                            className="px-3.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
                          >
                            确认执行
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {m.error && (() => {
                    const errMeta = parseAiErrorMeta(m.error);
                    return (
                      <div
                        className={`${isErrorOnly ? '' : 'mt-3'} rounded-2xl bg-gradient-to-br from-rose-50/90 to-white border border-rose-200/90 px-4 py-3 shadow-2xs`}
                      >
                        <div className="flex items-start gap-3">
                          <div className="w-7 h-7 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center shrink-0 mt-0.5">
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z" />
                            </svg>
                          </div>
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-bold text-rose-900">{errMeta.title}</span>
                              {errMeta.code && (
                                <span className="px-1.5 py-0.5 rounded-md bg-rose-100/80 text-rose-700 font-mono text-[10px] font-semibold">
                                  {errMeta.code}
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-rose-800/90 leading-relaxed whitespace-pre-wrap break-words">
                              {errMeta.detail}
                            </p>
                            {onGoSettings && (
                              <div className="pt-1 flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={onGoSettings}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white hover:bg-rose-50 border border-rose-200 text-[11px] font-semibold text-rose-700 transition-colors"
                                >
                                  <span>切换模型 / 检查配置</span>
                                  <span>→</span>
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })()}

                  {/* 引用溯源 */}
                  {m.role === 'assistant' && m.sources && m.sources.length > 0 && (
                    <div className="mt-3 pt-2.5 border-t border-slate-200/70">
                      <div className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1.5">引用溯源</div>
                      <div className="flex flex-wrap gap-1.5">
                        {m.sources.slice(0, 8).map((src, idx) =>
                          src.url ? (
                            <a
                              key={`${src.url}-${idx}`}
                              href={src.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white border border-slate-200 hover:border-indigo-300 text-[11px] text-indigo-700 max-w-[260px] truncate transition-colors"
                              title={src.title}
                            >
                              <span>🌐</span>
                              <span className="truncate">{src.title}</span>
                            </a>
                          ) : (
                            <span
                              key={`${src.ref || src.title}-${idx}`}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white border border-slate-200 text-[11px] text-slate-600 max-w-[240px] truncate"
                              title={src.ref ? `${src.title} (${src.ref})` : src.title}
                            >
                              <span>{src.type === 'knowledge' ? '📚' : '🎫'}</span>
                              <span className="truncate">{src.title}</span>
                            </span>
                          ),
                        )}
                      </div>
                    </div>
                  )}

                  {/* 助手消息底部操作栏：复制 / 点赞 / 点踩 */}
                  {m.role === 'assistant' && m.content && !streaming && (
                    <div className="mt-2.5 pt-2 border-t border-slate-200/60 flex items-center justify-end gap-1.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(m.content);
                          onToast?.('已复制回复内容');
                        }}
                        className="px-2 py-0.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 transition-colors"
                      >
                        复制
                      </button>
                      <button
                        type="button"
                        title="有帮助（点赞）"
                        onClick={() => void handleFeedback(m.id, m.serverId, 'up')}
                        className={`px-2 py-0.5 rounded-md transition-colors ${
                          m.feedback === 'up'
                            ? 'bg-emerald-100 text-emerald-700 font-semibold'
                            : 'text-slate-400 hover:text-emerald-600 hover:bg-emerald-50'
                        }`}
                      >
                        👍
                      </button>
                      <button
                        type="button"
                        title="不够准确（点踩）"
                        onClick={() => void handleFeedback(m.id, m.serverId, 'down')}
                        className={`px-2 py-0.5 rounded-md transition-colors ${
                          m.feedback === 'down'
                            ? 'bg-rose-100 text-rose-700 font-semibold'
                            : 'text-slate-400 hover:text-rose-600 hover:bg-rose-50'
                        }`}
                      >
                        👎
                      </button>
                    </div>
                  )}
                </div>
              </div>
                );
              })
          )}
          <div ref={bottomRef} />
        </div>

        {/* 底部输入栏（落雪与冰霜卡片场景） */}
        <div className="px-4 pt-3 pb-4 bg-gradient-to-t from-white via-white to-white/85 relative">
          <div className="max-w-4xl mx-auto relative">
            {/* 右上方飘雪开关胶囊 */}
            <div className="absolute -top-9 right-1 z-30">
              {snowEnabled ? (
                <button
                  type="button"
                  onClick={() => toggleSnow(false)}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/85 hover:bg-white backdrop-blur-xs border border-slate-200/70 shadow-xs text-[11px] font-medium text-slate-400 hover:text-slate-600 transition-all"
                >
                  <span>隐藏飘雪</span>
                  <span className="text-xs leading-none">×</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => toggleSnow(true)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/85 hover:bg-sky-50 backdrop-blur-xs border border-slate-200/70 shadow-xs text-[11px] font-medium text-slate-400 hover:text-sky-600 transition-all"
                >
                  <span>❄️</span>
                  <span>开启飘雪</span>
                </button>
              )}
            </div>

            {/* 快捷指令 Slash Commands 浮层 */}
            {slashOpen && filteredSlashCommands.length > 0 && (
              <div className="absolute bottom-full left-0 right-0 mb-3 bg-white/95 backdrop-blur-md border border-slate-200/90 rounded-2xl shadow-xl shadow-slate-900/10 overflow-hidden z-40">
                <div className="px-3.5 py-2 bg-slate-50/80 border-b border-slate-100 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[11px] font-semibold text-slate-600">
                    <span className="inline-flex items-center justify-center w-4 h-4 rounded-md bg-indigo-100 text-indigo-600 text-[10px]">⚡</span>
                    <span>快捷指令与提示词模板</span>
                  </div>
                  <div className="flex items-center gap-2 text-[10px] text-slate-400">
                    <span className="hidden sm:inline-flex items-center gap-1">
                      <kbd className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-500 font-mono">↑↓</kbd>
                      <span>选择</span>
                      <kbd className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-500 font-mono">Enter</kbd>
                      <span>插入</span>
                      <kbd className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-500 font-mono">Esc</kbd>
                      <span>关闭</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setSlashOpen(false)}
                      className="px-1.5 py-0.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 transition-colors"
                    >
                      ✕
                    </button>
                  </div>
                </div>
                <div className="p-2 grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-72 overflow-y-auto">
                  {filteredSlashCommands.map((c, idx) => {
                    const active = idx === slashIndex;
                    return (
                      <button
                        key={c.cmd}
                        type="button"
                        onMouseEnter={() => setSlashIndex(idx)}
                        onClick={() => applySlashCommand(c)}
                        className={`group px-3 py-2.5 rounded-xl border text-left transition-all ${
                          active
                            ? 'bg-indigo-50/85 border-indigo-200/90 shadow-2xs'
                            : 'bg-white border-transparent hover:bg-slate-50 hover:border-slate-200/70'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`inline-flex items-center justify-center min-w-[58px] px-2 py-0.5 rounded-lg font-mono text-[11px] font-semibold shrink-0 transition-colors ${
                                active
                                  ? 'bg-indigo-600 text-white shadow-2xs'
                                  : 'bg-indigo-50 text-indigo-700 border border-indigo-100'
                              }`}
                            >
                              {c.cmd}
                            </span>
                            <span className={`text-xs font-semibold truncate ${active ? 'text-indigo-900' : 'text-slate-800'}`}>
                              {c.label}
                            </span>
                          </div>
                          {active && (
                            <span className="text-[10px] font-mono text-indigo-400 shrink-0">↵</span>
                          )}
                        </div>
                        <p className="mt-1 text-[11px] text-slate-400 truncate pl-0.5">
                          {c.desc}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 落雪与顶部积雪层（精准贴合输入框上边缘） */}
            <div className="relative">
              <SnowfallInputOverlay enabled={snowEnabled} />

              {/* 统一圆角冰霜对话卡片 */}
              <div
                className={`relative rounded-[22px] bg-white border transition-all ${
                  snowEnabled
                    ? 'border-sky-200/90 ring-4 ring-sky-100/55 shadow-[0_6px_24px_-8px_rgba(56,189,248,0.18)] focus-within:border-sky-300 focus-within:ring-sky-100/80'
                    : 'border-slate-200/90 ring-4 ring-slate-100/70 shadow-sm focus-within:border-indigo-400 focus-within:ring-indigo-100/70'
                }`}
              >
                <FrostCornerOverlay enabled={snowEnabled} />

                <div className="relative z-10 p-3 space-y-2">
                  {/* 已上传附件标签条 */}
                  {attachments.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 px-1">
                      {attachments.map((att, idx) => (
                        <span
                          key={`${att.filename}-${idx}`}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-indigo-50/90 border border-indigo-200/80 text-indigo-700 text-[11px] font-medium"
                        >
                          <span>📎 {att.filename}</span>
                          <span className="text-indigo-400">({att.charCount}字)</span>
                          <button
                            type="button"
                            onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                            className="text-indigo-400 hover:text-rose-600 font-bold"
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}

                  {/* 文本输入区 */}
                  <textarea
                    ref={textareaRef}
                    rows={2}
                    value={input}
                    onChange={(e) => {
                      const val = e.target.value;
                      setInput(val);
                      if (val.startsWith('/')) {
                        setSlashOpen(true);
                        setSlashIndex(0);
                      } else if (slashOpen && !val.startsWith('/')) {
                        setSlashOpen(false);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (slashOpen && filteredSlashCommands.length > 0) {
                        if (e.key === 'ArrowDown') {
                          e.preventDefault();
                          setSlashIndex((i) => (i + 1) % filteredSlashCommands.length);
                          return;
                        }
                        if (e.key === 'ArrowUp') {
                          e.preventDefault();
                          setSlashIndex((i) => (i - 1 + filteredSlashCommands.length) % filteredSlashCommands.length);
                          return;
                        }
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          applySlashCommand(filteredSlashCommands[slashIndex] || filteredSlashCommands[0]);
                          return;
                        }
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          setSlashOpen(false);
                          return;
                        }
                      }
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleSend();
                      }
                    }}
                    placeholder="输入问题，或输入 / 唤起快捷指令模板...（Enter 发送，Shift+Enter 换行）"
                    className="w-full px-1.5 pt-0.5 pb-1 text-sm text-slate-800 placeholder:text-slate-400 bg-transparent border-0 focus:outline-none resize-none"
                  />

                  {/* 底部操作栏：模型切换 / 联网 / 附件 / 指令 / 语音 / 发送 */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100/90">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {/* 多模型切换器 */}
                      <select
                        value={selectedProfileId}
                        onChange={(e) => void handleSwitchModel(e.target.value)}
                        title="切换当前对话使用的模型"
                        className="px-2.5 py-1 rounded-xl bg-slate-50/90 hover:bg-white border border-slate-200/80 hover:border-indigo-300 text-[11px] font-semibold text-slate-700 focus:outline-none focus:border-indigo-500 max-w-[190px] truncate transition-colors"
                      >
                        {!status?.profiles?.length && (
                          <option value="">未配置个人模型（点击添加）</option>
                        )}
                        {status?.profiles?.map((p) => (
                          <option key={p.id} value={p.id}>
                            🤖 {p.name} ({p.model})
                          </option>
                        ))}
                        <option value="__manage__">+ 添加 / 管理模型...</option>
                      </select>

                      {/* 联网搜索开关 */}
                      <button
                        type="button"
                        onClick={() => setWebSearchEnabled((v) => !v)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-[11px] font-semibold border transition-colors ${
                          webSearchEnabled
                            ? 'bg-indigo-600 border-indigo-600 text-white shadow-2xs'
                            : 'bg-slate-50/90 border-slate-200/80 text-slate-600 hover:bg-white hover:border-indigo-300 hover:text-indigo-700'
                        }`}
                      >
                        <span>🌐</span>
                        <span>联网搜索{webSearchEnabled ? ' · 开' : ''}</span>
                      </button>

                      {/* 文件上传问答 */}
                      <input
                        ref={fileInputRef}
                        type="file"
                        multiple
                        accept=".txt,.md,.json,.csv,.log,.py,.ts,.tsx,.js,.jsx,.java,.go,.sql,.yaml,.yml,.xml,.html,.css,.sh,.pdf"
                        className="hidden"
                        onChange={(e) => void handleFileUpload(e.target.files)}
                      />
                      <button
                        type="button"
                        disabled={uploadingFile}
                        onClick={() => fileInputRef.current?.click()}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-slate-50/90 hover:bg-white border border-slate-200/80 hover:border-indigo-300 text-slate-600 hover:text-indigo-700 text-[11px] font-semibold disabled:opacity-50 transition-colors"
                      >
                        <span>📎</span>
                        <span>{uploadingFile ? '解析中...' : '上传文件'}</span>
                      </button>

                      {/* 快捷指令按钮 */}
                      <button
                        type="button"
                        onClick={() => {
                          setSlashOpen((v) => !v);
                          setSlashIndex(0);
                        }}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-[11px] font-semibold border transition-colors ${
                          slashOpen
                            ? 'bg-violet-50 border-violet-300 text-violet-700'
                            : 'bg-slate-50/90 border-slate-200/80 text-slate-600 hover:bg-white hover:border-indigo-300 hover:text-indigo-700'
                        }`}
                      >
                        <span>⚡</span>
                        <span>指令模板</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {/* 语音转文字 */}
                      <button
                        type="button"
                        onClick={handleToggleVoice}
                        title="语音转文字输入"
                        className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-semibold border transition-colors ${
                          recording
                            ? 'bg-rose-500 border-rose-500 text-white animate-pulse'
                            : 'bg-slate-50/90 hover:bg-white border-slate-200/80 text-slate-600 hover:border-indigo-300 hover:text-indigo-700'
                        }`}
                      >
                        <span>🎤</span>
                        <span>{recording ? '正在聆听...' : '语音'}</span>
                      </button>

                      {streaming ? (
                        <button
                          type="button"
                          onClick={() => abortRef.current?.abort()}
                          className="px-3.5 py-1.5 rounded-xl bg-rose-500 hover:bg-rose-600 text-white text-xs font-semibold shrink-0 transition-colors"
                        >
                          停止生成
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={!input.trim()}
                          onClick={() => void handleSend()}
                          className="px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-45 text-white text-xs font-semibold shadow-sm shrink-0 transition-colors"
                        >
                          发送
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
