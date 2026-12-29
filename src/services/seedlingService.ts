/**
 * seedlingService — 森之灵（Seedling）CLI 前端封装
 *
 * 通过 Rust 受控命令驱动 seedling 二进制：
 *   - 认证：仅使用 CLI 浏览器授权登录态；
 *   - 视频生成：task create → task get 轮询 → videoUrl / task download
 *   - 素材上传：resource upload（本地文件 → 在线 URL）
 *
 */
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { useAppStore } from '../store/useAppStore';
import { logAiRequest } from './ai/httpTransport';
import { pollTask } from './pollTask';
import type { VideoModelCapability } from '../types/aiTypes';

// ── 领域类型 ──

export interface SeedlingAuthStatus {
  loggedIn: boolean;
  username: string;
  endpoint: string;
  tokenPreview: string;
  tokenSource: string;
  message: string;
}

export interface SeedlingCliStatus {
  found: boolean;
  source: string;
  version?: string;
  auth?: SeedlingAuthStatus;
  error?: string;
}

export interface SeedlingAuthLoginRuntime {
  active: boolean;
  phase: string;
  message: string;
  error: string;
  verificationUrl: string;
  userCode: string;
  username: string;
}

export interface SeedlingModelInfo {
  id: string;
  name: string;
  description?: string;
  supportedResolutions?: string[];
  supportedRatios?: string[];
  supportsAudio?: boolean;
  supportsReferenceGeneration?: boolean | string[];
  supportsHeadToEnd?: boolean;
  /** 模型支持的最长时长（秒）；目录缺省时保守回退为 15 秒，实际以 `models list` 为准。 */
  maxDuration?: number;
  /** 参考素材上限（`models list` 的 maxReferenceCounts）。 */
  maxReferenceCounts?: {
    image?: number;
    video?: number;
    audio?: number;
  };
}

export interface SeedlingModelStatus {
  id: string;
  busyStatus: string;
}

export interface SeedlingTaskParams {
  model?: string;
  ratio?: string;
  duration?: number;
  generateAudio?: boolean;
  resolution?: string;
}

