/**
 * GitHub Webhook 处理器
 *
 * 处理 GitHub webhook events:
 * - check_run: CI 失败检测
 * - pull_request_review: Review 评论处理
 * - pull_request_review_comment: Review 评论处理
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import crypto from "node:crypto";
import type { PluginLogger } from "../../../../workspace/source/openclaw/src/plugins/types.js";
import type { StateManager, PRState, PRStatus } from "./state.js";
import { GitHubClient } from "./github.js";
import { FixDispatcher, type FixTask } from "./fix-dispatcher.js";
import { ReviewHandler, type ReviewTask } from "./review-handler.js";

export type WebhookHandlerDeps = {
  stateManager: StateManager;
  webhookSecret?: string;
  githubToken?: string;
  log: PluginLogger;
  /** Subagent runtime for spawning fix agents */
  subagentRuntime?: {
    run: (params: {
      sessionKey: string;
      message: string;
      provider?: string;
      model?: string;
      extraSystemPrompt?: string;
      lane?: string;
      deliver?: boolean;
      idempotencyKey?: string;
    }) => Promise<{ runId: string }>;
    waitForRun: (params: {
      runId: string;
      timeoutMs?: number;
    }) => Promise<{ status: string; error?: string }>;
  };
};

/**
 * GitHub webhook event types we handle
 */
type GitHubWebhookEvent = {
  action: string;
  check_run?: {
    id: number;
    name: string;
    status: "queued" | "in_progress" | "completed";
    conclusion?: "success" | "failure" | "neutral" | "cancelled" | "timed_out" | "action_required";
    output?: {
      title?: string;
      summary?: string;
      text?: string;
    };
    pull_requests?: Array<{
      number: number;
      base: { repo: { full_name: string } };
    }>;
    head_sha?: string;
  };
  pull_request_review?: {
    id: number;
    state: "approved" | "changes_requested" | "commented";
    body?: string;
    pull_request: {
      number: number;
      base: { repo: { full_name: string }; ref: string; sha: string };
      head: { ref: string; sha: string };
    };
    user: { login: string };
    commit_id?: string;
  };
  review?: {
    id: number;
    body?: string;
    state: string;
  };
  comment?: {
    id: number;
    body: string;
    path?: string;
    line?: number;
    user: { login: string };
    position?: number | null;
  };
  pull_request?: {
    number: number;
    base: { repo: { full_name: string }; ref: string; sha: string };
    head: { ref: string; sha: string };
  };
  repository: {
    full_name: string;
  };
};

/**
 * 验证 GitHub webhook 签名
 */
function verifySignature(
  payload: string,
  signature: string | undefined,
  secret: string,
): boolean {
  if (!signature) return false;

  const [algo, hash] = signature.split("=");
  if (algo !== "sha256" || !hash) return false;

  const expected = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  return crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(expected));
}

/**
 * 读取 request body
 */
async function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const maxSize = 10 * 1024 * 1024; // 10MB limit

    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxSize) {
        req.destroy(new Error("Payload too large"));
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf-8"));
    });

    req.on("error", reject);
  });
}

/**
 * 创建 webhook 处理器
 */
export function createWebhookHandler(deps: WebhookHandlerDeps) {
  const { stateManager, webhookSecret, log } = deps;

  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    try {
      // 只处理 POST 请求
      if (req.method !== "POST") {
        res.statusCode = 405;
        res.end("Method Not Allowed");
        return true;
      }

      // 读取 body
      const body = await readBody(req);

      // 验证签名（如果配置了 secret）
      if (webhookSecret) {
        const signature = req.headers["x-hub-signature-256"] as string | undefined;
        if (!verifySignature(body, signature, webhookSecret)) {
          log.warn("[github-pr-auto-fix] Webhook 签名验证失败");
          res.statusCode = 401;
          res.end("Unauthorized");
          return true;
        }
      }

      // 解析事件
      const event = JSON.parse(body) as GitHubWebhookEvent;
      const eventType = req.headers["x-github-event"] as string;
      const action = event.action;

      log.info(`[github-pr-auto-fix] 收到 webhook: ${eventType}.${action}`);

      // 处理不同事件类型
      let handled = false;
      switch (eventType) {
        case "check_run":
          handled = await handleCheckRun(event, deps);
          break;
        case "pull_request_review":
          handled = await handlePullRequestReview(event, deps);
          break;
        case "pull_request_review_comment":
          handled = await handlePullRequestReviewComment(event, deps);
          break;
        default:
          log.debug(`[github-pr-auto-fix] 忽略事件类型: ${eventType}`);
      }

      res.statusCode = 200;
      res.end(JSON.stringify({ received: true, handled }));
      return true;
    } catch (err) {
      log.error(`[github-pr-auto-fix] Webhook 处理错误: ${err}`);
      res.statusCode = 500;
      res.end("Internal Server Error");
      return true;
    }
  };
}

