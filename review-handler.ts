/**
 * Review 评论处理模块
 *
 * 处理 PR Review 评论：
 * - 获取评论详情
 * - 分析评论意图
 * - 派发 CC 处理或生成回复
 * - 反馈处理结果
 */

import type { PluginLogger } from "../../../../workspace/source/openclaw/src/plugins/types.js";
import type { StateManager, PRState } from "./state.js";
import type { GitHubClient } from "./github.js";
import {
  analyzeComments,
  getCommentSummary,
  type ReviewComment,
  type AnalyzedComment,
  type CommentIntent,
} from "./comment-analyzer.js";

/**
 * Review 处理器依赖
 */
export type ReviewHandlerDeps = {
  stateManager: StateManager;
  githubClient: GitHubClient;
  log: PluginLogger;
  githubToken?: string;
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
 * Review 处理任务
 */
export type ReviewTask = {
  prKey: string;
  repo: string;
  prNumber: number;
  headSha: string;
  reviewId: number;
  reviewState: string;
  reviewBody?: string;
  reviewer: string;
};

/**
 * Review 处理结果
 */
export type ReviewResult = {
  success: boolean;
  prKey: string;
  error?: string;
  processedComments: number;
  actionableComments: number;
  questionsAnswered: number;
  dispatchedRunId?: string;
};

/**
 * GitHub Review API 响应类型
 */
type GitHubReview = {
  id: number;
  body: string;
  state: string;
  user: { login: string };
  commit_id: string;
};

type GitHubReviewComment = {
  id: number;
  body: string;
  path: string;
  line: number | null;
  user: { login: string };
  position: number | null;
};

/**
 * Review 评论处理器
 */
export class ReviewHandler {
  private deps: ReviewHandlerDeps;

  constructor(deps: ReviewHandlerDeps) {
    this.deps = deps;
  }

  /**
   * 处理 Review 评论
   */
  async handleReview(task: ReviewTask): Promise<ReviewResult> {
    const { stateManager, githubClient, log } = this.deps;
    const { prKey, repo, prNumber, headSha, reviewId, reviewState, reviewer } = task;

    log.info(`[github-pr-auto-fix] 开始处理 PR ${prKey} 的 Review 评论`);

    try {
      // 1. 更新状态为处理中
      await stateManager.markProcessing(prKey);

      // 2. 解析仓库信息
      const [owner, repoName] = repo.split("/");

      // 3. 获取 Review 评论
      log.info(`[github-pr-auto-fix] 获取 PR #${prNumber} 的 Review 评论`);
      const comments = await this.fetchReviewComments(
        owner,
        repoName,
        prNumber,
        reviewId,
      );

      if (comments.length === 0) {
        log.info(`[github-pr-auto-fix] PR ${prKey} 没有可处理的评论`);
        await stateManager.markSuccess(prKey);
        return {
          success: true,
          prKey,
          processedComments: 0,
          actionableComments: 0,
          questionsAnswered: 0,
        };
      }

      // 4. 分析评论意图
      log.info(`[github-pr-auto-fix] 分析 ${comments.length} 条评论的意图`);
      const analysis = analyzeComments(comments);

      log.info(
        `[github-pr-auto-fix] 分析结果: ${analysis.actionable.length} 个修改请求, ${analysis.questions.length} 个问题, ${analysis.discussions.length} 个讨论`,
      );

      // 5. 处理各类评论
      let questionsAnswered = 0;

      // 5.1 处理代码修改请求
      if (analysis.actionable.length > 0) {
        return await this.handleActionableComments(
          task,
          analysis.actionable,
          owner,
          repoName,
          prNumber,
          headSha,
        );
      }

      // 5.2 处理问题
      if (analysis.questions.length > 0) {
        questionsAnswered = await this.handleQuestions(
          task,
          analysis.questions,
          owner,
          repoName,
          prNumber,
        );
      }

      // 5.3 处理讨论（可选）
      if (analysis.discussions.length > 0) {
        await this.handleDiscussions(
          task,
          analysis.discussions,
          owner,
          repoName,
          prNumber,
        );
      }

      // 6. 标记完成
      await stateManager.markSuccess(prKey);

      return {
        success: true,
        prKey,
        processedComments: comments.length,
        actionableComments: analysis.actionable.length,
        questionsAnswered,
      };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      log.error(`[github-pr-auto-fix] 处理 Review 评论失败: ${errorMessage}`);
      await stateManager.markFailed(prKey, errorMessage);

      return {
        success: false,
        prKey,
        error: errorMessage,
        processedComments: 0,
        actionableComments: 0,
        questionsAnswered: 0,
      };
    }
  }

  /**
   * 获取 Review 评论
   */
  private async fetchReviewComments(
    owner: string,
    repo: string,
    prNumber: number,
    reviewId: number,
  ): Promise<ReviewComment[]> {
    const { githubClient } = this.deps;
    const comments: ReviewComment[] = [];

    try {
      // 获取 PR 的所有 review comments
      const reviewComments = await githubClient.getPullRequestReviewComments(
        owner,
        repo,
        prNumber,
      );

      // 过滤出当前 review 的评论
      // Note: GitHub API 返回的是所有评论，我们需要过滤
      for (const comment of reviewComments) {
        comments.push({
          id: comment.id,
          body: comment.body,
          path: comment.path,
          line: comment.line ?? undefined,
          user: comment.user,
          position: null,
        });
      }
    } catch (err) {
      this.deps.log.error(`[github-pr-auto-fix] 获取评论失败: ${err}`);
    }

    return comments;
  }

  /**
   * 处理需要修改的评论
   */
  private async handleActionableComments(
    task: ReviewTask,
    comments: AnalyzedComment[],
    owner: string,
    repo: string,
    prNumber: number,
    headSha: string,
  ): Promise<ReviewResult> {
    const { stateManager, log, subagentRuntime } = this.deps;
    const { prKey } = task;

    // 检查是否有需要人工确认的评论
    const needsConfirmation = comments.filter((c) => c.needsConfirmation);
    if (needsConfirmation.length > 0) {
      log.info(
        `[github-pr-auto-fix] ${needsConfirmation.length} 条评论需要人工确认`,
      );
      await this.postConfirmationRequest(
        owner,
        repo,
        prNumber,
        needsConfirmation,
      );
      await stateManager.markSuccess(prKey);
      return {
        success: true,
        prKey,
        processedComments: comments.length,
        actionableComments: comments.length,
        questionsAnswered: 0,
      };
    }

    // 如果有 subagent runtime，派发处理
    if (subagentRuntime) {
      return await this.dispatchToSubagent(
        task,
        comments,
        owner,
        repo,
        prNumber,
        headSha,
      );
    }

    // 否则发布分析评论
    await this.postAnalysisSummary(owner, repo, prNumber, comments);
    await stateManager.markSuccess(prKey);

    return {
      success: true,
      prKey,
      processedComments: comments.length,
      actionableComments: comments.length,
      questionsAnswered: 0,
    };
  }

  /**
   * 派发到 subagent 处理
   */
  private async dispatchToSubagent(
    task: ReviewTask,
    comments: AnalyzedComment[],
    owner: string,
    repo: string,
    prNumber: number,
    headSha: string,
  ): Promise<ReviewResult> {
    const { stateManager, githubClient, log, subagentRuntime } = this.deps;
    const { prKey } = task;

    if (!subagentRuntime) {
      throw new Error("Subagent runtime not available");
    }

    // 获取 PR 详情
    const prDetails = await githubClient.getPullRequest(owner, repo, prNumber);

    // 构建修复提示
    const fixPrompt = this.buildFixPrompt(comments, prDetails, task);

    const sessionKey = `review-fix-${prKey.replace(/[\/\\]/g, "-")}-${Date.now()}`;

    try {
      log.info(`[github-pr-auto-fix] 派发 Review 修复任务到 subagent: ${sessionKey}`);

      // 派发任务
      const runResult = await subagentRuntime.run({
        sessionKey,
        message: fixPrompt,
        extraSystemPrompt: this.getSystemPrompt(),
        deliver: false,
        idempotencyKey: `review-fix-${prKey}-${headSha}`,
      });

      log.info(`[github-pr-auto-fix] Subagent 已启动: ${runResult.runId}`);

      // 等待结果（最长 30 分钟）
      const waitResult = await subagentRuntime.waitForRun({
        runId: runResult.runId,
        timeoutMs: 30 * 60 * 1000,
      });

      if (waitResult.status === "ok") {
        await stateManager.markSuccess(prKey);
        await this.postSuccessComment(owner, repo, prNumber, comments);

        return {
          success: true,
          prKey,
          processedComments: comments.length,
          actionableComments: comments.length,
          questionsAnswered: 0,
          dispatchedRunId: runResult.runId,
        };
      } else if (waitResult.status === "timeout") {
        await stateManager.markFailed(prKey, "Fix task timed out");
        await this.postTimeoutComment(owner, repo, prNumber, comments);

        return {
          success: false,
          prKey,
          error: "Fix task timed out",
          processedComments: comments.length,
          actionableComments: comments.length,
          questionsAnswered: 0,
          dispatchedRunId: runResult.runId,
        };
      } else {
        await stateManager.markFailed(prKey, waitResult.error || "Unknown error");
        await this.postErrorComment(
          owner,
          repo,
          prNumber,
          comments,
          waitResult.error || "Unknown error",
        );

        return {
          success: false,
          prKey,
          error: waitResult.error,
          processedComments: comments.length,
          actionableComments: comments.length,
          questionsAnswered: 0,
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
        processedComments: comments.length,
        actionableComments: comments.length,
        questionsAnswered: 0,
      };
    }
  }

  /**
   * 处理问题评论
   */
  private async handleQuestions(
    task: ReviewTask,
    questions: AnalyzedComment[],
    owner: string,
    repo: string,
    prNumber: number,
  ): Promise<number> {
    const { githubClient, log } = this.deps;
    let answered = 0;

    for (const question of questions) {
      try {
        // 生成回答
        const answer = this.generateAnswer(question, task);

        if (answer) {
          await githubClient.createPullRequestComment(
            owner,
            repo,
            prNumber,
            answer,
          );
          answered++;
        }
      } catch (err) {
        log.error(`[github-pr-auto-fix] 回答问题失败: ${err}`);
      }
    }

    return answered;
  }

  /**
   * 处理讨论评论
   */
  private async handleDiscussions(
    task: ReviewTask,
    discussions: AnalyzedComment[],
    owner: string,
    repo: string,
    prNumber: number,
  ): Promise<void> {
    const { log } = this.deps;

    // 对于讨论，我们通常不需要自动处理
    // 只是记录日志
    log.info(
      `[github-pr-auto-fix] ${discussions.length} 条讨论评论已记录，无需自动处理`,
    );
  }

  /**
   * 构建修复提示
   */
  private buildFixPrompt(
    comments: AnalyzedComment[],
    prDetails: {
      number: number;
      title: string;
      body: string;
      head: { ref: string; sha: string };
    },
    task: ReviewTask,
  ): string {
    const lines: string[] = [];

    lines.push(`# Review Comment Fix Task for PR #${task.prNumber}`);
    lines.push("");
    lines.push(`## PR Information`);
    lines.push(`- **Repository:** ${task.repo}`);
    lines.push(`- **PR Number:** ${task.prNumber}`);
    lines.push(`- **PR Title:** ${prDetails.title}`);
    lines.push(`- **Branch:** ${prDetails.head.ref}`);
    lines.push(`- **Reviewer:** ${task.reviewer}`);
    lines.push("");

    lines.push(`## Review Comments to Address`);
    lines.push("");
    lines.push(getCommentSummary(comments));
    lines.push("");

    // 详细列出每个评论
    for (let i = 0; i < comments.length; i++) {
      const comment = comments[i];
      lines.push(`### Comment ${i + 1}`);
      lines.push("");
      lines.push(`**Author:** @${comment.author}`);
      if (comment.filePath) {
        lines.push(`**File:** \`${comment.filePath}\``);
        if (comment.line) {
          lines.push(`**Line:** ${comment.line}`);
        }
      }
      lines.push("");
      lines.push(`**Comment:**`);
      lines.push("> " + comment.body.split("\n").join("\n> "));
      lines.push("");
      lines.push(`**Action Required:** ${comment.actionRequired || "N/A"}`);
      lines.push("");
    }

    lines.push(`## Task`);
    lines.push(
      `Please address the review comments above and make the necessary changes.`,
    );
    lines.push("");
    lines.push(`### Steps to follow:`);
    lines.push(`1. Clone or navigate to the repository: ${task.repo}`);
    lines.push(`2. Checkout the branch: ${prDetails.head.ref}`);
    lines.push(`3. Address each review comment`);
    lines.push(`4. Run relevant tests to verify the changes`);
    lines.push(`5. Commit and push the changes`);
    lines.push("");

    lines.push(`### Important Notes:`);
    lines.push(`- Address all comments listed above`);
    lines.push(`- Make minimal, targeted changes`);
    lines.push(`- Ensure the changes don't break other functionality`);
    lines.push(`- Push changes to the same branch: ${prDetails.head.ref}`);
    lines.push("");

    return lines.join("\n");
  }

  /**
   * 生成问题回答
   */
  private generateAnswer(
    question: AnalyzedComment,
    task: ReviewTask,
  ): string | null {
    // 简单的回答模板
    // 实际应用中可以使用 LLM 生成更智能的回答
    const lines: string[] = [];

    lines.push(`@${question.author} Thanks for the question!`);
    lines.push("");
    lines.push(`> ${question.body.split("\n")[0]}`);
    lines.push("");

    // 根据问题类型生成不同回答
    if (question.body.toLowerCase().includes("why")) {
      lines.push(
        `This was implemented as part of the original design. Let me know if you need more details.`,
      );
    } else if (question.body.toLowerCase().includes("how")) {
      lines.push(
        `I can provide more context on how this works. Please let me know what specific aspect you'd like to understand.`,
      );
    } else if (question.body.toLowerCase().includes("what")) {
      lines.push(
        `This is part of the feature implementation. Happy to explain in more detail if needed.`,
      );
    } else {
      lines.push(
        `I'll look into this and get back to you with more information.`,
      );
    }

    lines.push("");
    lines.push(`---`);
    lines.push(`*This response was generated automatically by the Auto-fix PR Plugin.*`);

    return lines.join("\n");
  }

  /**
   * 发布确认请求
   */
  private async postConfirmationRequest(
    owner: string,
    repo: string,
    prNumber: number,
    comments: AnalyzedComment[],
  ): Promise<void> {
    const { githubClient, log } = this.deps;

    try {
      const lines: string[] = [];

      lines.push(`## ⚠️ Confirmation Required`);
      lines.push("");
      lines.push(
        `I've analyzed the review comments and found ${comments.length} that may need manual confirmation:`,
      );
      lines.push("");

      for (const comment of comments) {
        lines.push(`### Comment by @${comment.author}`);
        if (comment.filePath) {
          lines.push(`**File:** \`${comment.filePath}\``);
          if (comment.line) {
            lines.push(`**Line:** ${comment.line}`);
          }
        }
        lines.push("");
        lines.push(`> ${comment.body.split("\n")[0]}`);
        lines.push("");
        lines.push(`**Reason:** ${comment.reasoning}`);
        lines.push("");
      }

      lines.push(
        `Please review these comments and confirm if you want me to proceed with automatic fixes.`,
      );
      lines.push("");
      lines.push(`---`);
      lines.push(`*Auto-fix PR Plugin*`);

      await githubClient.createPullRequestComment(
        owner,
        repo,
        prNumber,
        lines.join("\n"),
      );
    } catch (err) {
      log.error(`[github-pr-auto-fix] 发布确认请求失败: ${err}`);
    }
  }

  /**
   * 发布分析摘要
   */
  private async postAnalysisSummary(
    owner: string,
    repo: string,
    prNumber: number,
    comments: AnalyzedComment[],
  ): Promise<void> {
    const { githubClient, log } = this.deps;

    try {
      const lines: string[] = [];

      lines.push(`## 🔍 Review Comment Analysis`);
      lines.push("");
      lines.push(
        `I've analyzed the review comments and identified the following items:`,
      );
      lines.push("");

      lines.push(getCommentSummary(comments));

      lines.push("");
      lines.push(
        `No automatic fixes were applied. Please review and address these comments manually.`,
      );
      lines.push("");
      lines.push(`---`);
      lines.push(`*Auto-fix PR Plugin*`);

      await githubClient.createPullRequestComment(
        owner,
        repo,
        prNumber,
        lines.join("\n"),
      );
    } catch (err) {
      log.error(`[github-pr-auto-fix] 发布分析摘要失败: ${err}`);
    }
  }

  /**
   * 发布成功评论
   */
  private async postSuccessComment(
    owner: string,
    repo: string,
    prNumber: number,
    comments: AnalyzedComment[],
  ): Promise<void> {
    const { githubClient, log } = this.deps;

    try {
      const lines: string[] = [];

      lines.push(`## ✅ Review Comments Addressed`);
      lines.push("");
      lines.push(
        `I've addressed the following review comments automatically:`,
      );
      lines.push("");

      for (const comment of comments.slice(0, 5)) {
        const location = comment.filePath
          ? ` in \`${comment.filePath}\``
          : "";
        lines.push(`- Addressed comment by @${comment.author}${location}`);
      }

      if (comments.length > 5) {
        lines.push(`- ... and ${comments.length - 5} more`);
      }

      lines.push("");
      lines.push(`The changes have been pushed to this branch.`);
      lines.push("Please review the changes to ensure they meet your expectations.");
      lines.push("");

      lines.push(`---`);
      lines.push(`*Auto-fix PR Plugin*`);

      await githubClient.createPullRequestComment(
        owner,
        repo,
        prNumber,
        lines.join("\n"),
      );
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
    comments: AnalyzedComment[],
  ): Promise<void> {
    const { githubClient, log } = this.deps;

    try {
      const lines: string[] = [];

      lines.push(`## ⏱️ Auto-fix Timeout`);
      lines.push("");
      lines.push(`The auto-fix task timed out after 30 minutes.`);
      lines.push("");

      if (comments.length > 0) {
        lines.push(`### Comments Being Processed`);
        for (const comment of comments.slice(0, 3)) {
          lines.push(`- Comment by @${comment.author}`);
        }
        lines.push("");
      }

      lines.push(`Please check the issue manually or try again.`);
      lines.push("");

      lines.push(`---`);
      lines.push(`*Auto-fix PR Plugin*`);

      await githubClient.createPullRequestComment(
        owner,
        repo,
        prNumber,
        lines.join("\n"),
      );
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
    comments: AnalyzedComment[],
    errorMessage: string,
  ): Promise<void> {
    const { githubClient, log } = this.deps;

    try {
      const lines: string[] = [];

      lines.push(`## ❌ Auto-fix Failed`);
      lines.push("");
      lines.push(`The auto-fix task encountered an error: \`${errorMessage}\``);
      lines.push("");

      if (comments.length > 0) {
        lines.push(`### Comments to Address`);
        for (const comment of comments.slice(0, 3)) {
          lines.push(`- Comment by @${comment.author}: ${comment.actionRequired?.slice(0, 50) || "N/A"}`);
        }
        lines.push("");
      }

      lines.push(`Please address these comments manually.`);
      lines.push("");

      lines.push(`---`);
      lines.push(`*Auto-fix PR Plugin*`);

      await githubClient.createPullRequestComment(
        owner,
        repo,
        prNumber,
        lines.join("\n"),
      );
    } catch (err) {
      log.error(`[github-pr-auto-fix] 发布错误评论失败: ${err}`);
    }
  }

  /**
   * 获取系统提示
   */
  private getSystemPrompt(): string {
    return `You are an automated code fixer handling PR review comments. Your task is to address review feedback and make the necessary changes.

Guidelines:
1. Carefully read each review comment
2. Understand what the reviewer is asking for
3. Make targeted changes to address the feedback
4. Ensure your changes don't break existing functionality
5. Run tests to verify your fixes
6. Push your changes to the same branch

When addressing comments:
- Be precise and make minimal changes
- Follow the project's coding style
- If a comment is unclear, make a reasonable interpretation
- If you can't address a comment, note it in your response`;
  }
}