export interface SeedlingTaskDetail {
  taskId: number;
  status: string;
  fullPrompt?: string;
  params?: SeedlingTaskParams;
  videoUrl?: string | null;
  videoWidth?: number | null;
  videoHeight?: number | null;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export interface SeedlingCreateTaskInput {
  prompt: string;
  model?: string;
  duration?: number;
  resolution?: string;
  ratio?: string;
  audio?: boolean;
  resources?: string[];
}

/** CLI 通用时长下限（秒）；各模型真实上限来自目录的 `maxDuration`。 */
export const SEEDLING_MIN_VIDEO_DURATION = 4;
/** 应用侧安全时长上限（秒）；具体模型的可用上限由目录能力在提交前校验。 */
export const SEEDLING_MAX_VIDEO_DURATION = 3600;

function normalizeSeedlingModelId(modelId: string | undefined): string | undefined {
  const id = modelId?.trim().replace(/^seedling\//i, '').toLowerCase();
  return id || undefined;
}

/**
 * 该模型的配乐能力（目录 `models list` → `supportsAudio`）。
 *
 * 森之灵 CLI 的 `task create` 只在显式传入 `--audio` 时才生成 AI 配乐（`--audio` 默认 false），
 * 所以「调用方没有显式选择」不能直接落到 false，否则画布与对话生成的视频一定无声。
 * 目录未拉取或模型不在目录时返回 false，保持 CLI 自身的默认行为。
 */
export function resolveSeedlingAudioDefault(modelId: string | undefined): boolean {
  const id = normalizeSeedlingModelId(modelId);
  if (!id) return false;
  const selectedModels = useAppStore.getState().config.providers?.seedling?.selectedModels;
  return selectedModels?.find((model) => normalizeSeedlingModelId(model.id) === id)
    ?.videoCapability?.supportsAudio === true;
}

/**
 * 所选模型的可用时长范围（目录 `models list` 的 `maxDuration`）。
 * 同时读取已勾选模型与完整目录：任一快照声明了更高上限即放行，避免旧快照误挡；
 * 两份快照都没有可用上限时返回 undefined，由调用方退回通用范围并交服务端校验。
 */
export function resolveSeedlingDurationRange(
  modelId: string | undefined,
): { minDuration: number; maxDuration: number } | undefined {
  const id = normalizeSeedlingModelId(modelId);
  if (!id) return undefined;
  const provider = useAppStore.getState().config.providers?.seedling;
  const capabilities = [
    provider?.selectedModels?.find(
      (model) => normalizeSeedlingModelId(model.id) === id && model.videoCapability,
    )?.videoCapability,
    provider?.catalogModels?.find(
      (model) => normalizeSeedlingModelId(model.id) === id && model.videoCapability,
    )?.videoCapability,
  ].filter((capability): capability is VideoModelCapability => Boolean(capability));
  // 已选快照与完整目录可能一新一旧：取已声明范围中较宽的一组，避免旧快照继续挡住长时长。
  const maxDurations = capabilities
    .map((capability) => capability.maxDuration)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0);
  if (maxDurations.length === 0) return undefined;
  const minDurations = capabilities
    .map((capability) => capability.minDuration)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  return {
    // 模型能力可能来自旧快照或手工配置：范围不得越过应用安全边界，最终仍由 CLI 校验模型上限。
    minDuration: Math.max(
      SEEDLING_MIN_VIDEO_DURATION,
      minDurations.length > 0 ? Math.min(...minDurations) : SEEDLING_MIN_VIDEO_DURATION,
    ),
    maxDuration: Math.min(SEEDLING_MAX_VIDEO_DURATION, Math.max(...maxDurations)),
  };
}

/** 提交前校验时长：不静默截断，超出所选模型能力时明确报错并阻止调用 CLI。 */
export function assertSeedlingVideoDuration(
  modelId: string | undefined,
  duration: number | undefined,
): void {
  if (duration === undefined) return;
  if (!Number.isInteger(duration)) {
    throw new Error('森之灵视频时长必须是整数秒');
  }
  const range = resolveSeedlingDurationRange(modelId);
  const min = range?.minDuration ?? SEEDLING_MIN_VIDEO_DURATION;
  const max = range?.maxDuration ?? SEEDLING_MAX_VIDEO_DURATION;
  if (duration < min || duration > max) {
    const modelLabel = modelId?.trim() ? `模型 ${modelId.trim()} ` : '森之灵';
    throw new Error(`${modelLabel}视频时长需在 ${min}~${max} 秒之间，当前请求 ${duration} 秒`);
  }
}

async function invokeTauri<T>(
  cmd: string,
  args?: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  try {
    if (signal?.aborted) throw new DOMException('请求已取消', 'AbortError');
    // 不记录 Seedling 的认证令牌或本机素材路径。
    logAiRequest(`tauri://${cmd}`, {
      method: 'INVOKE',
      headers: { 'Content-Type': 'application/json' },
      body: undefined,
    }, 'Seedling');
    const invokePromise = invoke<T>(cmd, args);
    if (!signal) return await invokePromise;
    return await new Promise<T>((resolve, reject) => {
      const handleAbort = () => {
        signal.removeEventListener('abort', handleAbort);
        reject(new DOMException('请求已取消', 'AbortError'));
      };
      signal.addEventListener('abort', handleAbort, { once: true });
      invokePromise.then(
        (result) => {
          signal.removeEventListener('abort', handleAbort);
          resolve(result);
        },
        (error) => {
          signal.removeEventListener('abort', handleAbort);
          reject(error);
        },
      );
    });
  } catch (e) {
    if (e instanceof Error) throw e;
    throw new Error(typeof e === 'string' ? e : JSON.stringify(e), { cause: e });
  }
}

// ── CLI / 认证 ──

/** 查询仅由 Seedling CLI 配置文件提供的登录态。 */
export async function fetchSeedlingCliStatus(): Promise<SeedlingCliStatus> {
  return invokeTauri<SeedlingCliStatus>('seedling_cli_status', {});
}

/**
 * 显式安装 / 更新应用内置 CLI（强制从官方 CDN 下载最新版到应用缓存目录）。
 * 返回安装后的 CLI 状态（含版本与认证信息）。
 */
export async function installSeedlingCli(): Promise<SeedlingCliStatus> {
  return invokeTauri<SeedlingCliStatus>('seedling_install_cli', {});
}

export async function startSeedlingAuthLogin(): Promise<SeedlingAuthLoginRuntime> {
  return invokeTauri<SeedlingAuthLoginRuntime>('seedling_auth_login_start', {});
}

export async function getSeedlingAuthLoginRuntime(): Promise<SeedlingAuthLoginRuntime> {
  return invokeTauri<SeedlingAuthLoginRuntime>('seedling_auth_login_runtime', {});
}

export async function cancelSeedlingAuthLogin(): Promise<SeedlingAuthLoginRuntime> {
  return invokeTauri<SeedlingAuthLoginRuntime>('seedling_auth_login_cancel', {});
}

export async function logoutSeedling(): Promise<SeedlingAuthLoginRuntime> {
  return invokeTauri<SeedlingAuthLoginRuntime>('seedling_auth_logout', {});
}

// ── 模型 ──

export async function fetchSeedlingModels(): Promise<{
  models: SeedlingModelInfo[];
  statuses: SeedlingModelStatus[];
}> {
  return invokeTauri<{ models: SeedlingModelInfo[]; statuses: SeedlingModelStatus[] }>(
    'seedling_models',
    {},
  );
}

// ── 任务 ──

export async function createSeedlingVideoTask(
  input: SeedlingCreateTaskInput,
): Promise<{ taskId: number }> {
  assertSeedlingVideoDuration(input.model, input.duration);
  return invokeTauri<{ taskId: number }>('seedling_task_create', {
    params: input,
  });
}

export async function fetchSeedlingTask(taskId: number): Promise<SeedlingTaskDetail> {
  return invokeTauri<SeedlingTaskDetail>('seedling_task_get', { taskId });
}

export async function listSeedlingTasks(options?: {
  status?: string;
  limit?: number;
  offset?: number;
}): Promise<{ tasks: SeedlingTaskDetail[]; total: number }> {
  return invokeTauri<{ tasks: SeedlingTaskDetail[]; total: number }>('seedling_task_list', {
    params: {
      status: options?.status ?? '',
      limit: options?.limit,
      offset: options?.offset,
    },
  });
}

export async function cancelSeedlingTask(taskId: number): Promise<unknown> {
  return invokeTauri('seedling_task_cancel', { taskId });
}

/**
 * 下载任务视频到本地（output 需为项目授权目录内的绝对路径，Rust 侧再做路径校验）。
 * 返回 CLI 文本输出（一般含保存路径）。
 */
export async function downloadSeedlingTask(taskId: number, output: string): Promise<string> {
  return invokeTauri<string>('seedling_task_download', {
    taskId,
    output,
  });
}

/** 上传本地素材文件，返回在线 URL（供 task create 的 resources 使用）。 */
export async function uploadSeedlingResource(filePath: string): Promise<{ url: string }> {
  return invokeTauri<{ url: string }>('seedling_resource_upload', {
    filePath,
  });
}

// ── 任务轮询 ──

export const SEEDLING_POLL_INTERVAL_MS = 3000;
export const SEEDLING_MAX_POLL_MS = 60 * 60 * 1000; // 1 小时上限（视频生成可能较久）

export const SEEDLING_TERMINAL_STATUSES = ['succeeded', 'failed', 'expired', 'cancelled'] as const;

/** 轮询任务直至终态，返回最终任务详情。 */
export async function waitSeedlingTask(
  taskId: number,
  signal?: AbortSignal,
): Promise<SeedlingTaskDetail> {
  return pollTask<SeedlingTaskDetail, SeedlingTaskDetail>({
    fetchState: () => fetchSeedlingTask(taskId),
    isComplete: (task) => task.status === 'succeeded' ? task : null,
    isFailed: (task) =>
      ['failed', 'expired', 'cancelled'].includes(task.status)
        ? (() => {
          const reason = task.errorMessage || task.errorCode || `Seedling 任务${task.status}`;
          // 提交失败是服务端瞬时拒单（无上游任务 ID），可直接重试；其余终态保留原文。
          const retryHint = task.errorCode === 'SubmitFailed'
            ? '；这是森之灵服务端瞬时拒单，请在该节点重新点生成重试' : '';
          return `森之灵任务 #${task.taskId} ${reason}${retryHint}`;
        })()
        : null,
    interval: SEEDLING_POLL_INTERVAL_MS,
    maxDuration: SEEDLING_MAX_POLL_MS,
    timeoutMsg: 'Seedling 生成超时，任务仍在后台运行，可稍后在任务中心查看',
    onFetchError: 'continue',
    signal,
  });
}

/** 将任务结果 URL 转为本地可展示的地址（本地路径用 convertFileSrc）。 */
export function toSeedlingDisplayUrl(url: string): string {
  return url.startsWith('http') ? url : convertFileSrc(url);
}
