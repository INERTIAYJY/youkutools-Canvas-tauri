/**
 * seedlingTools — 回归测试：森之灵时长能力声明与长时长透传。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const seedlingMocks = vi.hoisted(() => ({
  createSeedlingVideoTask: vi.fn(),
  fetchSeedlingModels: vi.fn(),
  fetchSeedlingTask: vi.fn(),
  resolveSeedlingAudioDefault: vi.fn(() => false),
  waitSeedlingTask: vi.fn(),
}));

vi.mock('../../../src/services/seedlingService', () => ({
  ...seedlingMocks,
  SEEDLING_MIN_VIDEO_DURATION: 4,
  SEEDLING_MAX_VIDEO_DURATION: 3600,
}));

import { useAppStore } from '../../../src/store/useAppStore';
import { validateAgentToolInput } from '../../../src/services/chat/agentToolSchemas';
import { registerSeedlingAgentTools } from '../../../src/services/chat/tools/seedlingTools';
import {
  clearAgentToolRegistryForTests,
  getAgentTool,
  type AgentToolContext,
} from '../../../src/services/chat/toolRegistry';

const context: AgentToolContext = {
  taskId: 'task-seedling',
  projectId: 'project-1',
  conversationId: 'conversation-1',
  mode: 'autonomous',
  signal: new AbortController().signal,
};

beforeEach(() => {
  clearAgentToolRegistryForTests();
  useAppStore.setState(useAppStore.getInitialState(), true);
  useAppStore.setState({
    config: {
      ...useAppStore.getState().config,
      seedlingAuth: { loggedIn: true },
    },
  });
  seedlingMocks.createSeedlingVideoTask.mockReset();
  seedlingMocks.fetchSeedlingModels.mockReset();
  seedlingMocks.fetchSeedlingTask.mockReset();
  seedlingMocks.resolveSeedlingAudioDefault.mockReset();
  seedlingMocks.resolveSeedlingAudioDefault.mockReturnValue(false);
  seedlingMocks.waitSeedlingTask.mockReset();
  registerSeedlingAgentTools();
});

afterEach(() => {
  clearAgentToolRegistryForTests();
});

describe('seedling agent tools 时长能力', () => {
  it('create_video schema 允许模型长时长并拒绝超出应用安全范围的请求', () => {
    const tool = getAgentTool('seedling_create_video')!;
    expect(tool.description).toContain('不能超过所选模型的上限');
    expect(validateAgentToolInput(tool.inputSchema, {
      prompt: '城市延时',
      model: 'quality2.5',
      duration: 30,
    }).valid).toBe(true);
    expect(validateAgentToolInput(tool.inputSchema, {
      prompt: '城市延时',
      duration: 45,
    }).valid).toBe(true);
    expect(validateAgentToolInput(tool.inputSchema, {
      prompt: '城市延时',
      duration: 3601,
    }).valid).toBe(false);
    expect(validateAgentToolInput(tool.inputSchema, {
      prompt: '城市延时',
      duration: 20.5,
    }).valid).toBe(false);
  });

  it('list_models 把每个模型的时长上限展示给智能模型', async () => {
    seedlingMocks.fetchSeedlingModels.mockResolvedValue({
      models: [
        { id: 'quality', name: '高质量模型', maxDuration: 15 },
        { id: 'quality2.5', name: '高质量模型 2.5', maxDuration: 30 },
        { id: 'kling', name: 'Kling', maxDuration: 45 },
      ],
      statuses: [],
    });

    const result = await getAgentTool('seedling_list_models')!.execute(context, {});

    expect(result.status).toBe('success');
    expect(result.modelContent).toContain('高质量模型（quality）：默认分辨率，时长 4~15 秒');
    expect(result.modelContent).toContain('高质量模型 2.5（quality2.5）：默认分辨率，时长 4~30 秒');
    expect(result.modelContent).toContain('Kling（kling）：默认分辨率，时长 4~45 秒');
  });

  it('智能模型要求 30 秒时原样提交并等待长视频任务', async () => {
    seedlingMocks.createSeedlingVideoTask.mockResolvedValue({ taskId: 5001 });
    seedlingMocks.waitSeedlingTask.mockResolvedValue({
      taskId: 5001,
      status: 'succeeded',
      videoUrl: 'https://cdn.example/30s.mp4',
    });

    const result = await getAgentTool('seedling_create_video')!.execute(context, {
      prompt: '城市延时',
      model: 'quality2.5',
      duration: 30,
      resolution: '720p',
      ratio: '16:9',
    });

    expect(seedlingMocks.createSeedlingVideoTask).toHaveBeenCalledWith({
      prompt: '城市延时',
      model: 'quality2.5',
      duration: 30,
      resolution: '720p',
      ratio: '16:9',
      audio: false,
      resources: undefined,
    });
    expect(seedlingMocks.waitSeedlingTask).toHaveBeenCalledWith(5001, context.signal);
    expect(result).toMatchObject({
      status: 'success',
      summary: '森之灵视频任务 5001 已完成',
      modelContent: '森之灵视频生成完成（任务 5001）：https://cdn.example/30s.mp4',
    });
  });
});
