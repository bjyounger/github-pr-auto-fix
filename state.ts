/**
 * 状态管理模块
 *
 * 实现 PR 状态跟踪和幂等性保证
 */

import fs from "node:fs/promises";
import path from "node:path";

export type PRStatus = "pending" | "processing" | "success" | "failed";

export type PRState = {
  prKey: string;
  repo: string;
  prNumber: number;
  status: PRStatus;
  trigger: "check_run" | "pull_request_review";
  triggerData: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
  error?: string;
  fixCommit?: string;
};

export type StateManagerConfig = {
  pendingDir: string;
  processingDir: string;
  completedDir: string;
};

/**
 * 状态管理器
 *
 * 使用文件系统存储 PR 处理状态，实现幂等性
 */
export class StateManager {
  private readonly pendingDir: string;
  private readonly processingDir: string;
  private readonly completedDir: string;

  constructor(baseDir: string) {
    this.pendingDir = path.join(baseDir, "pending");
    this.processingDir = path.join(baseDir, "processing");
    this.completedDir = path.join(baseDir, "completed");
  }

  /**
   * 确保所有目录存在
   */
  async ensureDirs(): Promise<void> {
    await fs.mkdir(this.pendingDir, { recursive: true });
    await fs.mkdir(this.processingDir, { recursive: true });
    await fs.mkdir(this.completedDir, { recursive: true });
  }

  /**
   * 生成状态文件路径
   */
  private getStatePath(prKey: string): string {
    // 将 prKey (owner/repo/123) 转换为安全的文件名
    const safeKey = prKey.replace(/[\/\\]/g, "_");
    return path.join(this.pendingDir, `${safeKey}.json`);
  }

  /**
   * 获取 PR 状态
   */
  async getState(prKey: string): Promise<PRState | null> {
    try {
      // 先检查 pending
      let statePath = this.getStatePath(prKey);
      let content = await this.readFile(statePath);
      if (content) return JSON.parse(content);

      // 再检查 processing
      const safeKey = prKey.replace(/[\/\\]/g, "_");
      statePath = path.join(this.processingDir, `${safeKey}.json`);
      content = await this.readFile(statePath);
      if (content) return JSON.parse(content);

      // 最后检查 completed
      statePath = path.join(this.completedDir, `${safeKey}.json`);
      content = await this.readFile(statePath);
      if (content) return JSON.parse(content);

      return null;
    } catch {
      return null;
    }
  }

  /**
   * 读取文件内容
   */
  private async readFile(filePath: string): Promise<string | null> {
    try {
      return await fs.readFile(filePath, "utf-8");
    } catch {
      return null;
    }
  }

  /**
   * 保存 PR 状态
   */
  async saveState(prKey: string, state: PRState): Promise<void> {
    await this.ensureDirs();
    const statePath = this.getStatePath(prKey);
    await fs.writeFile(statePath, JSON.stringify(state, null, 2));
  }

  /**
   * 更新 PR 状态
   */
  async updateState(
    prKey: string,
    updates: Partial<PRState>,
  ): Promise<PRState | null> {
    const existing = await this.getState(prKey);
    if (!existing) return null;

    const updated: PRState = {
      ...existing,
      ...updates,
      updatedAt: Date.now(),
    };

    // 根据状态移动到对应目录
    const safeKey = prKey.replace(/[\/\\]/g, "_");
    const oldPath = this.getStatePath(prKey);

    let newPath: string;
    if (updated.status === "pending") {
      newPath = path.join(this.pendingDir, `${safeKey}.json`);
    } else if (updated.status === "processing") {
      newPath = path.join(this.processingDir, `${safeKey}.json`);
    } else {
      newPath = path.join(this.completedDir, `${safeKey}.json`);
    }

    await this.ensureDirs();
    await fs.writeFile(newPath, JSON.stringify(updated, null, 2));

    // 删除旧文件
    try {
      await fs.unlink(oldPath);
    } catch {
      // 忽略删除失败
    }

    return updated;
  }

  /**
   * 标记为处理中
   */
  async markProcessing(prKey: string): Promise<boolean> {
    const state = await this.updateState(prKey, { status: "processing" });
    return state !== null;
  }

  /**
   * 标记为成功
   */
  async markSuccess(prKey: string, fixCommit?: string): Promise<boolean> {
    const state = await this.updateState(prKey, {
      status: "success",
      fixCommit,
    });
    return state !== null;
  }

  /**
   * 标记为失败
   */
  async markFailed(prKey: string, error: string): Promise<boolean> {
    const state = await this.updateState(prKey, { status: "failed", error });
    return state !== null;
  }

  /**
   * 获取所有待处理的 PR
   */
  async getPendingPRs(): Promise<PRState[]> {
    await this.ensureDirs();
    const files = await fs.readdir(this.pendingDir);
    const states: PRState[] = [];

    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      try {
        const content = await fs.readFile(
          path.join(this.pendingDir, file),
          "utf-8",
        );
        states.push(JSON.parse(content));
      } catch {
        // 忽略读取失败
      }
    }

    return states.sort((a, b) => a.createdAt - b.createdAt);
  }

  /**
   * 清理过期的状态文件（可选）
   */
  async cleanup(olderThanMs: number): Promise<number> {
    const cutoff = Date.now() - olderThanMs;
    let cleaned = 0;

    for (const dir of [this.pendingDir, this.processingDir, this.completedDir]) {
      try {
        const files = await fs.readdir(dir);
        for (const file of files) {
          if (!file.endsWith(".json")) continue;
          const filePath = path.join(dir, file);
          try {
            const content = await fs.readFile(filePath, "utf-8");
            const state = JSON.parse(content) as PRState;
            if (state.updatedAt < cutoff) {
              await fs.unlink(filePath);
              cleaned++;
            }
          } catch {
            // 忽略处理失败
          }
        }
      } catch {
        // 忽略目录读取失败
      }
    }

    return cleaned;
  }
}
