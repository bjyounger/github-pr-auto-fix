/**
 * 评论意图分析模块单元测试
 *
 * 测试 comment-analyzer.ts 的评论分类和处理能力
 */

import { describe, it, expect } from "vitest";
import {
  analyzeComment,
  analyzeComments,
  getCommentSummary,
  type ReviewComment,
} from "../../lib/comment-analyzer.js";

describe("comment-analyzer", () => {
  describe("analyzeComment", () => {
    describe("Bot comment detection", () => {
      it("should skip bot comments", () => {
        const comment: ReviewComment = {
          id: 1,
          body: "Please review this change",
          user: { login: "dependabot[bot]" },
        };

        const result = analyzeComment(comment);

        expect(result.intent).toBe("approval");
        expect(result.priority).toBe("low");
        expect(result.needsConfirmation).toBe(false);
        expect(result.reasoning).toContain("Bot comment");
      });

      it("should detect various bot patterns", () => {
        const botNames = [
          "renovate-bot",
          "github-actions[bot]",
          "codecov-io",
          "claude-bot",
        ];

        for (const name of botNames) {
          const comment: ReviewComment = {
            id: 1,
            body: "Some comment",
            user: { login: name },
          };
          const result = analyzeComment(comment);
          expect(result.intent).toBe("approval");
        }
      });
    });

    describe("Code change request detection", () => {
      it("should detect explicit change request", () => {
        const comment: ReviewComment = {
          id: 2,
          body: "Please change this variable name to be more descriptive",
          user: { login: "reviewer" },
          path: "src/utils.ts",
          line: 42,
        };

        const result = analyzeComment(comment);

        expect(result.intent).toBe("code_change_request");
        expect(result.filePath).toBe("src/utils.ts");
        expect(result.line).toBe(42);
      });

      it("should detect fix request", () => {
        const comment: ReviewComment = {
          id: 3,
          body: "Fix this bug before merging",
          user: { login: "senior-dev" },
        };

        const result = analyzeComment(comment);

        expect(result.intent).toBe("code_change_request");
      });

      it("should detect Chinese change request", () => {
        const comment: ReviewComment = {
          id: 4,
          body: "请修改这里的逻辑，确保边界情况被处理",
          user: { login: "reviewer-cn" },
        };

        const result = analyzeComment(comment);

        expect(result.intent).toBe("code_change_request");
      });

      it("should detect suggestion with code block", () => {
        const comment: ReviewComment = {
          id: 5,
          body: `\`\`\`suggestion
const newValue = oldValue * 2;
\`\`\``,
          user: { login: "reviewer" },
          path: "src/calc.ts",
          line: 10,
        };

        const result = analyzeComment(comment);

        expect(result.intent).toBe("code_change_request");
      });

      it("should detect 'should be' pattern", () => {
        const comment: ReviewComment = {
          id: 6,
          body: "This should be an async function",
          user: { login: "reviewer" },
        };

        const result = analyzeComment(comment);

        expect(result.intent).toBe("code_change_request");
      });

      it("should detect 'must' pattern", () => {
        const comment: ReviewComment = {
          id: 7,
          body: "This must be fixed before merging",
          user: { login: "lead-dev" },
        };

        const result = analyzeComment(comment);

        expect(result.intent).toBe("code_change_request");
      });
    });

    describe("Question detection", () => {
      it("should detect question pattern", () => {
        const comment: ReviewComment = {
          id: 10,
          body: "Why did you choose this approach?",
          user: { login: "reviewer" },
        };

        const result = analyzeComment(comment);

        expect(result.intent).toBe("question");
      });

      it("should detect what/why/how questions", () => {
        const questions = [
          "What is the purpose of this function?",
          "How does this handle errors?",
          "Can you explain this logic?",
          "Is this the right way to do this?",
        ];

        for (const body of questions) {
          const comment: ReviewComment = {
            id: 1,
            body,
            user: { login: "reviewer" },
          };
          const result = analyzeComment(comment);
          expect(result.intent).toBe("question");
        }
      });

      it("should detect Chinese question", () => {
        const comment: ReviewComment = {
          id: 11,
          body: "请问这里为什么要用 setTimeout？",
          user: { login: "reviewer-cn" },
        };

        const result = analyzeComment(comment);

        expect(result.intent).toBe("question");
      });
    });

    describe("Approval detection", () => {
      it("should detect LGTM", () => {
        const comment: ReviewComment = {
          id: 20,
          body: "LGTM!",
          user: { login: "approver" },
        };

        const result = analyzeComment(comment);

        expect(result.intent).toBe("approval");
        expect(result.priority).toBe("low");
      });

      it("should detect various approval patterns", () => {
        const approvals = [
          "Looks good to me",
          "Nice work!",
          "Perfect, thanks!",
          "Great job on this",
        ];

        for (const body of approvals) {
          const comment: ReviewComment = {
            id: 1,
            body,
            user: { login: "approver" },
          };
          const result = analyzeComment(comment);
          expect(result.intent).toBe("approval");
        }
      });

      it("should detect Chinese approval", () => {
        const comment: ReviewComment = {
          id: 21,
          body: "看起来不错，可以合并",
          user: { login: "reviewer-cn" },
        };

        const result = analyzeComment(comment);

        expect(result.intent).toBe("approval");
      });
    });

    describe("Discussion detection", () => {
      it("should detect suggestion pattern", () => {
        const comment: ReviewComment = {
          id: 30,
          body: "Maybe we could use a different approach here?",
          user: { login: "reviewer" },
        };

        const result = analyzeComment(comment);

        expect(result.intent).toBe("discussion");
      });

      it("should detect optional suggestion", () => {
        const comment: ReviewComment = {
          id: 31,
          body: "This is optional, but consider using a Map instead",
          user: { login: "reviewer" },
        };

        const result = analyzeComment(comment);

        expect(result.intent).toBe("discussion");
        expect(result.priority).toBe("low");
      });

      it("should detect nit comment", () => {
        const comment: ReviewComment = {
          id: 32,
          body: "nit: minor formatting issue",
          user: { login: "reviewer" },
        };

        const result = analyzeComment(comment);

        expect(result.intent).toBe("discussion");
        expect(result.priority).toBe("low");
      });
    });

    describe("Priority determination", () => {
      it("should mark security issues as high priority", () => {
        const comment: ReviewComment = {
          id: 40,
          body: "This is a security vulnerability, please fix",
          user: { login: "security-reviewer" },
        };

        const result = analyzeComment(comment);

        expect(result.priority).toBe("high");
      });

      it("should mark critical issues as high priority", () => {
        const comment: ReviewComment = {
          id: 41,
          body: "Critical bug: this crashes the app",
          user: { login: "reviewer" },
        };

        const result = analyzeComment(comment);

        expect(result.priority).toBe("high");
      });

      it("should mark blocking issues as high priority", () => {
        const comment: ReviewComment = {
          id: 42,
          body: "This is blocking the release",
          user: { login: "pm" },
        };

        const result = analyzeComment(comment);

        expect(result.priority).toBe("high");
      });

      it("should mark minor issues as low priority", () => {
        const comment: ReviewComment = {
          id: 43,
          body: "Minor: tiny typo here",
          user: { login: "reviewer" },
        };

        const result = analyzeComment(comment);

        expect(result.priority).toBe("low");
      });
    });

    describe("Human confirmation detection", () => {
      it("should require confirmation for sensitive content", () => {
        const comment: ReviewComment = {
          id: 50,
          body: "Please update the password handling",
          user: { login: "reviewer" },
        };

        const result = analyzeComment(comment);

        expect(result.needsConfirmation).toBe(true);
      });

      it("should require confirmation for delete operations", () => {
        const comment: ReviewComment = {
          id: 51,
          body: "Delete this unused code",
          user: { login: "reviewer" },
        };

        const result = analyzeComment(comment);

        expect(result.needsConfirmation).toBe(true);
      });

      it("should require confirmation for architecture changes", () => {
        const comment: ReviewComment = {
          id: 52,
          body: "This architecture change needs discussion",
          user: { login: "architect" },
        };

        const result = analyzeComment(comment);

        expect(result.needsConfirmation).toBe(true);
      });

      it("should require confirmation for mentions", () => {
        const comment: ReviewComment = {
          id: 53,
          body: "@lead-dev what do you think?",
          user: { login: "reviewer" },
        };

        const result = analyzeComment(comment);

        expect(result.needsConfirmation).toBe(true);
      });

      it("should require confirmation for long comments", () => {
        const longBody = "A".repeat(1100);
        const comment: ReviewComment = {
          id: 54,
          body: longBody,
          user: { login: "reviewer" },
        };

        const result = analyzeComment(comment);

        expect(result.needsConfirmation).toBe(true);
      });

      it("should not require confirmation for simple requests", () => {
        const comment: ReviewComment = {
          id: 55,
          body: "Please rename this variable",
          user: { login: "reviewer" },
        };

        const result = analyzeComment(comment);

        expect(result.needsConfirmation).toBe(false);
      });
    });

    describe("Location extraction", () => {
      it("should use default path and line", () => {
        const comment: ReviewComment = {
          id: 60,
          body: "Fix this issue",
          user: { login: "reviewer" },
          path: "src/main.ts",
          line: 100,
        };

        const result = analyzeComment(comment);

        expect(result.filePath).toBe("src/main.ts");
        expect(result.line).toBe(100);
      });

      it("should extract file path from comment body", () => {
        const comment: ReviewComment = {
          id: 61,
          body: "See file: `src/utils.ts` for the issue",
          user: { login: "reviewer" },
        };

        const result = analyzeComment(comment);

        expect(result.filePath).toBe("src/utils.ts");
      });

      it("should extract line number from comment body", () => {
        const comment: ReviewComment = {
          id: 62,
          body: "Check line: 42 for the bug",
          user: { login: "reviewer" },
        };

        const result = analyzeComment(comment);

        expect(result.line).toBe(42);
      });
    });
  });

  describe("analyzeComments", () => {
    it("should categorize comments correctly", () => {
      const comments: ReviewComment[] = [
        {
          id: 1,
          body: "Please fix this bug",
          user: { login: "reviewer1" },
          path: "src/a.ts",
          line: 1,
        },
        {
          id: 2,
          body: "Why this approach?",
          user: { login: "reviewer2" },
        },
        {
          id: 3,
          body: "LGTM",
          user: { login: "approver" },
        },
        {
          id: 4,
          body: "Maybe consider using a Map",
          user: { login: "reviewer3" },
        },
      ];

      const result = analyzeComments(comments);

      expect(result.actionable.length).toBe(1);
      expect(result.questions.length).toBe(1);
      expect(result.discussions.length).toBe(1);
      expect(result.skipped.length).toBe(1); // approval
    });

    it("should sort by priority", () => {
      const comments: ReviewComment[] = [
        {
          id: 1,
          body: "Minor: please fix typo",
          user: { login: "reviewer" },
        },
        {
          id: 2,
          body: "Critical: please fix this bug!",
          user: { login: "lead" },
        },
        {
          id: 3,
          body: "Please update this function",
          user: { login: "reviewer2" },
        },
      ];

      const result = analyzeComments(comments);

      expect(result.actionable.length).toBe(3);
      expect(result.actionable[0].priority).toBe("high"); // Critical first
    });

    it("should handle empty comments array", () => {
      const result = analyzeComments([]);

      expect(result.actionable).toEqual([]);
      expect(result.questions).toEqual([]);
      expect(result.discussions).toEqual([]);
      expect(result.skipped).toEqual([]);
    });
  });

  describe("getCommentSummary", () => {
    it("should generate summary for comments", () => {
      const comments = [
        {
          id: 1,
          intent: "code_change_request" as const,
          priority: "high" as const,
          actionRequired: "Fix the bug",
          filePath: "src/main.ts",
          line: 42,
          body: "Fix the bug",
          author: "reviewer",
          needsConfirmation: false,
        },
        {
          id: 2,
          intent: "code_change_request" as const,
          priority: "medium" as const,
          actionRequired: "Update variable name",
          filePath: "src/utils.ts",
          body: "Update variable name",
          author: "reviewer2",
          needsConfirmation: false,
        },
      ];

      const summary = getCommentSummary(comments);

      expect(summary).toContain("Found 2 actionable comment(s)");
      expect(summary).toContain("src/main.ts:42");
      expect(summary).toContain("Fix the bug");
    });

    it("should return message for empty array", () => {
      const summary = getCommentSummary([]);

      expect(summary).toBe("No actionable comments");
    });
  });
});
