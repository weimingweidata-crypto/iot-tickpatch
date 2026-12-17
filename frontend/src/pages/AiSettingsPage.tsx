import React, {useEffect, useMemo, useState} from 'react';
import {api, ApiError} from '../api/client';

export interface AiSettingsModalProps {
  open: boolean;
  isSuperAdmin?: boolean;
  initialTab?: 'models' | 'memory' | 'system';
  onClose: () => void;
  onToast?: (msg: string) => void;
  onSaved?: () => void;
}

export interface UserModelProfile {
  id: string;
  name: string;
  provider: string;
  endpoint: string;
  model: string;
  apiKeySet: boolean;
  apiKeyFingerprint: string;
  maxTokens: number;
  temperature: number;
  timeoutSec: number;
}

interface UserModelsResponse {
  activeProfileId: string;
  profiles: UserModelProfile[];
}

interface AiAdminSettings {
  enabled: boolean;
  provider: string;
  endpoint: string;
  model: string;
  apiKeySet: boolean;
  apiKeyFingerprint: string;
  maxTokens: number;
  temperature: number;
  timeoutSec: number;
  capability: 'READ_ONLY' | 'FULL';
  perUserPerMin: number;
  perUserDailyTokens: number;
  globalDailyTokens: number;
  retentionDays: number;
}

interface UserMemoryItem {
  id: number;
  category: string;
  content: string;
  createdAt?: string | null;
}

type DrawerTab = 'models' | 'memory' | 'system';
type ModelRegion = 'domestic' | 'international' | 'custom';

interface ModelPreset {
  id: string;
  name: string;
  badge: string;
  region: ModelRegion;
  protocol: 'openai-compatible' | 'anthropic';
  endpoint: string;
  altEndpoints?: { label: string; url: string }[];
  models: string[];
  keyPlaceholder: string;
  hint?: string;
}

