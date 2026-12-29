/**
 * seedlingService — 森之灵 CLI 服务层（任务轮询与参数传递）测试
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const coreMocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  convertFileSrc: vi.fn((path: string) => `asset://${path}`),
}));

vi.mock('@tauri-apps/api/core', () => coreMocks);

import { useAppStore } from '../../src/store/useAppStore';
import {
  createSeedlingVideoTask,
  fetchSeedlingCliStatus,
  fetchSeedlingModels,
  waitSeedlingTask,
} from '../../src/services/seedlingService';

function setSeedlingDurationCapabilities(options?: {
  selectedMax?: number;
  catalogMax?: number;
}): void {
  const model = (maxDuration: number) => ({
    id: 'quality2.5',
    name: '高质量模型 2.5',
    category: 'video' as const,
    provider: 'seedling',
    videoCapability: { minDuration: 4, maxDuration, supportsAudio: true },
  });
  useAppStore.setState((state) => ({
    config: {
      ...state.config,
      providers: {
        ...state.config.providers,
        seedling: {
          name: '森之灵',
          apiKey: '',
          ...(options?.selectedMax === undefined ? {} : { selectedModels: [model(options.selectedMax)] }),
          ...(options?.catalogMax === undefined ? {} : { catalogModels: [model(options.catalogMax)] }),
        },
      },
    },
  }));
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true);
  coreMocks.invoke.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createSeedlingVideoTask', () => {
  it('仅传入任务参数，不接收应用侧 API Token', async () => {
    // 即使旧版配置中残留 apiKey，新版服务也不读取或传给 CLI 命令。
    useAppStore.setState({
      config: {
        ...useAppStore.getState().config,
        providers: { ...useAppStore.getState().config.providers, seedling: { name: 'seedling', apiKey: 'legacy-inert-token' } },
      },
    });
    coreMocks.invoke.mockResolvedValue({ taskId: 20001 });

    const result = await createSeedlingVideoTask({
      prompt: '黄昏下的城市',
      model: 'quality',
      duration: 8,
      resolution: '720p',
      ratio: '16:9',
      audio: true,
    });

    expect(result).toEqual({ taskId: 20001 });
    expect(coreMocks.invoke).toHaveBeenCalledWith('seedling_task_create', {
      params: {
        prompt: '黄昏下的城市',
        model: 'quality',
        duration: 8,
        resolution: '720p',
        ratio: '16:9',
        audio: true,
      },
    });
  });

  it('按所选模型目录能力放行 30 秒并原样提交', async () => {
    setSeedlingDurationCapabilities({ selectedMax: 30, catalogMax: 30 });
    coreMocks.invoke.mockResolvedValue({ taskId: 20002 });

    await createSeedlingVideoTask({
      prompt: '长镜头城市延时',
      model: 'seedling/quality2.5',
      duration: 30,
      resolution: '720p',
      ratio: '16:9',
    });

    expect(coreMocks.invoke).toHaveBeenCalledWith('seedling_task_create', {
      params: expect.objectContaining({
        model: 'seedling/quality2.5',
        duration: 30,
      }),
    });
  });

  it('已选快照仍是 15 秒时，完整目录的 30 秒声明仍放行', async () => {
    setSeedlingDurationCapabilities({ selectedMax: 15, catalogMax: 30 });
    coreMocks.invoke.mockResolvedValue({ taskId: 20003 });

    await createSeedlingVideoTask({
      prompt: '长镜头城市延时',
      model: 'quality2.5',
      duration: 30,
    });

    expect(coreMocks.invoke).toHaveBeenCalledWith('seedling_task_create', {
      params: expect.objectContaining({ duration: 30 }),
    });
  });

  it('超过所选模型上限时在调用 CLI 前明确报错，不静默改成 15 秒', async () => {
    setSeedlingDurationCapabilities({ selectedMax: 15, catalogMax: 15 });

    await expect(createSeedlingVideoTask({
      prompt: '长镜头城市延时',
      model: 'quality2.5',
      duration: 30,
    })).rejects.toThrow('模型 quality2.5 视频时长需在 4~15 秒之间，当前请求 30 秒');
    expect(coreMocks.invoke).not.toHaveBeenCalled();
  });

  it('目录未知该模型时只校验通用安全范围，长时长仍交给 CLI 校验', async () => {
    coreMocks.invoke.mockResolvedValue({ taskId: 20004 });

    await createSeedlingVideoTask({
      prompt: '长镜头城市延时',
      model: 'unknown-model',
      duration: 30,
    });

    expect(coreMocks.invoke).toHaveBeenCalledWith('seedling_task_create', {
      params: expect.objectContaining({ duration: 30 }),
    });
  });

  it('超过应用安全上限或非整数时长时在提交前报错', async () => {
    await expect(createSeedlingVideoTask({
      prompt: '超长视频',
      model: 'unknown-model',
      duration: 3601,
    })).rejects.toThrow('4~3600');
    await expect(createSeedlingVideoTask({
      prompt: '小数时长',
      model: 'unknown-model',
      duration: 20.5,
    })).rejects.toThrow('整数秒');
    expect(coreMocks.invoke).not.toHaveBeenCalled();
  });
});

describe('fetchSeedlingCliStatus', () => {
  it('透传 CLI 探测结果', async () => {
    coreMocks.invoke.mockResolvedValue({
      found: true,
      source: 'system',
      version: '0.0.4',
      auth: { loggedIn: true, username: '测试用户', endpoint: 'https://seedling.p.ykss.com.cn' },
      error: null,
    });
    const status = await fetchSeedlingCliStatus();
    expect(status.found).toBe(true);
    expect(status.auth?.username).toBe('测试用户');
  });
});

describe('fetchSeedlingCliStatus', () => {
  it('查询登录态时不附带应用侧 API Token', async () => {
    useAppStore.setState((state) => ({
      config: {
        ...state.config,
        providers: { ...state.config.providers, seedling: { name: '森之灵', apiKey: 'legacy-inert-token' } },
      },
    }));
    coreMocks.invoke.mockResolvedValue({ found: true, source: 'system', version: '0.0.4', auth: { loggedIn: true } });
    await fetchSeedlingCliStatus();
    expect(coreMocks.invoke).toHaveBeenCalledWith('seedling_cli_status', {});
  });
});

describe('fetchSeedlingModels', () => {
  it('拉取模型目录时不附带应用侧 API Token', async () => {
    useAppStore.setState((state) => ({
      config: {
        ...state.config,
        providers: { ...state.config.providers, seedling: { name: '森之灵', apiKey: 'legacy-inert-token' } },
      },
    }));
    coreMocks.invoke.mockResolvedValue({ models: [], statuses: [] });
    await fetchSeedlingModels();
    expect(coreMocks.invoke).toHaveBeenCalledWith('seedling_models', {});
  });
});

describe('waitSeedlingTask', () => {
  it('轮询直到 succeeded 并返回任务详情', async () => {
    vi.useFakeTimers();
    try {
      const responses = [
        { taskId: 30001, status: 'queued', videoUrl: null },
        { taskId: 30001, status: 'running', videoUrl: null },
        { taskId: 30001, status: 'succeeded', videoUrl: 'https://cdn.example/out.mp4' },
      ];
      coreMocks.invoke
        .mockResolvedValueOnce(responses[0])
        .mockResolvedValueOnce(responses[1])
        .mockResolvedValueOnce(responses[2]);

      const promise = waitSeedlingTask(30001);
      // 第一次调用立即执行；之后每次间隔 3000ms
      await vi.advanceTimersByTimeAsync(3000);
      await vi.advanceTimersByTimeAsync(3000);
      const task = await promise;
      expect(task.status).toBe('succeeded');
      expect(task.videoUrl).toBe('https://cdn.example/out.mp4');
      expect(coreMocks.invoke).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('failed 状态抛出错误信息', async () => {
    coreMocks.invoke.mockResolvedValue({
      taskId: 30002,
      status: 'failed',
      videoUrl: null,
      errorMessage: '输出视频违规',
    });
    await expect(waitSeedlingTask(30002)).rejects.toThrow('输出视频违规');
  });

  it('cancelled 状态抛出取消提示', async () => {
    coreMocks.invoke.mockResolvedValue({
      taskId: 30003,
      status: 'cancelled',
      videoUrl: null,
    });
    await expect(waitSeedlingTask(30003)).rejects.toThrow(/cancelled/);
  });
});