/**
 * 处理 check_run 事件
 */
async function handleCheckRun(
  event: GitHubWebhookEvent,
  deps: WebhookHandlerDeps,
): Promise<boolean> {
  const { stateManager, log, githubToken, subagentRuntime } = deps;
  const checkRun = event.check_run;

  if (!checkRun) return false;

  // 只处理完成的、失败的 check_run
  if (checkRun.status !== "completed" || checkRun.conclusion !== "failure") {
    return false;
  }

  // 检查是否有关联的 PR
  const pullRequests = checkRun.pull_requests || [];
  if (pullRequests.length === 0) {
    log.debug("[github-pr-auto-fix] check_run 没有关联的 PR");
    return false;
  }

  // 处理每个关联的 PR
  for (const pr of pullRequests) {
    const repoFullName = pr.base.repo.full_name;
    const prNumber = pr.number;
    const prKey = `${repoFullName}/${prNumber}`;

    // 检查幂等性：是否已经处理过
    const existingState = await stateManager.getState(prKey);
    if (existingState && existingState.status !== "pending") {
      log.info(`[github-pr-auto-fix] PR ${prKey} 已处理，跳过 (状态: ${existingState.status})`);
      continue;
    }

    // 创建处理状态
    const state: PRState = {
      prKey,
      repo: repoFullName,
      prNumber,
      status: "pending" as PRStatus,
      trigger: "check_run",
      triggerData: {
        checkRunId: checkRun.id,
        checkRunName: checkRun.name,
        conclusion: checkRun.conclusion,
        output: checkRun.output,
        headSha: checkRun.head_sha,
      },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    await stateManager.saveState(prKey, state);
    log.info(`[github-pr-auto-fix] PR ${prKey} 已加入待处理队列 (CI 失败: ${checkRun.name})`);

    // 触发自动修复流程
    await triggerAutoFix(prKey, deps, checkRun);
  }

  return true;
}

/**
 * 触发自动修复
 */
async function triggerAutoFix(
  prKey: string,
  deps: WebhookHandlerDeps,
  checkRun: NonNullable<GitHubWebhookEvent["check_run"]>,
): Promise<void> {
  const { stateManager, log, githubToken, subagentRuntime } = deps;

  if (!githubToken) {
    log.warn("[github-pr-auto-fix] 未配置 GitHub Token，跳过自动修复");
    return;
  }

  // 获取状态
  const state = await stateManager.getState(prKey);
  if (!state) {
    log.error(`[github-pr-auto-fix] 找不到 PR ${prKey} 的状态`);
    return;
  }

  // 解析仓库信息
  const [owner, repo] = state.repo.split("/");
  const headSha = (state.triggerData.headSha as string) || "";

  // 创建 GitHub 客户端
  const githubClient = new GitHubClient({
    token: githubToken,
  });

  // 创建修复派发器
  const dispatcher = new FixDispatcher({
    stateManager,
    githubClient,
    log,
    githubToken,
    subagentRuntime,
  });

  // 创建修复任务
  const task: FixTask = {
    prKey,
    repo: state.repo,
    prNumber: state.prNumber,
    headSha,
    checkRunId: checkRun.id,
    checkRunName: checkRun.name,
    triggerData: state.triggerData,
  };

  // 执行修复
  try {
    const result = await dispatcher.dispatchFix(task);
    if (result.success) {
      log.info(`[github-pr-auto-fix] PR ${prKey} 修复完成`);
    } else {
      log.error(`[github-pr-auto-fix] PR ${prKey} 修复失败: ${result.error}`);
    }
  } catch (err) {
    log.error(`[github-pr-auto-fix] PR ${prKey} 修复异常: ${err}`);
  }
}

/**
 * 处理 pull_request_review 事件
 */
async function handlePullRequestReview(
  event: GitHubWebhookEvent,
  deps: WebhookHandlerDeps,
): Promise<boolean> {
  const { stateManager, log } = deps;
  const review = event.pull_request_review;
  const pullRequest = event.pull_request;

  if (!review || !pullRequest) return false;

  // 只处理需要修改的 review
  if (review.state !== "changes_requested") {
    log.debug(`[github-pr-auto-fix] Review 状态为 ${review.state}，跳过`);
    return false;
  }

  const repoFullName = pullRequest.base.repo.full_name;
  const prNumber = pullRequest.number;
  const prKey = `${repoFullName}/${prNumber}`;

  // 检查幂等性
  const existingState = await stateManager.getState(prKey);
  if (existingState && existingState.status !== "pending") {
    log.info(`[github-pr-auto-fix] PR ${prKey} 已处理，跳过 (状态: ${existingState.status})`);
    return false;
  }

  // 创建处理状态
  const state: PRState = {
    prKey,
    repo: repoFullName,
    prNumber,
    status: "pending",
    trigger: "pull_request_review",
    triggerData: {
      reviewId: review.id,
      reviewState: review.state,
      reviewBody: review.body,
      reviewer: review.user?.login,
      headSha: pullRequest.head.sha,
    },
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  await stateManager.saveState(prKey, state);
  log.info(`[github-pr-auto-fix] PR ${prKey} 已加入待处理队列 (Review: changes_requested)`);

  // 触发 Review 评论处理流程
  await triggerReviewFix(prKey, deps, review, pullRequest);

  return true;
}

/**
 * 处理 pull_request_review_comment 事件
 * 这是针对特定代码行的评论
 */
async function handlePullRequestReviewComment(
  event: GitHubWebhookEvent,
  deps: WebhookHandlerDeps,
): Promise<boolean> {
  const { stateManager, log } = deps;
  const comment = event.comment;
  const pullRequest = event.pull_request;

  if (!comment || !pullRequest) return false;

  // 只处理新创建的评论
  if (event.action !== "created") {
    log.debug(`[github-pr-auto-fix] Review comment action 为 ${event.action}，跳过`);
    return false;
  }

  // 跳过机器人评论
  const author = comment.user?.login;
  if (isBotComment(author)) {
    log.debug(`[github-pr-auto-fix] 跳过机器人评论: ${author}`);
    return false;
  }

  const repoFullName = pullRequest.base.repo.full_name;
  const prNumber = pullRequest.number;
  const prKey = `${repoFullName}/${prNumber}`;

  // 检查是否已经有处理中的任务
  const existingState = await stateManager.getState(prKey);
  if (existingState && existingState.status === "processing") {
    log.info(`[github-pr-auto-fix] PR ${prKey} 正在处理中，跳过`);
    return false;
  }

  // 创建处理状态
  const state: PRState = {
    prKey,
    repo: repoFullName,
    prNumber,
    status: "pending",
    trigger: "pull_request_review",
    triggerData: {
      commentId: comment.id,
      commentBody: comment.body,
      commentPath: comment.path,
      commentLine: comment.line,
      commenter: comment.user?.login,
      headSha: pullRequest.head.sha,
    },
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  await stateManager.saveState(prKey, state);
  log.info(
    `[github-pr-auto-fix] PR ${prKey} 收到 Review 评论: ${comment.path}:${comment.line}`,
  );

  // 触发 Review 评论处理流程
  await triggerReviewCommentFix(prKey, deps, comment, pullRequest);

  return true;
}

/**
 * 判断是否为机器人评论
 */
function isBotComment(author?: string): boolean {
  if (!author) return false;
  const botPatterns = [
    /\[bot\]$/i,
    /-bot$/i,
    /^bot-/i,
    /^renovate/i,
    /^dependabot/i,
    /^github-actions/i,
    /^codecov/i,
    /^claude/i,
    /^copilot/i,
  ];
  return botPatterns.some((pattern) => pattern.test(author));
}

/**
 * 触发 Review 修复流程
 */
async function triggerReviewFix(
  prKey: string,
  deps: WebhookHandlerDeps,
  review: NonNullable<GitHubWebhookEvent["pull_request_review"]>,
  pullRequest: NonNullable<GitHubWebhookEvent["pull_request"]>,
): Promise<void> {
  const { stateManager, log, githubToken, subagentRuntime } = deps;

  if (!githubToken) {
    log.warn("[github-pr-auto-fix] 未配置 GitHub Token，跳过 Review 处理");
    return;
  }

  // 获取状态
  const state = await stateManager.getState(prKey);
  if (!state) {
    log.error(`[github-pr-auto-fix] 找不到 PR ${prKey} 的状态`);
    return;
  }

  // 解析仓库信息
  const [owner, repo] = state.repo.split("/");
  const headSha = pullRequest.head.sha;

  // 创建 GitHub 客户端
  const githubClient = new GitHubClient({
    token: githubToken,
  });

  // 创建 Review 处理器
  const reviewHandler = new ReviewHandler({
    stateManager,
    githubClient,
    log,
    githubToken,
    subagentRuntime,
  });

  // 创建 Review 任务
  const task: ReviewTask = {
    prKey,
    repo: state.repo,
    prNumber: state.prNumber,
    headSha,
    reviewId: review.id,
    reviewState: review.state,
    reviewBody: review.body,
    reviewer: review.user?.login || "unknown",
  };

  // 执行 Review 处理
  try {
    const result = await reviewHandler.handleReview(task);
    if (result.success) {
      log.info(
        `[github-pr-auto-fix] PR ${prKey} Review 处理完成: ${result.processedComments} 条评论`,
      );
    } else {
      log.error(`[github-pr-auto-fix] PR ${prKey} Review 处理失败: ${result.error}`);
    }
  } catch (err) {
    log.error(`[github-pr-auto-fix] PR ${prKey} Review 处理异常: ${err}`);
  }
}

/**
 * 触发 Review Comment 修复流程
 */
async function triggerReviewCommentFix(
  prKey: string,
  deps: WebhookHandlerDeps,
  comment: NonNullable<GitHubWebhookEvent["comment"]>,
  pullRequest: NonNullable<GitHubWebhookEvent["pull_request"]>,
): Promise<void> {
  const { stateManager, log, githubToken, subagentRuntime } = deps;

  if (!githubToken) {
    log.warn("[github-pr-auto-fix] 未配置 GitHub Token，跳过 Review Comment 处理");
    return;
  }

  // 获取状态
  const state = await stateManager.getState(prKey);
  if (!state) {
    log.error(`[github-pr-auto-fix] 找不到 PR ${prKey} 的状态`);
    return;
  }

  // 解析仓库信息
  const [owner, repo] = state.repo.split("/");
  const headSha = pullRequest.head.sha;

  // 创建 GitHub 客户端
  const githubClient = new GitHubClient({
    token: githubToken,
  });

  // 创建 Review 处理器
  const reviewHandler = new ReviewHandler({
    stateManager,
    githubClient,
    log,
    githubToken,
    subagentRuntime,
  });

  // 获取所有 review comments 并创建任务
  try {
    // 创建 Review 任务（使用 0 作为 reviewId 表示处理所有评论）
    const task: ReviewTask = {
      prKey,
      repo: state.repo,
      prNumber: state.prNumber,
      headSha,
      reviewId: 0, // 表示处理所有评论
      reviewState: "commented",
      reviewer: comment.user?.login || "unknown",
    };

    const result = await reviewHandler.handleReview(task);
    if (result.success) {
      log.info(
        `[github-pr-auto-fix] PR ${prKey} Review Comment 处理完成: ${result.processedComments} 条评论`,
      );
    } else {
      log.error(
        `[github-pr-auto-fix] PR ${prKey} Review Comment 处理失败: ${result.error}`,
      );
    }
  } catch (err) {
    log.error(`[github-pr-auto-fix] PR ${prKey} Review Comment 处理异常: ${err}`);
  }
}