const MODEL_PRESETS: ModelPreset[] = [
  // 国内主流模型
  {
    id: 'deepseek',
    name: 'DeepSeek',
    badge: '深度求索',
    region: 'domestic',
    protocol: 'openai-compatible',
    endpoint: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    keyPlaceholder: 'sk-...',
    hint: '可在 platform.deepseek.com 创建 API Key',
  },
  {
    id: 'qwen',
    name: '通义千问',
    badge: '阿里云百炼',
    region: 'domestic',
    protocol: 'openai-compatible',
    endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-plus', 'qwen-max', 'qwen-turbo', 'qwen3-235b-a22b'],
    keyPlaceholder: 'sk-...',
    hint: '使用阿里云百炼 DashScope 兼容模式 API Key',
  },
  {
    id: 'zhipu',
    name: '智谱清言',
    badge: 'Zhipu GLM',
    region: 'domestic',
    protocol: 'openai-compatible',
    endpoint: 'https://open.bigmodel.cn/api/paas/v4',
    altEndpoints: [
      { label: '按量付费', url: 'https://open.bigmodel.cn/api/paas/v4' },
      { label: 'Coding Plan', url: 'https://open.bigmodel.cn/api/coding/paas/v4' },
    ],
    models: ['glm-4.5', 'glm-4-plus', 'glm-4-air', 'glm-4-flash'],
    keyPlaceholder: 'id.secret',
    hint: '按量付费与 Coding Plan 端点不同，可在下方一键切换',
  },
  {
    id: 'doubao',
    name: '火山方舟',
    badge: '字节豆包',
    region: 'domestic',
    protocol: 'openai-compatible',
    endpoint: 'https://ark.cn-beijing.volces.com/api/v3',
    models: ['doubao-1-5-pro-32k-250115', 'doubao-seed-1-6-250615', 'deepseek-v3-250324'],
    keyPlaceholder: '请输入火山方舟 API Key',
    hint: '模型名称支持直接填写模型 ID 或控制台推理接入点（ep-...）',
  },
  {
    id: 'moonshot',
    name: '月之暗面',
    badge: 'Kimi',
    region: 'domestic',
    protocol: 'openai-compatible',
    endpoint: 'https://api.moonshot.cn/v1',
    models: ['kimi-k2-0711-preview', 'moonshot-v1-32k', 'moonshot-v1-8k'],
    keyPlaceholder: 'sk-...',
    hint: '可在 platform.moonshot.cn 获取 API Key',
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    badge: 'SiliconFlow',
    region: 'domestic',
    protocol: 'openai-compatible',
    endpoint: 'https://api.siliconflow.cn/v1',
    models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-72B-Instruct', 'Pro/deepseek-ai/DeepSeek-R1'],
    keyPlaceholder: 'sk-...',
    hint: '聚合多家开源大模型，兼容 OpenAI 协议',
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    badge: '海螺',
    region: 'domestic',
    protocol: 'openai-compatible',
    endpoint: 'https://api.minimax.chat/v1',
    models: ['MiniMax-Text-01', 'MiniMax-M1'],
    keyPlaceholder: 'eyJ...',
    hint: '使用 MiniMax 开放平台 API Key',
  },
  {
    id: 'hunyuan',
    name: '腾讯混元',
    badge: 'Hunyuan',
    region: 'domestic',
    protocol: 'openai-compatible',
    endpoint: 'https://api.hunyuan.cloud.tencent.com/v1',
    models: ['hunyuan-turbos-latest', 'hunyuan-pro', 'hunyuan-lite'],
    keyPlaceholder: 'sk-...',
    hint: '使用腾讯云混元 OpenAI 兼容接口 API Key',
  },
  // 国外主流模型
  {
    id: 'openai',
    name: 'OpenAI',
    badge: 'GPT / o3',
    region: 'international',
    protocol: 'openai-compatible',
    endpoint: 'https://api.openai.com/v1',
    models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini', 'o3-mini'],
    keyPlaceholder: 'sk-proj-...',
    hint: '官方接口或自定义反代地址均可，支持标准 OpenAI API Key',
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    badge: 'Claude',
    region: 'international',
    protocol: 'anthropic',
    endpoint: 'https://api.anthropic.com/v1',
    models: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
    keyPlaceholder: 'sk-ant-...',
    hint: '原生适配 Anthropic Messages API（x-api-key 鉴权）',
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    badge: 'Google AI',
    region: 'international',
    protocol: 'openai-compatible',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash'],
    keyPlaceholder: 'AIza...',
    hint: '通过 Google AI Studio OpenAI 兼容端点接入',
  },
  {
    id: 'xai',
    name: 'xAI',
    badge: 'Grok',
    region: 'international',
    protocol: 'openai-compatible',
    endpoint: 'https://api.x.ai/v1',
    models: ['grok-3', 'grok-3-mini', 'grok-2-latest'],
    keyPlaceholder: 'xai-...',
    hint: '可在 console.x.ai 获取 API Key',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    badge: '聚合路由',
    region: 'international',
    protocol: 'openai-compatible',
    endpoint: 'https://openrouter.ai/api/v1',
    models: ['anthropic/claude-sonnet-4', 'openai/gpt-4o', 'google/gemini-2.5-pro', 'deepseek/deepseek-chat-v3-0324'],
    keyPlaceholder: 'sk-or-v1-...',
    hint: '一个 API Key 调用全球主流模型',
  },
  // 自定义 / 本地模型
  {
    id: 'custom',
    name: '自定义 / 本地模型',
    badge: 'Ollama / vLLM / OneAPI',
    region: 'custom',
    protocol: 'openai-compatible',
    endpoint: '',
    models: [],
    keyPlaceholder: '请输入 API Key（本地 Ollama 可填 ollama）',
    hint: '支持任意 OpenAI 兼容网关、私有化部署或中转服务',
  },
];

function detectPreset(provider: string, endpoint: string): ModelPreset {
  const norm = (endpoint || '').trim().replace(/\/+$/, '').toLowerCase();
  if (provider === 'anthropic') return MODEL_PRESETS.find((p) => p.id === 'anthropic')!;
  if (norm) {
    const exact = MODEL_PRESETS.find((p) => {
      if (p.endpoint && p.endpoint.replace(/\/+$/, '').toLowerCase() === norm) return true;
      if (p.altEndpoints?.some((a) => a.url.replace(/\/+$/, '').toLowerCase() === norm)) return true;
      return false;
    });
    if (exact) return exact;
    const byHost = MODEL_PRESETS.find((p) => {
      if (!p.endpoint) return false;
      try {
        return new URL(p.endpoint).host === new URL(norm).host;
      } catch {
        return false;
      }
    });
    if (byHost) return byHost;
  }
  return norm ? MODEL_PRESETS.find((p) => p.id === 'custom')! : MODEL_PRESETS[0];
}

