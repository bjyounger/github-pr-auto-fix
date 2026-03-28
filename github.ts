/**
 * GitHub API 封装
 *
 * 提供 GitHub API 调用功能
 */

/**
 * GitHub API 客户端配置
 */
export type GitHubClientConfig = {
  token: string;
  baseUrl?: string;
};

/**
 * GitHub API 错误
 */
export class GitHubApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly response?: unknown,
  ) {
    super(message);
    this.name = "GitHubApiError";
  }
}

/**
 * GitHub API 客户端
 */
export class GitHubClient {
  private readonly token: string;
  private readonly baseUrl: string;

  constructor(config: GitHubClientConfig) {
    this.token = config.token;
    this.baseUrl = config.baseUrl || "https://api.github.com";
  }

  /**
   * 发送 API 请求
   */
  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "OpenClaw-AutoFixPR/1.0",
    };

    const response = await fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });

    if (!response.ok) {
      const errorBody = await response.text();
      throw new GitHubApiError(
        `GitHub API error: ${response.status} ${response.statusText}`,
        response.status,
        errorBody,
      );
    }

    if (response.status === 204) {
      return {} as T;
    }

    return response.json() as Promise<T>;
  }

  /**
   * 获取 PR 详情
   */
  async getPullRequest(owner: string, repo: string, prNumber: number): Promise<{
    number: number;
    title: string;
    body: string;
    state: string;
    head: { ref: string; sha: string };
    base: { ref: string; sha: string };
  }> {
    return this.request("GET", `/repos/${owner}/${repo}/pulls/${prNumber}`);
  }

  /**
   * 获取 PR 文件列表
   */
  async getPullRequestFiles(
    owner: string,
    repo: string,
    prNumber: number,
  ): Promise<Array<{
    filename: string;
    status: string;
    additions: number;
    deletions: number;
    changes: number;
    patch?: string;
  }>> {
    return this.request("GET", `/repos/${owner}/${repo}/pulls/${prNumber}/files`);
  }

  /**
   * 获取 Check Run 详情
   */
  async getCheckRun(
    owner: string,
    repo: string,
    checkRunId: number,
  ): Promise<{
    id: number;
    name: string;
    status: string;
    conclusion: string | null;
    output: {
      title: string | null;
      summary: string | null;
      text: string | null;
    };
  }> {
    return this.request(
      "GET",
      `/repos/${owner}/${repo}/check-runs/${checkRunId}`,
    );
  }

  /**
   * 获取 PR 的 Check Runs
   */
  async getPullRequestCheckRuns(
    owner: string,
    repo: string,
    ref: string,
  ): Promise<{
    total_count: number;
    check_runs: Array<{
      id: number;
      name: string;
      status: string;
      conclusion: string | null;
    }>;
  }> {
    return this.request(
      "GET",
      `/repos/${owner}/${repo}/commits/${ref}/check-runs`,
    );
  }

  /**
   * 获取 PR Review Comments
   * Review comments are comments on specific lines of code
   */
  async getPullRequestReviewComments(
    owner: string,
    repo: string,
    prNumber: number,
  ): Promise<Array<{
    id: number;
    body: string;
    path: string;
    line: number | null;
    user: { login: string };
    position: number | null;
    commit_id: string;
    original_commit_id: string;
    diff_hunk: string;
    created_at: string;
    updated_at: string;
  }>> {
    return this.request(
      "GET",
      `/repos/${owner}/${repo}/pulls/${prNumber}/comments`,
    );
  }

  /**
   * 获取 PR Reviews
   * Reviews are overall reviews (approve, request changes, comment)
   */
  async getPullRequestReviews(
    owner: string,
    repo: string,
    prNumber: number,
  ): Promise<Array<{
    id: number;
    body: string;
    state: string;
    user: { login: string };
    commit_id: string;
    submitted_at: string;
  }>> {
    return this.request(
      "GET",
      `/repos/${owner}/${repo}/pulls/${prNumber}/reviews`,
    );
  }

  /**
   * 获取单个 Review 的评论
   */
  async getReviewComments(
    owner: string,
    repo: string,
    prNumber: number,
    reviewId: number,
  ): Promise<Array<{
    id: number;
    body: string;
    path: string;
    line: number | null;
    user: { login: string };
    position: number | null;
  }>> {
    return this.request(
      "GET",
      `/repos/${owner}/${repo}/pulls/${prNumber}/reviews/${reviewId}/comments`,
    );
  }

  /**
   * 回复 Review Comment
   */
  async replyToReviewComment(
    owner: string,
    repo: string,
    prNumber: number,
    commentId: number,
    body: string,
  ): Promise<{
    id: number;
    html_url: string;
  }> {
    return this.request(
      "POST",
      `/repos/${owner}/${repo}/pulls/${prNumber}/comments/${commentId}/replies`,
      { body },
    );
  }

  /**
   * 创建 Review Comment
   */
  async createReviewComment(
    owner: string,
    repo: string,
    prNumber: number,
    path: string,
    line: number,
    body: string,
    commitId?: string,
  ): Promise<{
    id: number;
    html_url: string;
  }> {
    const requestBody: Record<string, unknown> = {
      path,
      line,
      body,
      side: "RIGHT",
    };

    if (commitId) {
      requestBody.commit_id = commitId;
    }

    return this.request(
      "POST",
      `/repos/${owner}/${repo}/pulls/${prNumber}/comments`,
      requestBody,
    );
  }

  /**
   * 获取文件内容
   */
  async getFileContent(
    owner: string,
    repo: string,
    path: string,
    ref?: string,
  ): Promise<{ content: string; sha: string }> {
    const refPath = ref ? `?ref=${ref}` : "";
    const response = await this.request<{
      content: string;
      sha: string;
      encoding: string;
    }>("GET", `/repos/${owner}/${repo}/contents/${path}${refPath}`);

    // GitHub 返回 base64 编码的内容
    const content = response.encoding === "base64"
      ? Buffer.from(response.content, "base64").toString("utf-8")
      : response.content;

    return { content, sha: response.sha };
  }

  /**
   * 创建或更新文件
   */
  async createOrUpdateFile(
    owner: string,
    repo: string,
    path: string,
    content: string,
    message: string,
    sha?: string,
    branch?: string,
  ): Promise<{ commit: { sha: string } }> {
    const body: Record<string, unknown> = {
      message,
      content: Buffer.from(content).toString("base64"),
    };

    if (sha) body.sha = sha;
    if (branch) body.branch = branch;

    return this.request(
      "PUT",
      `/repos/${owner}/${repo}/contents/${path}`,
      body,
    );
  }

  /**
   * 创建 PR 评论（Issue 评论）
   */
  async createPullRequestComment(
    owner: string,
    repo: string,
    prNumber: number,
    body: string,
  ): Promise<{ id: number; html_url: string }> {
    return this.request(
      "POST",
      `/repos/${owner}/${repo}/issues/${prNumber}/comments`,
      { body },
    );
  }

  /**
   * 获取 PR 评论列表
   */
  async getPullRequestComments(
    owner: string,
    repo: string,
    prNumber: number,
  ): Promise<Array<{
    id: number;
    body: string;
    user: { login: string };
    created_at: string;
  }>> {
    return this.request(
      "GET",
      `/repos/${owner}/${repo}/issues/${prNumber}/comments`,
    );
  }

  /**
   * 获取当前用户信息
   */
  async getCurrentUser(): Promise<{
    login: string;
    id: number;
    name: string | null;
  }> {
    return this.request("GET", "/user");
  }

  /**
   * 创建 PR 状态检查
   */
  async createCheckRun(
    owner: string,
    repo: string,
    name: string,
    headSha: string,
    status: "queued" | "in_progress" | "completed",
    options?: {
      conclusion?: "success" | "failure" | "neutral" | "cancelled" | "timed_out";
      output?: {
        title: string;
        summary: string;
        text?: string;
      };
    },
  ): Promise<{
    id: number;
    html_url: string;
  }> {
    const body: Record<string, unknown> = {
      name,
      head_sha: headSha,
      status,
    };

    if (options?.conclusion) {
      body.conclusion = options.conclusion;
    }
    if (options?.output) {
      body.output = options.output;
    }

    return this.request(
      "POST",
      `/repos/${owner}/${repo}/check-runs`,
      body,
    );
  }

  /**
   * 更新 PR 状态检查
   */
  async updateCheckRun(
    owner: string,
    repo: string,
    checkRunId: number,
    updates: {
      status?: "queued" | "in_progress" | "completed";
      conclusion?: "success" | "failure" | "neutral" | "cancelled" | "timed_out";
      output?: {
        title: string;
        summary: string;
        text?: string;
      };
    },
  ): Promise<{
    id: number;
    html_url: string;
  }> {
    return this.request(
      "PATCH",
      `/repos/${owner}/${repo}/check-runs/${checkRunId}`,
      updates,
    );
  }
}

/**
 * 解析仓库全名
 */
export function parseRepoFullName(fullName: string): {
  owner: string;
  repo: string;
} {
  const [owner, repo] = fullName.split("/");
  if (!owner || !repo) {
    throw new Error(`Invalid repo full name: ${fullName}`);
  }
  return { owner, repo };
}
