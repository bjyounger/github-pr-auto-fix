/**
 * 修复派发模块
 *
 * 负责派发 CC 修复任务并跟踪结果
 */

import type { PluginLogger } from "../../../../workspace/source/openclaw/src/plugins/types.js";
import type { StateManager, PRState } from "./state.js";
import type { GitHubClient } from "./github.js";
import {
  fetchCheckRunLog,
  type CheckRunInfo,
  type CILogFetchResult,
} from "./ci-log.js";
import {
  classifyError,
  formatErrorForDispatch,
  getPrimaryError,
  type ClassifiedError,
} from "./error-classifier.js";

export type FixDispatcherDeps = {
  stateManager: StateManager;
  githubClient: GitHubClient;
  log: PluginLogger;
  githubToken?: string;
  workspaceDir?: string;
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

export type FixResult = {
  success: boolean;
  prKey: string;
  error?: string;
  fixCommit?: string;
  errors?: ClassifiedError[];
  dispatchedRunId?: string;
};

export type FixTask = {
  prKey: string;
  repo: string;
  prNumber: number;
  headSha: string;
  checkRunId: number;
  checkRunName: string;
  triggerData: Record<string, unknown>;
};

/**
 * 修复派发器
 *
 * 负责协调整个修复流程：
 * 1. 获取 CI 日志
 * 2. 分析错误
 * 3. 派发修复任务
 * 4. 跟踪修复结果
 * 5. 更新 PR 状态
 */
export class FixDispatcher {
  private deps: FixDispatcherDeps;

  constructor(deps: FixDispatcherDeps) {
    this.deps = deps;
  }

  /**
   * 处理修复任务
   */
  async dispatchFix(task: FixTask): Promise<FixResult> {
    const { stateManager, githubClient, log } = this.deps;
    const { prKey, repo, prNumber, headSha, checkRunId, checkRunName } = task;

    log.info(`[github-pr-auto-fix] 开始处理 PR ${prKey} 的修复任务`);

    try {
      // 1. 更新状态为处理中
      await stateManager.markProcessing(prKey);

      // 2. 解析仓库信息
      const [owner, repoName] = repo.split("/");

      // 3. 获取 CI 日志
      log.info(`[github-pr-auto-fix] 获取 CI 日志: ${checkRunName}`);
      const logResult = await fetchCheckRunLog({
        owner,
        repo: repoName,
        checkRunId,
        checkRunName,
        headSha,
      });

      if (!logResult.success) {
        throw new Error(`Failed to fetch CI log: ${logResult.error}`);
      }

      // 4. 分析错误
      log.info(`[github-pr-auto-fix] 分析 CI 错误`);
      const errors = classifyError(logResult.log || "");
      const primaryError = getPrimaryError(errors);

      if (!primaryError) {
        // 没有识别到错误，标记为失败
        await stateManager.markFailed(prKey, "Could not identify any errors in CI log");
        return {
          success: false,
          prKey,
          error: "Could not identify any errors in CI log",
        };
      }

      log.info(
        `[github-pr-auto-fix] 识别到错误: ${primaryError.type} - ${primaryError.message}`,
      );

      // 5. 获取 PR 详情
      const prDetails = await githubClient.getPullRequest(owner, repoName, prNumber);

      // 6. 准备修复任务
      const fixPrompt = this.buildFixPrompt(
        primaryError,
        errors,
        prDetails,
        repo,
        prNumber,
      );

      // 7. 派发修复任务
      if (this.deps.subagentRuntime) {
        return await this.dispatchToSubagent(
          task,
          fixPrompt,
          errors,
          owner,
          repoName,
          prNumber,
          prDetails.head.ref,
        );
      } else {
        // 如果没有 subagent runtime，尝试直接评论
        return await this.postAnalysisComment(
          task,
          primaryError,
          errors,
          owner,
          repoName,
          prNumber,
        );
      }
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      log.error(`[github-pr-auto-fix] 修复任务失败: ${errorMessage}`);
      await stateManager.markFailed(prKey, errorMessage);
      return {
        success: false,
        prKey,
        error: errorMessage,
      };
    }
  }

  /**
   * 构建修复提示
   */
  private buildFixPrompt(
    primaryError: ClassifiedError,
    allErrors: ClassifiedError[],
    prDetails: {
      number: number;
      title: string;
      body: string;
      head: { ref: string; sha: string };
    },
    repo: string,
    prNumber: number,
  ): string {
    const lines: string[] = [];

    lines.push(`# Auto-fix Task for PR #${prNumber}`);
    lines.push("");
    lines.push(`## PR Information`);
    lines.push(`- **Repository:** ${repo}`);
    lines.push(`- **PR Number:** ${prNumber}`);
    lines.push(`- **PR Title:** ${prDetails.title}`);
    lines.push(`- **Branch:** ${prDetails.head.ref}`);
    lines.push("");

    lines.push(`## Primary Error`);
    lines.push(formatErrorForDispatch(primaryError));
    lines.push("");

    if (allErrors.length > 1) {
      lines.push(`## Additional Errors (${allErrors.length - 1} more)`);
      for (let i = 1; i < allErrors.length && i <= 3; i++) {
        lines.push(`${i}. ${allErrors[i].type}: ${allErrors[i].message}`);
      }
      lines.push("");
    }

    lines.push(`## Task`);
    lines.push(`Please analyze the error above and fix the issue in the repository.`);
    lines.push("");
    lines.push(`### Steps to follow:`);
    lines.push(`1. Clone or navigate to the repository: ${repo}`);
    lines.push(`2. Checkout the branch: ${prDetails.head.ref}`);
    lines.push(`3. Identify the root cause of the error`);
    lines.push(`4. Implement the fix`);
    lines.push(`5. Run relevant tests to verify the fix`);
    lines.push(`6. Commit and push the changes`);
    lines.push("");

    lines.push(`### Important Notes:`);
    lines.push(`- Focus on the primary error first`);
    lines.push(`- Make minimal changes to fix the issue`);
    lines.push(`- Ensure the fix doesn't break other functionality`);
    lines.push(`- Push changes to the same branch: ${prDetails.head.ref}`);
    lines.push("");

    return lines.join("\n");
  }

  /**
   * 派发到 subagent
   */
  private async dispatchToSubagent(
    task: FixTask,
    fixPrompt: string,
    errors: ClassifiedError[],
    owner: string,
    repoName: string,
    prNumber: number,
    branch: string,
  ): Promise<FixResult> {
    const { stateManager, log, subagentRuntime } = this.deps;
    const { prKey } = task;

    if (!subagentRuntime) {
      throw new Error("Subagent runtime not available");
    }

    const sessionKey = `auto-fix-${prKey.replace(/[\/\\]/g, "-")}-${Date.now()}`;

    try {
      log.info(`[github-pr-auto-fix] 派发修复任务到 subagent: ${sessionKey}`);

      // 派发任务
      const runResult = await subagentRuntime.run({
        sessionKey,
        message: fixPrompt,
        extraSystemPrompt: this.getSystemPrompt(),
        deliver: false,
        idempotencyKey: `fix-${prKey}-${task.headSha}`,
      });

      log.info(`[github-pr-auto-fix] Subagent 已启动: ${runResult.runId}`);

      // 等待结果（最长 30 分钟）
      const waitResult = await subagentRuntime.waitForRun({
        runId: runResult.runId,
        timeoutMs: 30 * 60 * 1000,
      });

      if (waitResult.status === "ok") {
        // 标记成功
        await stateManager.markSuccess(prKey);
        await this.postSuccessComment(owner, repoName, prNumber, errors);

        return {
          success: true,
          prKey,
          errors,
          dispatchedRunId: runResult.runId,
        };
      } else if (waitResult.status === "timeout") {
        // 超时
        await stateManager.markFailed(prKey, "Fix task timed out");
        await this.postTimeoutComment(owner, repoName, prNumber, errors);

        return {
          success: false,
          prKey,
          error: "Fix task timed out",
          errors,
          dispatchedRunId: runResult.runId,
        };
      } else {
        // 错误
        await stateManager.markFailed(prKey, waitResult.error || "Unknown error");
        await this.postErrorComment(
          owner,
          repoName,
          prNumber,
          errors,
          waitResult.error || "Unknown error",
        );

        return {
          success: false,
          prKey,
          error: waitResult.error,
          errors,
          dispatchedRunId: runResult.runId,
        };
      }
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      log.error(`[github-pr-auto-fix] Subagent 派发失败: ${errorMessage}`);
      await stateManager.markFailed(prKey, errorMessage);

      return {
        success: false,
        prKey,
        error: errorMessage,
        errors,
      };
    }
  }

  /**
   * 发布分析评论（当无法派发 subagent 时）
   */
  private async postAnalysisComment(
    task: FixTask,
    primaryError: ClassifiedError,
    errors: ClassifiedError[],
    owner: string,
    repoName: string,
    prNumber: number,
  ): Promise<FixResult> {
    const { stateManager, githubClient, log } = this.deps;
    const { prKey } = task;

    try {
      // 构建分析评论
      const comment = this.buildAnalysisComment(primaryError, errors);

      // 发布评论
      await githubClient.createPullRequestComment(owner, repoName, prNumber, comment);

      // 标记成功（虽然没有实际修复）
      await stateManager.markSuccess(prKey);

      log.info(`[github-pr-auto-fix] 已发布分析评论到 PR ${prKey}`);

      return {
        success: true,
        prKey,
        errors,
      };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      await stateManager.markFailed(prKey, errorMessage);

      return {
        success: false,
        prKey,
        error: errorMessage,
        errors,
      };
    }
  }

  /**
   * 构建分析评论
   */
  private buildAnalysisComment(
    primaryError: ClassifiedError,
    errors: ClassifiedError[],
  ): string {
    const lines: string[] = [];

    lines.push(`## 🤖 CI Error Analysis`);
    lines.push("");
    lines.push(`I've analyzed the CI failure and identified the following issues:`);
    lines.push("");

    lines.push(`### Primary Error`);
    lines.push(`**Type:** \`${primaryError.type}\``);
    lines.push(`**Message:** ${primaryError.message}`);
    lines.push("");

    if (primaryError.locations.length > 0 && primaryError.locations[0].filePath) {
      lines.push(`**Location:** \`${primaryError.locations[0].filePath}\``);
      if (primaryError.locations[0].line) {
        lines.push(`**Line:** ${primaryError.locations[0].line}`);
      }
      lines.push("");
    }

    if (primaryError.suggestions && primaryError.suggestions.length > 0) {
      lines.push(`### Suggestions`);
      for (const suggestion of primaryError.suggestions) {
        lines.push(`- ${suggestion}`);
      }
      lines.push("");
    }

    if (errors.length > 1) {
      lines.push(`### Additional Errors (${errors.length - 1} more)`);
      for (let i = 1; i < errors.length && i <= 5; i++) {
        lines.push(`${i}. \`${errors[i].type}\`: ${errors[i].message}`);
      }
      lines.push("");
    }

    lines.push(`---`);
    lines.push(`*This analysis was generated automatically by the Auto-fix PR Plugin.*`);

    return lines.join("\n");
  }

  /**
   * 发布成功评论
   */
  private async postSuccessComment(
    owner: string,
    repo: string,
    prNumber: number,
    errors: ClassifiedError[],
  ): Promise<void> {
    const { githubClient, log } = this.deps;

    try {
      const lines: string[] = [];

      lines.push(`## ✅ Auto-fix Complete`);
      lines.push("");
      lines.push(`I've analyzed and attempted to fix the CI failure.`);
      lines.push("");

      if (errors.length > 0) {
        lines.push(`### Fixed Issues`);
        for (const error of errors.slice(0, 3)) {
          lines.push(`- \`${error.type}\`: ${error.message}`);
        }
        lines.push("");
      }

      lines.push(`The changes have been pushed to this branch.`);
      lines.push("Please review the changes and ensure the CI passes now.");
      lines.push("");

      lines.push(`---`);
      lines.push(`*Auto-fix PR Plugin*`);

      await githubClient.createPullRequestComment(owner, repo, prNumber, lines.join("\n"));
    } catch (err) {
      log.error(`[github-pr-auto-fix] 发布成功评论失败: ${err}`);
    }
  }

  /**
   * 发布超时评论
   */
  private async postTimeoutComment(
    owner: string,
    repo: string,
    prNumber: number,
    errors: ClassifiedError[],
  ): Promise<void> {
    const { githubClient, log } = this.deps;

    try {
      const lines: string[] = [];

      lines.push(`## ⏱️ Auto-fix Timeout`);
      lines.push("");
      lines.push(`The auto-fix task timed out after 30 minutes.`);
      lines.push("");

      if (errors.length > 0) {
        lines.push(`### Identified Issues`);
        for (const error of errors.slice(0, 3)) {
          lines.push(`- \`${error.type}\`: ${error.message}`);
        }
        lines.push("");
      }

      lines.push(`Please check the issue manually or try again.`);
      lines.push("");

      lines.push(`---`);
      lines.push(`*Auto-fix PR Plugin*`);

      await githubClient.createPullRequestComment(owner, repo, prNumber, lines.join("\n"));
    } catch (err) {
      log.error(`[github-pr-auto-fix] 发布超时评论失败: ${err}`);
    }
  }

  /**
   * 发布错误评论
   */
  private async postErrorComment(
    owner: string,
    repo: string,
    prNumber: number,
    errors: ClassifiedError[],
    errorMessage: string,
  ): Promise<void> {
    const { githubClient, log } = this.deps;

    try {
      const lines: string[] = [];

      lines.push(`## ❌ Auto-fix Failed`);
      lines.push("");
      lines.push(`The auto-fix task encountered an error: \`${errorMessage}\``);
      lines.push("");

      if (errors.length > 0) {
        lines.push(`### Identified Issues`);
        for (const error of errors.slice(0, 3)) {
          lines.push(`- \`${error.type}\`: ${error.message}`);
        }
        lines.push("");
      }

      lines.push(`Please check the issue manually.`);
      lines.push("");

      lines.push(`---`);
      lines.push(`*Auto-fix PR Plugin*`);

      await githubClient.createPullRequestComment(owner, repo, prNumber, lines.join("\n"));
    } catch (err) {
      log.error(`[github-pr-auto-fix] 发布错误评论失败: ${err}`);
    }
  }

  /**
   * 获取系统提示
   */
  private getSystemPrompt(): string {
    return `You are an automated code fixer. Your task is to analyze CI errors and fix them.

Guidelines:
1. Focus on fixing the identified errors
2. Make minimal changes to address the issue
3. Ensure your changes don't break existing functionality
4. Always run tests to verify your fixes
5. Push your changes to the same branch

When fixing:
- Read the error messages carefully
- Identify the root cause
- Implement a targeted fix
- Verify with tests if available
- Commit with a descriptive message`;
  }
}
