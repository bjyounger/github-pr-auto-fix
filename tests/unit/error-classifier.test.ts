/**
 * 错误分类模块单元测试
 *
 * 测试 error-classifier.ts 的各种错误模式识别能力
 */

import { describe, it, expect } from "vitest";
import {
  classifyError,
  getPrimaryError,
  formatErrorForDispatch,
  type ClassifiedError,
} from "../../lib/error-classifier.js";

describe("error-classifier", () => {
  describe("classifyError", () => {
    describe("TypeScript type errors", () => {
      it("should classify TypeScript type error", () => {
        const log = `
src/utils/helper.ts(15,5): error TS2322: Type 'string' is not assignable to type 'number'.
`;
        const errors = classifyError(log);

        expect(errors.length).toBeGreaterThan(0);
        expect(errors[0].type).toBe("type_error");
        expect(errors[0].message).toContain("TS2322");
        expect(errors[0].locations[0].filePath).toBe("src/utils/helper.ts");
        expect(errors[0].locations[0].line).toBe(15);
        expect(errors[0].locations[0].column).toBe(5);
      });

      it("should handle alternative TypeScript error format", () => {
        const log = `
error TS2345: Argument of type 'string' is not assignable to parameter of type 'number' at 'src/index.ts' (20,10)
`;
        const errors = classifyError(log);

        expect(errors.length).toBeGreaterThan(0);
        expect(errors[0].type).toBe("type_error");
      });
    });

    describe("Test failures", () => {
      it("should classify Jest test failure", () => {
        const log = `
FAIL src/components/Button.test.tsx
 ● Button renders correctly ✕
   expect(received).toMatchSnapshot()
   at Object.<anonymous> (src/components/Button.test.tsx:25:12)
`;
        const errors = classifyError(log);

        expect(errors.length).toBeGreaterThan(0);
        expect(errors[0].type).toBe("test_failure");
        expect(errors[0].context?.testName).toBeDefined();
      });

      it("should classify assertion error", () => {
        const log = `
AssertionError: expected 1 to equal 2
    at Context.<anonymous> (test/math.test.ts:10:5)
`;
        const errors = classifyError(log);

        expect(errors.length).toBeGreaterThan(0);
        expect(errors[0].type).toBe("test_failure");
        expect(errors[0].locations[0].filePath).toBe("test/math.test.ts");
        expect(errors[0].locations[0].line).toBe(10);
      });

      it("should classify generic test failure", () => {
        const log = `
FAILED src/api/user.test.ts
`;
        const errors = classifyError(log);

        expect(errors.length).toBeGreaterThan(0);
        expect(errors[0].type).toBe("test_failure");
        expect(errors[0].locations[0].filePath).toBe("src/api/user.test.ts");
      });
    });

    describe("Lint errors", () => {
      it("should classify ESLint error", () => {
        const log = `
src/components/App.tsx:42:10: error no-unused-vars 'x' is defined but never used [eslint/no-unused-vars]
`;
        const errors = classifyError(log);

        expect(errors.length).toBeGreaterThan(0);
        expect(errors[0].type).toBe("lint_error");
        expect(errors[0].locations[0].filePath).toBe("src/components/App.tsx");
        expect(errors[0].locations[0].line).toBe(42);
      });

      it("should handle alternative ESLint format", () => {
        const log = `
src/utils/format.ts:15:5: error Missing semicolon (semi)
`;
        const errors = classifyError(log);

        expect(errors.length).toBeGreaterThan(0);
        expect(errors[0].type).toBe("lint_error");
      });
    });

    describe("Dependency errors", () => {
      it("should classify npm dependency resolution error", () => {
        const log = `
npm ERR! ERESOLVE unable to resolve dependency tree
npm ERR! Could not resolve dependency:
npm ERR! react@18.0.0 -> react-dom@18.2.0
`;
        const errors = classifyError(log);

        expect(errors.length).toBeGreaterThan(0);
        expect(errors[0].type).toBe("dependency_error");
      });

      it("should classify package not found error", () => {
        const log = `
npm ERR! 404 Not Found - GET https://registry.npmjs.org/nonexistent-package
`;
        const errors = classifyError(log);

        expect(errors.length).toBeGreaterThan(0);
        expect(errors[0].type).toBe("dependency_error");
        expect(errors[0].message).toContain("not found");
      });

      it("should classify pnpm version error", () => {
        const log = `
pnpm ERR! ERR_PNPM_NO_MATCHING_VERSION No matching version found for 'some-package@99.99.99'
`;
        const errors = classifyError(log);

        expect(errors.length).toBeGreaterThan(0);
        expect(errors[0].type).toBe("dependency_error");
      });
    });

    describe("Build errors", () => {
      it("should classify build failed error", () => {
        const log = `
Build failed with 5 errors
`;
        const errors = classifyError(log);

        expect(errors.length).toBeGreaterThan(0);
        expect(errors[0].type).toBe("build_error");
      });

      it("should classify fatal build error", () => {
        const log = `
FATAL ERROR: JavaScript heap out of memory
`;
        const errors = classifyError(log);

        expect(errors.length).toBeGreaterThan(0);
        expect(errors[0].type).toBe("build_error");
        expect(errors[0].message).toContain("heap");
      });
    });

    describe("Timeout errors", () => {
      it("should classify test timeout error", () => {
        const log = `
Error: Timeout of 5000ms exceeded. For async tests and hooks, ensure "done()" is called.
`;
        const errors = classifyError(log);

        expect(errors.length).toBeGreaterThan(0);
        expect(errors[0].type).toBe("timeout_error");
        expect(errors[0].message).toContain("5000ms");
      });

      it("should classify generic timeout error", () => {
        const log = `
TimeoutError: Connection timed out after 30 seconds
`;
        const errors = classifyError(log);

        expect(errors.length).toBeGreaterThan(0);
        expect(errors[0].type).toBe("timeout_error");
      });
    });

    describe("Compile errors", () => {
      it("should classify compile error", () => {
        const log = `
Error: Unexpected token at 'src/main.ts' (100:15)
`;
        const errors = classifyError(log);

        expect(errors.length).toBeGreaterThan(0);
        expect(errors[0].type).toBe("compile_error");
      });

      it("should handle file:line:col format", () => {
        const log = `
src/parser.ts:50:8: error: Unexpected end of input
`;
        const errors = classifyError(log);

        expect(errors.length).toBeGreaterThan(0);
        expect(errors[0].type).toBe("compile_error");
        expect(errors[0].locations[0].filePath).toBe("src/parser.ts");
        expect(errors[0].locations[0].line).toBe(50);
      });
    });

    describe("Unknown errors", () => {
      it("should return unknown for unrecognized error format", () => {
        const log = `
Something went wrong but I don't know what
`;
        const errors = classifyError(log);

        expect(errors.length).toBeGreaterThan(0);
        expect(errors[0].type).toBe("unknown");
      });
    });

    describe("Multiple errors", () => {
      it("should extract multiple errors from log", () => {
        const log = `
##[error] Build failed

src/App.tsx:10:5: error TS2322: Type 'string' is not assignable to type 'number'.

FAIL src/App.test.tsx
 ● test case ✕

npm ERR! 404 Not Found
`;
        const errors = classifyError(log);

        expect(errors.length).toBeGreaterThan(1);
      });

      it("should deduplicate similar errors", () => {
        const log = `
src/App.tsx:10:5: error TS2322: Type 'string' is not assignable to type 'number'.
src/App.tsx:10:5: error TS2322: Type 'string' is not assignable to type 'number'.
`;
        const errors = classifyError(log);

        // Should only have one unique error
        const uniqueErrors = errors.filter(
          (e) =>
            e.type === "type_error" &&
            e.locations[0]?.filePath === "src/App.tsx" &&
            e.locations[0]?.line === 10
        );
        expect(uniqueErrors.length).toBeLessThanOrEqual(1);
      });
    });
  });

  describe("getPrimaryError", () => {
    it("should return null for empty array", () => {
      expect(getPrimaryError([])).toBeNull();
    });

    it("should return first error by priority", () => {
      const errors: ClassifiedError[] = [
        {
          type: "lint_error",
          message: "Lint error",
          summary: "Lint",
          locations: [],
          rawError: "lint",
        },
        {
          type: "test_failure",
          message: "Test failed",
          summary: "Test",
          locations: [],
          rawError: "test",
        },
        {
          type: "dependency_error",
          message: "Dependency issue",
          summary: "Dep",
          locations: [],
          rawError: "dep",
        },
      ];

      const primary = getPrimaryError(errors);
      expect(primary?.type).toBe("test_failure"); // test_failure has higher priority
    });
  });

  describe("formatErrorForDispatch", () => {
    it("should format error for dispatch", () => {
      const error: ClassifiedError = {
        type: "type_error",
        message: "Type mismatch",
        summary: "Type error: TS2322 - Type mismatch",
        locations: [{ filePath: "src/App.tsx", line: 10, column: 5 }],
        rawError: "Full error log...",
        suggestions: ["Check type definitions", "Verify imports"],
        context: { code: "2322" },
      };

      const formatted = formatErrorForDispatch(error);

      expect(formatted).toContain("## CI Error Analysis");
      expect(formatted).toContain("**Error Type:** type_error");
      expect(formatted).toContain("**Message:** Type mismatch");
      expect(formatted).toContain("**File:** src/App.tsx");
      expect(formatted).toContain("**Line:** 10");
      expect(formatted).toContain("- Check type definitions");
      expect(formatted).toContain("```");
    });

    it("should handle error without location", () => {
      const error: ClassifiedError = {
        type: "dependency_error",
        message: "Package not found",
        summary: "Dependency error",
        locations: [],
        rawError: "npm error...",
      };

      const formatted = formatErrorForDispatch(error);

      expect(formatted).toContain("**Error Type:** dependency_error");
      expect(formatted).not.toContain("**File:**");
    });
  });
});
