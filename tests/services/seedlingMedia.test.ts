/**
 * seedlingMedia — Seedling 视频 Provider Adapter 参数映射测试
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VideoGenerationReferenceInput } from '../../src/types/aiTypes';
import type { VideoProviderRequest } from '../../src/services/ai/mediaProviderRegistry';
import { useAppStore } from '../../src/store/useAppStore';

const seedlingMocks = vi.hoisted(() => ({
  createSeedlingVideoTask: vi.fn(),
  waitSeedlingTask: vi.fn(),
  toSeedlingDisplayUrl: vi.fn((url: string) => url),
  uploadSeedlingResource: vi.fn(),
  resolveSeedlingAudioDefault: vi.fn(() => false),
}));

const uploadMocks = vi.hoisted(() => ({
  resolveMediaReferenceUrl: vi.fn(),
  uploadToRemote: vi.fn(),
}));

vi.mock('../../src/services/seedlingService', () => ({
  ...seedlingMocks,
  SEEDLING_MIN_VIDEO_DURATION: 4,
}));
vi.mock('../../src/services/uploadService', () => uploadMocks);

import { seedlingMediaProviderAdapter } from '../../src/services/ai/providers/seedlingMedia';

function buildRequest(overrides?: {
  prompt?: string;
  seedanceDuration?: number;
  seedanceResolution?: string;
  seedanceRatio?: string;
  generateAudio?: boolean;
  references?: VideoGenerationReferenceInput['references'];
  imageUrls?: string[];
  videoUrls?: string[];
}): VideoProviderRequest {
  return {
    params: {
      prompt: '测试视频',
      model: 'seedling/quality',
      provider: 'seedling',
      seedanceDuration: overrides?.seedanceDuration ?? 5,
      seedanceResolution: overrides?.seedanceResolution ?? '720p',
      seedanceRatio: overrides?.seedanceRatio ?? '16:9',
      // 省略时为 undefined：模拟「节点没有显式选择配乐」，由适配器按模型能力兜底。
      generateAudio: overrides?.generateAudio,
    },
    prompt: overrides?.prompt ?? '测试视频',
    resolveReferenceInput: async () => ({
      prompt: '测试视频',
      imageUrls: overrides?.imageUrls ?? [],
      videoUrls: overrides?.videoUrls ?? [],
      audioUrls: [],
      operation: 'text-to-video',
      references: overrides?.references,
    }),
  };
}

beforeEach(() => {
  // 认证预检只接受 CLI 登录态，旧版遗留 API Key 不再作为认证方式。
  useAppStore.setState({
    config: {
      ...useAppStore.getInitialState().config,
      seedlingAuth: { loggedIn: true },
    },
  });
  seedlingMocks.createSeedlingVideoTask.mockReset();
  seedlingMocks.waitSeedlingTask.mockReset();
  seedlingMocks.uploadSeedlingResource.mockReset();
  // 默认「目录里没有该模型」→ 不传 --audio；需要开启的用例单独 mockReturnValue(true)。
  seedlingMocks.resolveSeedlingAudioDefault.mockReset();
  seedlingMocks.resolveSeedlingAudioDefault.mockReturnValue(false);
  uploadMocks.resolveMediaReferenceUrl.mockReset();
  uploadMocks.uploadToRemote.mockReset();
  seedlingMocks.createSeedlingVideoTask.mockResolvedValue({ taskId: 10001 });
  seedlingMocks.waitSeedlingTask.mockResolvedValue({
    taskId: 10001,
    status: 'succeeded',
    videoUrl: 'https://cdn.example/seedling-video.mp4',
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('seedlingMediaProviderAdapter.generateVideo', () => {
  it('提交文本生成任务并返回视频地址', async () => {
    const url = await seedlingMediaProviderAdapter.generateVideo!(buildRequest());
    expect(url).toEqual({ url: 'https://cdn.example/seedling-video.mp4' });
    expect(seedlingMocks.createSeedlingVideoTask).toHaveBeenCalledWith({
      prompt: '测试视频',
      model: 'quality',
      duration: 5,
      resolution: '720p',
      ratio: '16:9',
      audio: false,
      resources: [],
    });
    expect(seedlingMocks.waitSeedlingTask).toHaveBeenCalledWith(10001, undefined);
  });

  it('即使旧配置残留 API Key，CLI 未登录时也拒绝生成', async () => {
    useAppStore.setState((state) => ({
      config: {
        ...state.config,
        seedlingAuth: { loggedIn: false },
        providers: {
          ...state.config.providers,
          seedling: { name: '森之灵', apiKey: 'legacy-inert-token' },
        },
      },
    }));
    await expect(seedlingMediaProviderAdapter.generateVideo!(buildRequest()))
      .rejects.toThrow('CLI 未登录');
    expect(seedlingMocks.createSeedlingVideoTask).not.toHaveBeenCalled();
  });

  it('节点未显式选择配乐时按模型能力兜底开启（CLI --audio 默认 false）', async () => {
    seedlingMocks.resolveSeedlingAudioDefault.mockReturnValue(true);
    await seedlingMediaProviderAdapter.generateVideo!(buildRequest());
    expect(seedlingMocks.resolveSeedlingAudioDefault).toHaveBeenCalledWith('quality');
    expect(seedlingMocks.createSeedlingVideoTask).toHaveBeenCalledWith(
      expect.objectContaining({ audio: true }),
    );
  });

  it('节点显式关闭配乐时不开启（能力再支持也以用户选择为准）', async () => {
    seedlingMocks.resolveSeedlingAudioDefault.mockReturnValue(true);
    await seedlingMediaProviderAdapter.generateVideo!(buildRequest({ generateAudio: false }));
    expect(seedlingMocks.createSeedlingVideoTask).toHaveBeenCalledWith(
      expect.objectContaining({ audio: false }),
    );
  });

  it('目录缺能力声明（模型未在目录中）时保持 CLI 默认，不传 --audio', async () => {
    seedlingMocks.resolveSeedlingAudioDefault.mockReturnValue(false);
    await seedlingMediaProviderAdapter.generateVideo!(buildRequest());
    expect(seedlingMocks.createSeedlingVideoTask).toHaveBeenCalledWith(
      expect.objectContaining({ audio: false }),
    );
  });

  it('时长低于 4 秒时保留原下限钳制，避免既有短视频请求失效', async () => {
    await seedlingMediaProviderAdapter.generateVideo!(
      buildRequest({ seedanceDuration: 2 }),
    );
    expect(seedlingMocks.createSeedlingVideoTask).toHaveBeenCalledWith(
      expect.objectContaining({ duration: 4 }),
    );
  });

  it('20 / 30 秒长视频原样透传，不再静默钳制到 15 秒', async () => {
    for (const duration of [20, 30]) {
      await seedlingMediaProviderAdapter.generateVideo!(
        buildRequest({ seedanceDuration: duration }),
      );
      expect(seedlingMocks.createSeedlingVideoTask).toHaveBeenCalledWith(
        expect.objectContaining({ duration }),
      );
    }
  });

  it('显式首尾帧按 首帧 → 参考 → 尾帧 排序传入 resources', async () => {
    const references = [
      { kind: 'image' as const, url: 'https://cdn.example/mid.png', role: 'reference' as const, origin: 'connection' as const },
      { kind: 'image' as const, url: 'https://cdn.example/last.png', role: 'last_frame' as const, origin: 'connection' as const },
      { kind: 'image' as const, url: 'https://cdn.example/first.png', role: 'first_frame' as const, origin: 'connection' as const },
    ];
    await seedlingMediaProviderAdapter.generateVideo!(
      buildRequest({ references, imageUrls: [] }),
    );
    expect(seedlingMocks.createSeedlingVideoTask).toHaveBeenCalledWith(
      expect.objectContaining({
        resources: [
          'https://cdn.example/first.png',
          'https://cdn.example/mid.png',
          'https://cdn.example/last.png',
        ],
      }),
    );
  });

  it('本地路径与 asset.localhost 资产均先上传为 https URL（CLI 只接受 https）', async () => {
    seedlingMocks.uploadSeedlingResource.mockImplementation(async (p: string) => ({
      url: `https://cdn.seedling.com/uploads/${encodeURIComponent(p)}`,
    }));
    await seedlingMediaProviderAdapter.generateVideo!(
      buildRequest({
        imageUrls: [
          'C:\\project\\frames\\a.png',
          'http://asset.localhost/C%3A%2Fproject%2Fframes%2Fb.png',
        ],
      }),
    );
    expect(seedlingMocks.uploadSeedlingResource).toHaveBeenCalledWith('C:\\project\\frames\\a.png');
    expect(seedlingMocks.uploadSeedlingResource).toHaveBeenCalledWith('C:\\project\\frames\\b.png');
    expect(seedlingMocks.createSeedlingVideoTask).toHaveBeenCalledWith(
      expect.objectContaining({
        resources: [
          'https://cdn.seedling.com/uploads/C%3A%5Cproject%5Cframes%5Ca.png',
          'https://cdn.seedling.com/uploads/C%3A%5Cproject%5Cframes%5Cb.png',
        ],
      }),
    );
    expect(uploadMocks.resolveMediaReferenceUrl).not.toHaveBeenCalled();
  });

  it('asset.localhost 视频参考解码本地路径后上传为 https', async () => {
    seedlingMocks.uploadSeedlingResource.mockResolvedValue({
      url: 'https://cdn.seedling.com/uploads/video.mp4',
    });
    await seedlingMediaProviderAdapter.generateVideo!(
      buildRequest({
        videoUrls: ['http://asset.localhost/C%3A%2Fproject%2Fvideo%2F%E5%B7%A6%E5%8F%B3%E6%8A%89%E6%8B%A9.mp4'],
      }),
    );
    expect(seedlingMocks.uploadSeedlingResource).toHaveBeenCalledWith(
      'C:\\project\\video\\左右抉择.mp4',
    );
    expect(seedlingMocks.createSeedlingVideoTask).toHaveBeenCalledWith(
      expect.objectContaining({
        resources: ['https://cdn.seedling.com/uploads/video.mp4'],
      }),
    );
  });

  it('本地素材上传失败时给出明确错误', async () => {
    seedlingMocks.uploadSeedlingResource.mockRejectedValue(new Error('上传 400: invalid file'));
    await expect(
      seedlingMediaProviderAdapter.generateVideo!(
        buildRequest({ imageUrls: ['C:\\project\\frames\\a.png'] }),
      ),
    ).rejects.toThrow('森之灵素材上传失败：上传 400: invalid file');
  });

  it('http 远程参考图经图床转 https 后传入（CLI 只接受 https）', async () => {
    uploadMocks.uploadToRemote.mockResolvedValue('https://cdn.example/http-converted.png');
    await seedlingMediaProviderAdapter.generateVideo!(
      buildRequest({ imageUrls: ['http://example.com/ref.png'] }),
    );
    expect(uploadMocks.uploadToRemote).toHaveBeenCalledWith('http://example.com/ref.png');
    expect(seedlingMocks.createSeedlingVideoTask).toHaveBeenCalledWith(
      expect.objectContaining({
        resources: ['https://cdn.example/http-converted.png'],
      }),
    );
  });

  it('asset.localhost 解码失败（无本地路径）时回退通用图床', async () => {
    // 输入不带 marker（asset.localhost/）→ decodeAssetLocalPath 返回 undefined
    // → 走 resolveMediaReferenceUrl 兜底。Mock 返回 undefined → toCliResource 也返回
    // undefined → 资源被丢弃，调用照常成功（无 resources 时 CLI 会用 prompt 直接生成）。
    const url = await seedlingMediaProviderAdapter.generateVideo!(
      buildRequest({ imageUrls: ['asset.localhost-only/no-path'] }),
    );
    expect(url).toEqual({ url: 'https://cdn.example/seedling-video.mp4' });
    expect(uploadMocks.resolveMediaReferenceUrl).toHaveBeenCalled();
  });

  it('任务失败时抛出服务端错误信息', async () => {
    seedlingMocks.waitSeedlingTask.mockRejectedValue(
      new Error('任务失败: OutputVideoSensitiveContentDetected'),
    );
    await expect(
      seedlingMediaProviderAdapter.generateVideo!(buildRequest()),
    ).rejects.toThrow('OutputVideoSensitiveContentDetected');
  });

  it('任务成功但无视频地址时报错', async () => {
    seedlingMocks.waitSeedlingTask.mockResolvedValue({
      taskId: 10001,
      status: 'succeeded',
      videoUrl: null,
      errorMessage: '未生成产物',
    });
    await expect(
      seedlingMediaProviderAdapter.generateVideo!(buildRequest()),
    ).rejects.toThrow('未生成产物');
  });
});
