/**
 * CI 日志获取模块
 *
 * 使用 gh CLI 获取 GitHub Actions 日志
 */

import { spawn } from "node:child_process";

export type CILogFetchResult = {
  success: boolean;
  log?: string;
  error?: string;
};

export type CheckRunInfo = {
  owner: string;
  repo: string;
  checkRunId: number;
  checkRunName: string;
  headSha: string;
};

/**
 * 执行 gh CLI 命令
 */
async function execGh(
  args: string[],
  options?: { timeout?: number },
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve) => {
    const timeout = options?.timeout || 60000; // 默认 60 秒超时
    const proc = spawn("gh", args, {
      timeout,
      maxBuffer: 10 * 1024 * 1024, // 10MB buffer
    });

    let stdout = "";
    let stderr = "";

    proc.stdout.on("data", (data) => {
      stdout += data.toString();
    });

    proc.stderr.on("data", (data) => {
      stderr += data.toString();
    });

    proc.on("close", (code) => {
      resolve({
        stdout,
        stderr,
        exitCode: code ?? 1,
      });
    });

    proc.on("error", (err) => {
      resolve({
        stdout: "",
        stderr: err.message,
        exitCode: 1,
      });
    });
  });
}

/**
 * 检查 gh CLI 是否可用
 */
export async function isGhCliAvailable(): Promise<boolean> {
  try {
    const result = await execGh(["--version"], { timeout: 5000 });
    return result.exitCode === 0;
  } catch {
    return false;
  }
}

/**
 * 获取 Check Run 的日志
 *
 * 使用 gh run view 命令获取 GitHub Actions 运行日志
 */
export async function fetchCheckRunLog(
  info: CheckRunInfo,
): Promise<CILogFetchResult> {
  const { owner, repo, checkRunId, checkRunName, headSha } = info;

  try {
    // 首先尝试通过 run ID 获取日志
    // gh run view --log 需要运行 ID
    const listResult = await execGh([
      "run",
      "list",
      "--repo",
      `${owner}/${repo}`,
      "--commit",
      headSha,
      "--workflow",
      checkRunName,
      "--limit",
      "1",
      "--json",
      "databaseId,status,conclusion,name",
    ]);

    if (listResult.exitCode !== 0) {
      // 如果无法列出运行，尝试直接获取 check run 的输出
      return await fetchCheckRunOutput(info);
    }

    let runs: Array<{
      databaseId: number;
      status: string;
      conclusion: string;
      name: string;
    }>;

    try {
      runs = JSON.parse(listResult.stdout);
    } catch {
      return await fetchCheckRunOutput(info);
    }

    if (!runs || runs.length === 0) {
      return await fetchCheckRunOutput(info);
    }

    // 找到失败的运行
    const failedRun = runs.find(
      (r) => r.conclusion === "failure" || r.status === "completed",
    );

    if (!failedRun) {
      return await fetchCheckRunOutput(info);
    }

    // 获取运行日志
    const logResult = await execGh([
      "run",
      "view",
      String(failedRun.databaseId),
      "--repo",
      `${owner}/${repo}`,
      "--log",
    ]);

    if (logResult.exitCode === 0 && logResult.stdout) {
      return {
        success: true,
        log: logResult.stdout,
      };
    }

    // 如果获取日志失败，回退到获取输出
    return await fetchCheckRunOutput(info);
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * 获取 Check Run 的输出（作为回退方案）
 */
async function fetchCheckRunOutput(
  info: CheckRunInfo,
): Promise<CILogFetchResult> {
  const { owner, repo, checkRunId } = info;

  try {
    // 使用 gh api 获取 check run 输出
    const result = await execGh([
      "api",
      `repos/${owner}/${repo}/check-runs/${checkRunId}`,
      "--jq",
      ".output.text // .output.summary // empty",
    ]);

    if (result.exitCode !== 0) {
      return {
        success: false,
        error: result.stderr || `gh api failed with code ${result.exitCode}`,
      };
    }

    if (!result.stdout || result.stdout.trim() === "") {
      return {
        success: false,
        error: "No output text available for this check run",
      };
    }

    return {
      success: true,
      log: result.stdout,
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * 获取特定 Job 的日志
 */
export async function fetchJobLog(
  owner: string,
  repo: string,
  jobId: number,
): Promise<CILogFetchResult> {
  try {
    // 获取 job 日志
    const result = await execGh([
      "api",
      `repos/${owner}/${repo}/actions/jobs/${jobId}/logs`,
    ]);

    if (result.exitCode !== 0) {
      return {
        success: false,
        error: result.stderr || `Failed to fetch job logs`,
      };
    }

    return {
      success: true,
      log: result.stdout,
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * 获取 PR 关联的运行列表
 */
export async function listPRRuns(
  owner: string,
  repo: string,
  headSha: string,
): Promise<
  Array<{
    id: number;
    name: string;
    status: string;
    conclusion: string | null;
    createdAt: string;
  }>
> {
  try {
    const result = await execGh([
      "run",
      "list",
      "--repo",
      `${owner}/${repo}`,
      "--commit",
      headSha,
      "--json",
      "databaseId,name,status,conclusion,createdAt",
    ]);

    if (result.exitCode !== 0) {
      return [];
    }

    const runs = JSON.parse(result.stdout);
    return runs.map((r: Record<string, unknown>) => ({
      id: r.databaseId as number,
      name: r.name as string,
      status: r.status as string,
      conclusion: r.conclusion as string | null,
      createdAt: r.createdAt as string,
    }));
  } catch {
    return [];
  }
}