const MEMORY_CATEGORIES: { key: string; label: string }[] = [
  { key: 'preference', label: '回复偏好' },
  { key: 'project', label: '负责项目' },
  { key: 'fact', label: '个人背景' },
];

export const AiSettingsModal: React.FC<AiSettingsModalProps> = ({
  open,
  isSuperAdmin = false,
  initialTab = 'models',
  onClose,
  onToast,
  onSaved,
}) => {
  const [drawerTab, setDrawerTab] = useState<DrawerTab>(initialTab);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);

  // 个人多模型配置
  const [userData, setUserData] = useState<UserModelsResponse>({
    activeProfileId: '',
    profiles: [],
  });
  const [editingId, setEditingId] = useState<string | null>(null); // null=新增
  const [regionTab, setRegionTab] = useState<ModelRegion>('domestic');
  const [selectedPresetId, setSelectedPresetId] = useState<string>('deepseek');
  const [modelForm, setModelForm] = useState({
    name: 'DeepSeek',
    provider: 'openai-compatible',
    endpoint: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    apiKey: '',
    apiKeySet: false,
    apiKeyFingerprint: '',
    maxTokens: 4096,
    temperature: 0.2,
    timeoutSec: 60,
  });
  const [showApiKey, setShowApiKey] = useState(false);
  const [savingModel, setSavingModel] = useState(false);
  const [testing, setTesting] = useState(false);

  // 长期记忆
  const [memories, setMemories] = useState<UserMemoryItem[]>([]);
  const [newMemContent, setNewMemContent] = useState('');
  const [newMemCategory, setNewMemCategory] = useState('preference');
  const [savingMem, setSavingMem] = useState(false);

  // 全局系统配置（仅 admin）
  const [sysForm, setSysForm] = useState<AiAdminSettings>({
    enabled: false,
    provider: 'openai-compatible',
    endpoint: '',
    model: '',
    apiKeySet: false,
    apiKeyFingerprint: '',
    maxTokens: 4096,
    temperature: 0.2,
    timeoutSec: 60,
    capability: 'FULL',
    perUserPerMin: 20,
    perUserDailyTokens: 20000,
    globalDailyTokens: 200000,
    retentionDays: 3,
  });
  const [sysApiKeyInput, setSysApiKeyInput] = useState('');
  const [savingSys, setSavingSys] = useState(false);
  const [reindexing, setReindexing] = useState(false);

  const selectedPreset = useMemo(
    () => MODEL_PRESETS.find((p) => p.id === selectedPresetId) || MODEL_PRESETS[MODEL_PRESETS.length - 1],
    [selectedPresetId],
  );
  const regionPresets = useMemo(() => MODEL_PRESETS.filter((p) => p.region === regionTab), [regionTab]);

  const loadAll = async () => {
    setLoading(true);
    setErr('');
    setTestResult(null);
    try {
      const reqs: Promise<unknown>[] = [
        api.get<UserModelsResponse>('/api/ai/user-models', { fresh: true }),
        api.get<{ items: UserMemoryItem[] }>('/api/ai/memories', { fresh: true }),
      ];
      if (isSuperAdmin) {
        reqs.push(api.get<AiAdminSettings>('/api/ai/settings', { fresh: true }));
      }
      const [umRes, memRes, sysRes] = await Promise.all(reqs);
      setUserData(umRes as UserModelsResponse);
      setMemories(((memRes as { items: UserMemoryItem[] }).items) || []);
      if (isSuperAdmin && sysRes) {
        setSysForm(sysRes as AiAdminSettings);
      }
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : '加载 AI 配置失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setDrawerTab(initialTab);
    void loadAll();
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  const startNewModel = () => {
    const preset = MODEL_PRESETS[0];
    setEditingId(null);
    setRegionTab(preset.region);
    setSelectedPresetId(preset.id);
    setTestResult(null);
    setErr('');
    setModelForm({
      name: preset.name,
      provider: preset.protocol,
      endpoint: preset.endpoint,
      model: preset.models[0] || '',
      apiKey: '',
      apiKeySet: false,
      apiKeyFingerprint: '',
      maxTokens: 4096,
      temperature: 0.2,
      timeoutSec: 60,
    });
  };

  const startEditModel = (p: UserModelProfile) => {
    const matched = detectPreset(p.provider, p.endpoint);
    setEditingId(p.id);
    setRegionTab(matched.region);
    setSelectedPresetId(matched.id);
    setTestResult(null);
    setErr('');
    setModelForm({
      name: p.name,
      provider: p.provider,
      endpoint: p.endpoint,
      model: p.model,
      apiKey: '',
      apiKeySet: p.apiKeySet,
      apiKeyFingerprint: p.apiKeyFingerprint,
      maxTokens: p.maxTokens,
      temperature: p.temperature,
      timeoutSec: p.timeoutSec,
    });
  };

  const handleSelectPreset = (preset: ModelPreset) => {
    setSelectedPresetId(preset.id);
    setRegionTab(preset.region);
    setTestResult(null);
    setErr('');
    setModelForm((prev) => ({
      ...prev,
      name: editingId ? prev.name : preset.name,
      provider: preset.protocol,
      endpoint: preset.id === 'custom' ? prev.endpoint : preset.endpoint,
      model: preset.models.length > 0 && !preset.models.includes(prev.model) ? preset.models[0] : prev.model,
    }));
  };

  const handleSaveUserModel = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingModel(true);
    setErr('');
    setTestResult(null);
    try {
      const payload: Record<string, unknown> = {
        id: editingId || undefined,
        name: modelForm.name.trim() || modelForm.model.trim(),
        provider: modelForm.provider,
        endpoint: modelForm.endpoint.trim(),
        model: modelForm.model.trim(),
        maxTokens: Number(modelForm.maxTokens) || 4096,
        temperature: Number(modelForm.temperature),
        timeoutSec: Number(modelForm.timeoutSec) || 60,
        setActive: true,
      };
      if (modelForm.apiKey.trim()) {
        payload.apiKey = modelForm.apiKey.trim();
      }
      const updated = await api.post<UserModelsResponse>('/api/ai/user-models', payload);
      setUserData(updated);
      setModelForm((prev) => ({ ...prev, apiKey: '', apiKeySet: true }));
      if (!editingId) startNewModel();
      onToast?.('个人模型配置已保存并设为当前模型');
      onSaved?.();
      onClose();
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : '保存模型配置失败');
    } finally {
      setSavingModel(false);
    }
  };

  const handleActivateModel = async (profileId: string) => {
    try {
      const updated = await api.put<UserModelsResponse>('/api/ai/user-models/active', { profileId });
      setUserData(updated);
      onToast?.('已切换当前使用模型');
      onSaved?.();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : '切换模型失败');
    }
  };

  const handleDeleteModel = async (profileId: string) => {
    if (!window.confirm('确认删除该模型配置？')) return;
    try {
      const updated = await api.del<UserModelsResponse>(`/api/ai/user-models/${profileId}`);
      setUserData(updated);
      if (editingId === profileId) startNewModel();
      onToast?.('已删除模型配置');
      onSaved?.();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : '删除失败');
    }
  };

  const handleTestModel = async (target: 'user' | 'system') => {
    setTesting(true);
    setTestResult(null);
    setErr('');
    try {
      const payload: Record<string, unknown> =
        target === 'user'
          ? {
              profileId: editingId || undefined,
              provider: modelForm.provider,
              endpoint: modelForm.endpoint.trim(),
              model: modelForm.model.trim(),
              apiKey: modelForm.apiKey.trim() || undefined,
              timeoutSec: Number(modelForm.timeoutSec) || 60,
            }
          : {
              profileId: 'system',
              provider: sysForm.provider,
              endpoint: sysForm.endpoint.trim(),
              model: sysForm.model.trim(),
              apiKey: sysApiKeyInput.trim() || undefined,
              timeoutSec: Number(sysForm.timeoutSec) || 60,
            };
      const res = await api.post<{ ok: boolean; latencyMs: number; modelReply: string }>('/api/ai/settings/test', payload);
      setTestResult({
        ok: true,
        msg: `连通成功！响应耗时 ${res.latencyMs}ms，模型回复：「${res.modelReply}」`,
      });
    } catch (e) {
      setTestResult({
        ok: false,
        msg: e instanceof ApiError ? e.message : '连通性测试失败',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleAddMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMemContent.trim()) return;
    setSavingMem(true);
    setErr('');
    try {
      const created = await api.post<UserMemoryItem>('/api/ai/memories', {
        category: newMemCategory,
        content: newMemContent.trim(),
      });
      setMemories((prev) => [created, ...prev]);
      setNewMemContent('');
      onToast?.('长期记忆已添加');
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : '添加记忆失败');
    } finally {
      setSavingMem(false);
    }
  };

  const handleDeleteMemory = async (id: number) => {
    try {
      await api.del(`/api/ai/memories/${id}`);
      setMemories((prev) => prev.filter((m) => m.id !== id));
      onToast?.('已删除该条记忆');
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : '删除记忆失败');
    }
  };

  const handleSaveSystem = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSys(true);
    setErr('');
    try {
      const payload: Record<string, unknown> = {
        enabled: sysForm.enabled,
        provider: sysForm.provider,
        endpoint: sysForm.endpoint.trim(),
        model: sysForm.model.trim(),
        capability: sysForm.capability,
        perUserDailyTokens: Number(sysForm.perUserDailyTokens) || 20000,
        retentionDays: Number(sysForm.retentionDays) || 3,
      };
      if (sysApiKeyInput.trim()) payload.apiKey = sysApiKeyInput.trim();
      const updated = await api.put<AiAdminSettings>('/api/ai/settings', payload);
      setSysForm(updated);
      setSysApiKeyInput('');
      onToast?.('全局系统配置已保存');
      onSaved?.();
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : '保存系统配置失败');
    } finally {
      setSavingSys(false);
    }
  };

  const handleReindex = async () => {
    setReindexing(true);
    setErr('');
    try {
      const res = await api.post<Record<string, unknown>>('/api/ai/knowledge/reindex', {});
      onToast?.(`知识库索引重建完成（${JSON.stringify(res)}）`);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : '重建知识库索引失败');
    } finally {
      setReindexing(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div onClick={onClose} className="fixed inset-0 bg-slate-900/35 backdrop-blur-[2px]" />

      <div className="relative z-10 w-full max-w-2xl bg-slate-50 h-full shadow-2xl border-l border-slate-200 flex flex-col overflow-hidden">
        {/* 顶部栏 */}
        <div className="px-5 py-3.5 bg-white border-b border-slate-200/80 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-bold text-slate-900">AI 模型与记忆配置</h2>
              <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-violet-50 text-violet-700 font-semibold">
                全员可配 · 多模型切换
              </span>
            </div>
            <p className="text-[11px] text-slate-500 mt-0.5 truncate">
              每位成员可配置多套国内/国外主流模型 API Key，密钥加密隔离存储。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Tab 栏 */}
        <div className="px-5 pt-2.5 bg-white border-b border-slate-200/80 flex items-center gap-1 shrink-0">
          {(
            [
              { key: 'models', label: `我的模型 (${userData.profiles.length})` },
              { key: 'memory', label: `长期记忆 (${memories.length})` },
              ...(isSuperAdmin ? [{ key: 'system', label: '全局系统设置' }] : []),
            ] as { key: DrawerTab; label: string }[]
          ).map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => {
                setDrawerTab(t.key);
                setErr('');
                setTestResult(null);
              }}
              className={`px-3 py-2 text-xs font-semibold border-b-2 transition-colors ${
                drawerTab === t.key
                  ? 'border-indigo-600 text-indigo-700'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* 主体内容 */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {err && <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">{err}</div>}
          {testResult && (
            <div
              className={`p-3 rounded-xl border text-xs font-medium ${
                testResult.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-rose-50 border-rose-200 text-rose-700'
              }`}
            >
              {testResult.msg}
            </div>
          )}

          {loading ? (
            <div className="bg-white border border-slate-200/80 p-10 rounded-2xl text-center text-xs text-slate-400">正在加载...</div>
          ) : drawerTab === 'models' ? (
            <>
              {/* 已保存模型列表 */}
              <div className="bg-white border border-slate-200/80 rounded-2xl p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-800">已配置模型列表</span>
                  <button
                    type="button"
                    onClick={startNewModel}
                    className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] font-semibold"
                  >
                    + 新增模型
                  </button>
                </div>

                {userData.profiles.length === 0 ? (
                  <div className="text-xs text-slate-400 py-3 text-center">
                    暂未配置个人模型，请在下方选择国内或国外厂商并填入 API Key。
                  </div>
                ) : (
                  <div className="space-y-2">
                    {userData.profiles.map((p) => {
                      const isActive = userData.activeProfileId === p.id;
                      const isEditing = editingId === p.id;
                      return (
                        <div
                          key={p.id}
                          className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 ${
                            isActive ? 'border-indigo-400 bg-indigo-50/60' : 'border-slate-200 bg-white'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-xs font-bold text-slate-800 truncate">{p.name}</span>
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-mono">{p.model}</span>
                              {isActive && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-600 text-white font-semibold">使用中</span>
                              )}
                              {isEditing && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 font-semibold">编辑中</span>
                              )}
                            </div>
                            <div className="text-[10px] text-slate-400 font-mono truncate mt-0.5">
                              {p.endpoint} · Key 指纹 {p.apiKeyFingerprint}
                            </div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            {!isActive && (
                              <button
                                type="button"
                                onClick={() => void handleActivateModel(p.id)}
                                className="px-2 py-1 rounded-lg bg-white border border-slate-200 hover:border-indigo-300 text-slate-600 hover:text-indigo-700 text-[11px] font-semibold"
                              >
                                使用
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => startEditModel(p)}
                              className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200/80 text-slate-700 text-[11px] font-medium"
                            >
                              编辑
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteModel(p.id)}
                              className="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 text-[11px] font-medium"
                            >
                              删除
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 新增 / 编辑个人模型表单 */}
              <form id="user-model-form" onSubmit={handleSaveUserModel} className="bg-white border border-slate-200/80 rounded-2xl p-4 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-800">{editingId ? '编辑模型配置' : '添加新模型（API Key）'}</span>
                  <div className="inline-flex p-0.5 rounded-xl bg-slate-100 text-[11px] font-semibold">
                    {(
                      [
                        { key: 'domestic', label: '国内主流' },
                        { key: 'international', label: '国外主流' },
                        { key: 'custom', label: '自定义/本地' },
                      ] as { key: ModelRegion; label: string }[]
                    ).map((tab) => (
                      <button
                        key={tab.key}
                        type="button"
                        onClick={() => {
                          setRegionTab(tab.key);
                          if (tab.key === 'custom') {
                            handleSelectPreset(MODEL_PRESETS.find((p) => p.id === 'custom')!);
                          }
                        }}
                        className={`px-2.5 py-1 rounded-lg transition-all ${
                          regionTab === tab.key ? 'bg-white text-indigo-700 shadow-2xs' : 'text-slate-500 hover:text-slate-800'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className={`grid gap-2 ${regionTab === 'custom' ? 'grid-cols-1' : 'grid-cols-2 sm:grid-cols-4'}`}>
                  {regionPresets.map((preset) => {
                    const active = selectedPresetId === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => handleSelectPreset(preset)}
                        className={`px-2.5 py-2 rounded-xl border text-left transition-all ${
                          active
                            ? 'border-indigo-500 bg-indigo-50/70 ring-2 ring-indigo-100'
                            : 'border-slate-200 bg-slate-50/50 hover:border-slate-300 hover:bg-white'
                        }`}
                      >
                        <div className={`text-xs font-bold truncate ${active ? 'text-indigo-700' : 'text-slate-800'}`}>{preset.name}</div>
                        <div className="text-[10px] text-slate-400 truncate mt-0.5">{preset.badge}</div>
                      </button>
                    );
                  })}
                </div>

                {selectedPreset.hint && (
                  <p className="text-[11px] text-slate-500 bg-slate-50 border border-slate-100 rounded-lg px-2.5 py-1.5">
                    {selectedPreset.hint}
                  </p>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">配置名称（便于切换识别）</label>
                    <input
                      value={modelForm.name}
                      onChange={(e) => setModelForm({ ...modelForm, name: e.target.value })}
                      placeholder="如：DeepSeek 主力 / Claude 写代码"
                      className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">接口协议</label>
                    <select
                      value={modelForm.provider}
                      onChange={(e) => setModelForm({ ...modelForm, provider: e.target.value })}
                      className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500"
                    >
                      <option value="openai-compatible">OpenAI 兼容协议</option>
                      <option value="anthropic">Anthropic 原生协议（Claude）</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    API Key{' '}
                    {modelForm.apiKeySet && (
                      <span className="text-emerald-600 font-normal">（已存指纹 {modelForm.apiKeyFingerprint}，留空不修改）</span>
                    )}
                  </label>
                  <div className="relative">
                    <input
                      type={showApiKey ? 'text' : 'password'}
                      value={modelForm.apiKey}
                      onChange={(e) => setModelForm({ ...modelForm, apiKey: e.target.value })}
                      placeholder={modelForm.apiKeySet ? '如需更换请输入新 Key' : selectedPreset.keyPlaceholder}
                      className="w-full pl-3 pr-14 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowApiKey((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 px-2 py-1 text-[11px] text-slate-500 hover:text-indigo-600 font-medium"
                    >
                      {showApiKey ? '隐藏' : '显示'}
                    </button>
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label className="text-xs font-semibold text-slate-700">API 端点（Base URL）</label>
                    {selectedPreset.altEndpoints && (
                      <div className="flex items-center gap-1">
                        {selectedPreset.altEndpoints.map((alt) => (
                          <button
                            key={alt.url}
                            type="button"
                            onClick={() => setModelForm({ ...modelForm, endpoint: alt.url })}
                            className={`px-2 py-0.5 rounded-md text-[10px] font-semibold border ${
                              modelForm.endpoint.trim() === alt.url
                                ? 'bg-indigo-50 border-indigo-300 text-indigo-700'
                                : 'bg-white border-slate-200 text-slate-500'
                            }`}
                          >
                            {alt.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <input
                    value={modelForm.endpoint}
                    onChange={(e) => setModelForm({ ...modelForm, endpoint: e.target.value })}
                    placeholder="https://api.deepseek.com/v1"
                    className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">模型名称（Model）</label>
                  <input
                    value={modelForm.model}
                    onChange={(e) => setModelForm({ ...modelForm, model: e.target.value })}
                    placeholder="如：deepseek-chat / gpt-4o / claude-sonnet-4-20250514"
                    className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500"
                  />
                  {selectedPreset.models.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 mt-2">
                      <span className="text-[10px] text-slate-400">常用：</span>
                      {selectedPreset.models.map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setModelForm({ ...modelForm, model: m })}
                          className={`px-2 py-0.5 rounded-md text-[11px] font-mono border ${
                            modelForm.model.trim() === m
                              ? 'bg-indigo-600 border-indigo-600 text-white'
                              : 'bg-slate-50 border-slate-200 text-slate-600 hover:border-indigo-300'
                          }`}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-2.5 pt-2 border-t border-slate-100">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">Max Tokens</label>
                    <input
                      type="number"
                      value={modelForm.maxTokens}
                      onChange={(e) => setModelForm({ ...modelForm, maxTokens: Number(e.target.value) })}
                      className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">Temperature</label>
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      max="2"
                      value={modelForm.temperature}
                      onChange={(e) => setModelForm({ ...modelForm, temperature: Number(e.target.value) })}
                      className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">超时(秒)</label>
                    <input
                      type="number"
                      min="10"
                      max="300"
                      value={modelForm.timeoutSec}
                      onChange={(e) => setModelForm({ ...modelForm, timeoutSec: Number(e.target.value) })}
                      className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                    />
                  </div>
                </div>
              </form>
            </>
          ) : drawerTab === 'memory' ? (
            <div className="space-y-4">
              <form onSubmit={handleAddMemory} className="bg-white border border-slate-200/80 rounded-2xl p-4 space-y-3">
                <div>
                  <div className="text-xs font-bold text-slate-800">添加长期跨会话记忆</div>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    这些偏好会自动注入到你的每一次新对话中；你也可以在对话中直接说「记住我喜欢用表格总结」。
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {MEMORY_CATEGORIES.map((c) => (
                    <button
                      key={c.key}
                      type="button"
                      onClick={() => setNewMemCategory(c.key)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border ${
                        newMemCategory === c.key
                          ? 'bg-indigo-50 border-indigo-300 text-indigo-700'
                          : 'bg-slate-50 border-slate-200 text-slate-600'
                      }`}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
                <div className="flex gap-2">
                  <input
                    value={newMemContent}
                    onChange={(e) => setNewMemContent(e.target.value)}
                    placeholder="例如：我负责固件研发模块，回复请优先给出排查步骤和表格汇总"
                    className="flex-1 px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-indigo-500"
                  />
                  <button
                    type="submit"
                    disabled={savingMem || !newMemContent.trim()}
                    className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold disabled:opacity-50 shrink-0"
                  >
                    {savingMem ? '添加中...' : '添加'}
                  </button>
                </div>
              </form>

              <div className="bg-white border border-slate-200/80 rounded-2xl p-4 space-y-2">
                <div className="text-xs font-bold text-slate-800">已记住的内容（{memories.length}）</div>
                {memories.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-400">暂无长期记忆，添加后将在所有会话中自动生效。</div>
                ) : (
                  memories.map((m) => (
                    <div
                      key={m.id}
                      className="p-2.5 rounded-xl bg-slate-50 border border-slate-100 flex items-start justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <span className="inline-block text-[10px] px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 font-semibold mr-1.5">
                          {MEMORY_CATEGORIES.find((c) => c.key === m.category)?.label || m.category}
                        </span>
                        <span className="text-xs text-slate-700 leading-relaxed">{m.content}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDeleteMemory(m.id)}
                        className="text-[11px] text-slate-400 hover:text-rose-600 px-1.5 py-0.5 rounded shrink-0"
                      >
                        删除
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : (
            <form id="sys-settings-form" onSubmit={handleSaveSystem} className="bg-white border border-slate-200/80 rounded-2xl p-4 space-y-4">
              <div className="pb-3 border-b border-slate-100">
                <div className="text-xs font-bold text-slate-800">平台级 AI 权限与知识库维护</div>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  大模型与 API Key 完全由各成员在「我的模型」中自行配置，此处仅管理系统级工具权限与知识库索引。
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">工具能力档位</label>
                <select
                  value={sysForm.capability}
                  onChange={(e) => setSysForm({ ...sysForm, capability: e.target.value as 'READ_ONLY' | 'FULL' })}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl"
                >
                  <option value="READ_ONLY">READ_ONLY · 仅只读查询</option>
                  <option value="FULL">FULL · 完整读写（写操作需二次确认）</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">会话保留(天)</label>
                  <input
                    type="number"
                    min="1"
                    max="30"
                    value={sysForm.retentionDays}
                    onChange={(e) => setSysForm({ ...sysForm, retentionDays: Number(e.target.value) })}
                    className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                  />
                </div>
                <div className="flex items-end">
                  <button
                    type="button"
                    disabled={reindexing}
                    onClick={() => void handleReindex()}
                    className="w-full px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200/80 text-slate-700 text-xs font-semibold disabled:opacity-50"
                  >
                    {reindexing ? '重建中...' : '重建知识库索引'}
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>

        {/* 底部操作栏 */}
        {drawerTab !== 'memory' && (
          <div className="px-5 py-3 bg-white border-t border-slate-200/80 flex items-center justify-between gap-2 shrink-0">
            {drawerTab === 'models' ? (
              <button
                type="button"
                disabled={loading || testing}
                onClick={() => void handleTestModel('user')}
                className="px-3.5 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-xs font-semibold disabled:opacity-50"
              >
                {testing ? '测试中...' : '测试连通性'}
              </button>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-700 text-xs font-semibold"
              >
                关闭
              </button>
              {drawerTab === 'models' ? (
                <button
                  type="submit"
                  form="user-model-form"
                  disabled={loading || savingModel}
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm disabled:opacity-50"
                >
                  {savingModel ? '保存中...' : editingId ? '保存修改' : '保存并启用'}
                </button>
              ) : (
                <button
                  type="submit"
                  form="sys-settings-form"
                  disabled={loading || savingSys}
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm disabled:opacity-50"
                >
                  {savingSys ? '保存中...' : '保存全局配置'}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
