/**
 * Auto-fix PR Plugin for OpenClaw
 *
 * 自动修复 GitHub PR 的 CI 失败和 Review 评论
 *
 * 功能：
 * - 监听 GitHub webhook events (check_run, pull_request_review)
 * - 自动分析 CI 失败原因
 * - 自动修复 PR 问题
 * - 状态跟踪和幂等性保证
 */

import path from "node:path";
import type { OpenClawPluginApi } from "../../../workspace/source/openclaw/src/plugins/types.js";
import { createWebhookHandler } from "./webhook.js";
import { StateManager } from "./state.js";

const STATE_DIR = ".auto-fix-pr";

export default function register(api: OpenClawPluginApi) {
  const log = api.logger;
  const workspaceDir = api.config.workspaceDir || process.cwd();
  const stateDir = path.join(workspaceDir, STATE_DIR);

  // 获取插件配置
  const pluginConfig = api.pluginConfig as Record<string, unknown> | undefined;
  const githubWebhookSecret = pluginConfig?.githubWebhookSecret as string | undefined;
  const githubToken = pluginConfig?.githubToken as string | undefined;

  // 初始化状态管理器
  const stateManager = new StateManager(stateDir);

  // 获取 subagent runtime
  const subagentRuntime = api.runtime?.subagent;

  // 注册 HTTP 路由处理 GitHub webhook
  const webhookHandler = createWebhookHandler({
    stateManager,
    webhookSecret: githubWebhookSecret,
    githubToken,
    log,
    subagentRuntime,
  });

  api.registerHttpRoute({
    path: "/github-pr-auto-fix/webhook",
    handler: webhookHandler,
    auth: "plugin", // 使用插件自身验证（GitHub webhook secret）
    match: "exact",
  });

  // 注册 gateway_start 钩子
  api.on("gateway_start", async () => {
    try {
      await stateManager.ensureDirs();
      log.info("[github-pr-auto-fix] Plugin 已加载，webhook 端点: /github-pr-auto-fix/webhook");
    } catch (err) {
      log.error(`[github-pr-auto-fix] 初始化失败: ${err}`);
    }
  });

  log.info("[github-pr-auto-fix] Plugin 注册完成");
}
