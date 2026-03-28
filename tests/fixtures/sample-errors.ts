/**
 * 测试数据 Fixtures
 *
 * 提供测试用的 CI 日志样本和 Review 评论样本
 */

// CI 日志样本
export const CI_LOG_SAMPLES = {
  typescriptTypeError: `
src/utils/helper.ts(15,5): error TS2322: Type 'string' is not assignable to type 'number'.

  13 | function calculateTotal(price: number) {
  14 |   const tax = "0.1";
> 15 |   return price * (1 + tax);
     |     ^
  16 | }
`,

  jestTestFailure: `
FAIL src/components/Button.test.tsx
  ● Button › renders correctly

    expect(received).toMatchSnapshot()
    Received:

    - "Button"
    + "Button Updated"

      23 |     render(<Button />);
      24 |     expect(screen.getByText('Button')).toMatchSnapshot();
    > 25 |   });
         |   ^
`,

  eslintError: `
src/components/App.tsx
  42:10  error  'unusedVar' is defined but never used  no-unused-vars
  55:5   error  Unexpected console statement        no-console

✖ 2 problems (2 errors, 0 warnings)
`,

  npmDependencyError: `
npm ERR! code ERESOLVE
npm ERR! ERESOLVE unable to resolve dependency tree
npm ERR!
npm ERR! While resolving: my-project@1.0.0
npm ERR! Found: react@17.0.0
npm ERR! Could not resolve dependency:
npm ERR! peer react@"^18.0.0" from react-dom@18.0.0
`,

  buildError: `
> build
> vite build

vite v5.0.0 building for production...
✓ 100 modules transformed.
error during build:
Error: Build failed with 5 errors.
`,

  timeoutError: `
Timeout - Async callback was not invoked within the 5000ms timeout specified by jest.setTimeout.

  at Timeout.callback [as _onTimeout] (node_modules/jest/build/jest.js:134:13)
`,

  multipleErrors: `
##[error] Build failed

src/App.tsx:10:5: error TS2322: Type 'string' is not assignable to type 'number'.

FAIL src/App.test.tsx
 ● test case ✕
   expect(true).toBe(false)

npm ERR! 404 Not Found - GET https://registry.npmjs.org/nonexistent-package
`,
};

// Review 评论样本
export const REVIEW_COMMENT_SAMPLES = {
  changeRequest: {
    id: 1,
    body: "Please change this variable name to be more descriptive",
    path: "src/utils.ts",
    line: 42,
    user: { login: "senior-dev" },
  },

  changeRequestChinese: {
    id: 2,
    body: "请修改这里的逻辑，确保边界情况被处理",
    path: "src/handler.ts",
    line: 15,
    user: { login: "reviewer-cn" },
  },

  question: {
    id: 3,
    body: "Why did you choose this approach? Is there a specific reason?",
    user: { login: "curious-dev" },
  },

  approval: {
    id: 4,
    body: "LGTM! Great work on this feature.",
    user: { login: "approver" },
  },

  discussion: {
    id: 5,
    body: "Maybe we could use a Map instead of an object here for better performance?",
    user: { login: "performance-guru" },
  },

  nitpick: {
    id: 6,
    body: "nit: minor formatting issue, optional to fix",
    path: "src/format.ts",
    line: 10,
    user: { login: "style-police" },
  },

  critical: {
    id: 7,
    body: "Critical: This is a security vulnerability, must fix before merging!",
    path: "src/auth.ts",
    line: 50,
    user: { login: "security-team" },
  },

  codeSuggestion: {
    id: 8,
    body: `\`\`\`suggestion
const newValue = oldValue * 2;
\`\`\`

This would be more efficient.`,
    path: "src/calc.ts",
    line: 20,
    user: { login: "optimizer" },
  },

  botComment: {
    id: 9,
    body: "This PR is ready for review",
    user: { login: "dependabot[bot]" },
  },

  longComment: {
    id: 10,
    body: `
This is a comprehensive review of the changes you've made. Let me break down my concerns:

1. **Architecture**: The current approach might lead to scalability issues. Consider using a message queue.

2. **Performance**: The database queries could be optimized. I noticed several N+1 query patterns.

3. **Testing**: We need more integration tests to cover the edge cases.

4. **Documentation**: Please add JSDoc comments to the public API methods.

5. **Security**: Make sure to sanitize user inputs before passing them to the database.

Let's discuss these points in our next team meeting.
`.repeat(3), // Make it long enough to trigger confirmation
    user: { login: "thorough-reviewer" },
  },
};

// GitHub Webhook 事件样本
export const WEBHOOK_EVENT_SAMPLES = {
  checkRunFailed: {
    action: "completed",
    check_run: {
      id: 12345,
      name: "CI / Test",
      status: "completed",
      conclusion: "failure",
      output: {
        title: "Test Failure",
        summary: "2 tests failed",
        text: "See full logs...",
      },
      pull_requests: [
        {
          number: 42,
          base: {
            repo: {
              full_name: "owner/repo",
            },
          },
        },
      ],
      head_sha: "abc123",
    },
    repository: {
      full_name: "owner/repo",
    },
  },

  pullRequestReviewChangesRequested: {
    action: "submitted",
    pull_request_review: {
      id: 67890,
      state: "changes_requested",
      body: "Please address the security concerns",
      user: { login: "security-reviewer" },
    },
    pull_request: {
      number: 42,
      base: {
        repo: { full_name: "owner/repo" },
        ref: "main",
        sha: "abc123",
      },
      head: {
        ref: "feature/secure-auth",
        sha: "def456",
      },
    },
    repository: {
      full_name: "owner/repo",
    },
  },
};
