/**
 * 错误分类模块
 *
 * 解析 CI 日志，定位错误原因并分类
 */

export type ErrorType =
  | "test_failure"
  | "compile_error"
  | "lint_error"
  | "dependency_error"
  | "type_error"
  | "build_error"
  | "timeout_error"
  | "unknown";

export type ErrorLocation = {
  filePath?: string;
  line?: number;
  column?: number;
  startLine?: number;
  endLine?: number;
};

export type ClassifiedError = {
  type: ErrorType;
  message: string;
  summary: string;
  locations: ErrorLocation[];
  rawError: string;
  suggestions?: string[];
  context?: {
    testName?: string;
    suiteName?: string;
    command?: string;
    exitCode?: number;
  };
};

// 错误匹配模式
const ERROR_PATTERNS = {
  // TypeScript 类型错误
  type_error: [
    {
      pattern:
        /error TS(\d+):\s*(.+?)\s+at\s+['"]?([^'"\s]+)['"]?\s*\((\d+),(\d+)\)/g,
      extractor: (match: RegExpMatchArray) => ({
        message: `TS${match[1]}: ${match[2]}`,
        filePath: match[3],
        line: parseInt(match[4], 10),
        column: parseInt(match[5], 10),
        code: match[1],
      }),
    },
    {
      pattern: /(.+?)\((\d+),(\d+)\):\s*error TS(\d+):\s*(.+)/g,
      extractor: (match: RegExpMatchArray) => ({
        filePath: match[1],
        line: parseInt(match[2], 10),
        column: parseInt(match[3], 10),
        code: match[4],
        message: `TS${match[4]}: ${match[5]}`,
      }),
    },
  ],
  // 测试失败
  test_failure: [
    {
      // Jest/Vitest 格式
      pattern:
        /FAIL\s+(.+?\.(test|spec)\.[jt]sx?)[\s\S]*?●\s+(.+?)\s*✕[\s\S]*?at\s+(?:Object\.)?<anonymous>\s+\((.+?):(\d+):(\d+)\)/g,
      extractor: (match: RegExpMatchArray) => ({
        filePath: match[1],
        testName: match[3],
        line: parseInt(match[5], 10),
        column: parseInt(match[6], 10),
      }),
    },
    {
      // Jest expect 错误
      pattern:
        /expect\((.+?)\)\.(.+?)\s+[\s\S]*?at\s+(?:Object\.)?<anonymous>\s+\((.+?):(\d+):(\d+)\)/g,
      extractor: (match: RegExpMatchArray) => ({
        message: `expect(${match[1]}).${match[2]}`,
        filePath: match[3],
        line: parseInt(match[4], 10),
        column: parseInt(match[5], 10),
      }),
    },
    {
      // Mocha 格式
      pattern:
        /\d+\)\s+(.+?)[\s\S]*?at\s+(?:Context\.)?<anonymous>\s+\((.+?):(\d+):(\d+)\)/g,
      extractor: (match: RegExpMatchArray) => ({
        testName: match[1],
        filePath: match[2],
        line: parseInt(match[3], 10),
        column: parseInt(match[4], 10),
      }),
    },
    {
      // 通用测试失败
      pattern:
        /FAILED\s+(.+?\.(test|spec)\.[jt]sx?)/g,
      extractor: (match: RegExpMatchArray) => ({
        filePath: match[1],
      }),
    },
    {
      // Assertion Error
      pattern:
        /AssertionError[:\s]+(.+?)[\s\S]*?at\s+.+?\s+\((.+?):(\d+):(\d+)\)/g,
      extractor: (match: RegExpMatchArray) => ({
        message: match[1],
        filePath: match[2],
        line: parseInt(match[3], 10),
        column: parseInt(match[4], 10),
      }),
    },
  ],
  // 编译错误
  compile_error: [
    {
      pattern:
        /(?:Error|error):\s*(.+?)\s+at\s+['"]?([^'"\s]+)['"]?\s*\((\d+):(\d+)\)/g,
      extractor: (match: RegExpMatchArray) => ({
        message: match[1],
        filePath: match[2],
        line: parseInt(match[3], 10),
        column: parseInt(match[4], 10),
      }),
    },
    {
      pattern:
        /(.+?):(\d+):(\d+):\s*(?:error|Error):\s*(.+)/g,
      extractor: (match: RegExpMatchArray) => ({
        filePath: match[1],
        line: parseInt(match[2], 10),
        column: parseInt(match[3], 10),
        message: match[4],
      }),
    },
  ],
  // Lint 错误
  lint_error: [
    {
      // ESLint 格式
      pattern:
        /(.+?):(\d+):(\d+):\s+(error|warning)\s+([^\s]+)\s+(.+?)\s+\[([^\]]+)\]/g,
      extractor: (match: RegExpMatchArray) => ({
        filePath: match[1],
        line: parseInt(match[2], 10),
        column: parseInt(match[3], 10),
        severity: match[4],
        ruleId: match[5],
        message: match[6],
      }),
    },
    {
      pattern:
        /(.+?):(\d+):(\d+):\s+error\s+(.+?)\s*\((.+?)\)/g,
      extractor: (match: RegExpMatchArray) => ({
        filePath: match[1],
        line: parseInt(match[2], 10),
        column: parseInt(match[3], 10),
        message: match[4],
        ruleId: match[5],
      }),
    },
  ],
  // 依赖安装错误
  dependency_error: [
    {
      // npm ERESOLVE error - match both -> and →
      pattern:
        /npm ERR!.*?ERESOLVE[\s\S]*?Could not resolve dependency:[\s\S]*?([^\-\n→]+)\s*(?:->|→)\s*([^\n]+)/g,
      extractor: (match: RegExpMatchArray) => ({
        message: `Could not resolve dependency: ${match[1].trim()} -> ${match[2].trim()}`,
      }),
    },
    {
      // npm dependency resolution error - single line format
      pattern:
        /npm ERR!\s*(\S+)\s*(?:->|→)\s*(\S+)/g,
      extractor: (match: RegExpMatchArray) => ({
        message: `Could not resolve dependency: ${match[1].trim()} -> ${match[2].trim()}`,
      }),
    },
    {
      pattern:
        /npm ERR!.*?404 Not Found - GET https?:\/\/registry\.[^\s]+\s*-?\s*(.+)/g,
      extractor: (match: RegExpMatchArray) => ({
        message: `Package not found: ${match[1].trim()}`,
      }),
    },
    {
      pattern:
        /pnpm ERR!.*?ERR_PNPM_NO_MATCHING_VERSION[\s\S]*?(?:No matching version found for|Cannot find package)\s+(['"]?[^'"\n]+['"]?)/g,
      extractor: (match: RegExpMatchArray) => ({
        message: `No matching version found: ${match[1].trim()}`,
      }),
    },
    {
      pattern:
        /yarn (?:error|ERROR|fail).*?Couldn't find any versions for "([^"]+)"/g,
      extractor: (match: RegExpMatchArray) => ({
        message: `Couldn't find version for: ${match[1]}`,
      }),
    },
    {
      pattern:
        /error: failed to download `([^`]+)`/g,
      extractor: (match: RegExpMatchArray) => ({
        message: `Failed to download: ${match[1]}`,
      }),
    },
  ],
  // 构建错误
  build_error: [
    {
      pattern:
        /Build failed with (\d+) errors?/g,
      extractor: (match: RegExpMatchArray) => ({
        message: `Build failed with ${match[1]} errors`,
        exitCode: parseInt(match[1], 10),
      }),
    },
    {
      pattern:
        /Error:\s*Build failed/g,
      extractor: () => ({
        message: "Build failed",
      }),
    },
    {
      pattern:
        /FATAL ERROR[:\s]+(.+?)(?:\n|$)/g,
      extractor: (match: RegExpMatchArray) => ({
        message: match[1].trim(),
      }),
    },
  ],
  // 超时错误
  timeout_error: [
    {
      pattern:
        /Timeout(?:Error)?[:\s]+(.+?)(?:\n|$)/g,
      extractor: (match: RegExpMatchArray) => ({
        message: match[1].trim(),
      }),
    },
    {
      pattern:
        /Test timed out after (\d+) (ms|seconds?)/gi,
      extractor: (match: RegExpMatchArray) => ({
        message: `Test timed out after ${match[1]} ${match[2]}`,
      }),
    },
    {
      pattern:
        /Error: Timeout of (\d+)ms exceeded/g,
      extractor: (match: RegExpMatchArray) => ({
        message: `Timeout of ${match[1]}ms exceeded`,
      }),
    },
  ],
};

/**
 * 从日志中提取错误段落
 */
function extractErrorSections(log: string): string[] {
  const sections: string[] = [];

  // 查找明显的错误标记
  const errorMarkers = [
    /##\[error\]/gi,
    /Error:/gi,
    /ERROR:/gi,
    /FAILED/gi,
    /FAIL\s+\(/gi,
    /npm ERR!/gi,
    /pnpm ERR!/gi,
    /yarn error/gi,
    /fatal:/gi,
    /FATAL/gi,
  ];

  // 连续行错误标记（这些标记的连续行应该被合并到一个段落中）
  const continuousMarkers = [
    /npm ERR!/gi,
    /pnpm ERR!/gi,
    /yarn /gi,
  ];

  const lines = log.split("\n");
  let currentSection: string[] = [];
  let inErrorSection = false;
  let errorStartLine = 0;
  let lastMarkerType: RegExp | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const isErrorLine = errorMarkers.some((marker) => {
      marker.lastIndex = 0;
      return marker.test(line);
    });

    // 检查是否是连续行错误类型
    const isContinuousType = continuousMarkers.some((marker) => {
      marker.lastIndex = 0;
      return marker.test(line);
    });

    if (isErrorLine && !inErrorSection) {
      inErrorSection = true;
      errorStartLine = i;
      currentSection = [line];
      if (isContinuousType) {
        lastMarkerType = continuousMarkers.find((marker) => {
          marker.lastIndex = 0;
          return marker.test(line);
        }) || null;
      } else {
        lastMarkerType = null;
      }
    } else if (isErrorLine && inErrorSection) {
      // 检查是否是同类型的连续错误（如连续的 npm ERR! 行）
      const sameContinuousType = lastMarkerType && isContinuousType &&
        continuousMarkers.some((marker) => {
          marker.lastIndex = 0;
          return marker.test(line) && lastMarkerType?.source === marker.source;
        });

      if (sameContinuousType) {
        // 同类型的连续错误行，合并到当前段落
        currentSection.push(line);
      } else {
        // 不同类型的错误，保存当前段落并开始新的
        if (currentSection.length > 0) {
          sections.push(currentSection.join("\n"));
        }
        currentSection = [line];
        errorStartLine = i;
        if (isContinuousType) {
          lastMarkerType = continuousMarkers.find((marker) => {
            marker.lastIndex = 0;
            return marker.test(line);
          }) || null;
        } else {
          lastMarkerType = null;
        }
      }
    } else if (inErrorSection) {
      currentSection.push(line);
      // 检查是否应该结束当前段落
      if (currentSection.length > 50 || (line.trim() === "" && currentSection.length > 5)) {
        sections.push(currentSection.join("\n"));
        currentSection = [];
        inErrorSection = false;
        lastMarkerType = null;
      }
    }
  }

  // 保存最后一个段落
  if (currentSection.length > 0) {
    sections.push(currentSection.join("\n"));
  }

  return sections;
}

/**
 * 尝试匹配错误模式
 */
function matchErrorPattern(
  errorText: string,
  errorType: Exclude<ErrorType, "unknown">,
): Array<{
  match: RegExpMatchArray;
  extractor: (m: RegExpMatchArray) => Record<string, unknown>;
  pattern: RegExp;
}> {
  const patterns = ERROR_PATTERNS[errorType];
  if (!patterns) return [];

  const results: Array<{
    match: RegExpMatchArray;
    extractor: (m: RegExpMatchArray) => Record<string, unknown>;
    pattern: RegExp;
  }> = [];

  for (const { pattern, extractor } of patterns) {
    // 重置正则表达式的 lastIndex
    pattern.lastIndex = 0;
    const matches = errorText.matchAll(pattern);
    for (const match of matches) {
      results.push({ match, extractor, pattern });
    }
  }

  return results;
}

/**
 * 分类单个错误段落
 */
function classifySection(section: string): ClassifiedError | null {
  // 按优先级尝试各种错误类型
  const typeOrder: Array<Exclude<ErrorType, "unknown">> = [
    "test_failure",
    "type_error",
    "compile_error",
    "lint_error",
    "dependency_error",
    "build_error",
    "timeout_error",
  ];

  for (const errorType of typeOrder) {
    const matches = matchErrorPattern(section, errorType);
    if (matches.length > 0) {
      const { match, extractor } = matches[0];
      const extracted = extractor(match);

      return {
        type: errorType,
        message:
          (extracted.message as string) ||
          (extracted.testName as string) ||
          "Unknown error",
        summary: createSummary(errorType, extracted),
        locations: [
          {
            filePath: extracted.filePath as string | undefined,
            line: extracted.line as number | undefined,
            column: extracted.column as number | undefined,
          },
        ],
        rawError: section,
        suggestions: createSuggestions(errorType, extracted),
        context: {
          testName: extracted.testName as string | undefined,
          suiteName: extracted.suiteName as string | undefined,
          ruleId: (extracted as Record<string, unknown>).ruleId as string | undefined,
          code: (extracted as Record<string, unknown>).code as string | undefined,
        },
      };
    }
  }

  // 没有匹配的模式，返回通用错误
  return {
    type: "unknown",
    message: extractGenericErrorMessage(section),
    summary: extractGenericErrorMessage(section).slice(0, 200),
    locations: [],
    rawError: section,
  };
}

/**
 * 创建错误摘要
 */
function createSummary(
  errorType: Exclude<ErrorType, "unknown">,
  extracted: Record<string, unknown>,
): string {
  switch (errorType) {
    case "test_failure":
      return `Test failure: ${extracted.testName || extracted.message || "unknown test"}`;
    case "type_error":
      return `Type error: TS${(extracted as Record<string, unknown>).code || "unknown"} - ${extracted.message || ""}`;
    case "compile_error":
      return `Compile error: ${extracted.message || "unknown"}`;
    case "lint_error":
      return `Lint error: ${(extracted as Record<string, unknown>).ruleId || "unknown rule"} - ${extracted.message || ""}`;
    case "dependency_error":
      return `Dependency error: ${extracted.message || "unknown"}`;
    case "build_error":
      return `Build error: ${extracted.message || "unknown"}`;
    case "timeout_error":
      return `Timeout: ${extracted.message || "unknown"}`;
    default:
      return "Unknown error";
  }
}

/**
 * 创建修复建议
 */
function createSuggestions(
  errorType: Exclude<ErrorType, "unknown">,
  extracted: Record<string, unknown>,
): string[] {
  const suggestions: string[] = [];

  switch (errorType) {
    case "test_failure":
      suggestions.push("检查测试断言是否正确");
      suggestions.push("验证测试数据是否符合预期");
      if (extracted.filePath) {
        suggestions.push(`查看文件 ${extracted.filePath}:${extracted.line || 1}`);
      }
      break;
    case "type_error":
      suggestions.push("检查类型定义是否正确");
      suggestions.push("验证类型导入是否完整");
      if ((extracted as Record<string, unknown>).code) {
        suggestions.push(`参考 TypeScript 错误码 TS${(extracted as Record<string, unknown>).code}`);
      }
      break;
    case "lint_error":
      suggestions.push("根据规则修复代码风格问题");
      if ((extracted as Record<string, unknown>).ruleId) {
        suggestions.push(`参考 ESLint 规则: ${(extracted as Record<string, unknown>).ruleId}`);
      }
      break;
    case "dependency_error":
      suggestions.push("检查 package.json 中的依赖版本");
      suggestions.push("尝试删除 node_modules 并重新安装");
      suggestions.push("检查是否有版本冲突");
      break;
    case "compile_error":
      suggestions.push("检查语法错误");
      suggestions.push("验证导入路径是否正确");
      break;
    case "build_error":
      suggestions.push("检查构建配置");
      suggestions.push("验证环境变量是否正确设置");
      break;
    case "timeout_error":
      suggestions.push("增加超时时间");
      suggestions.push("优化性能瓶颈");
      break;
  }

  return suggestions;
}

/**
 * 提取通用错误消息
 */
function extractGenericErrorMessage(section: string): string {
  // 移除 ANSI 颜色代码
  const cleanSection = section.replace(/\x1b\[[0-9;]*m/g, "");

  // 查找第一个看起来像错误消息的行
  const lines = cleanSection.split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (
      trimmed.length > 10 &&
      !trimmed.startsWith("#") &&
      !trimmed.startsWith("at ") &&
      !trimmed.startsWith("    at")
    ) {
      return trimmed.slice(0, 500);
    }
  }

  return cleanSection.slice(0, 500);
}

/**
 * 分类 CI 错误
 *
 * @param log CI 日志内容
 * @returns 分类后的错误列表
 */
export function classifyError(log: string): ClassifiedError[] {
  const errors: ClassifiedError[] = [];

  // 提取错误段落
  const sections = extractErrorSections(log);

  if (sections.length === 0) {
    // 如果没有找到明显的错误段落，尝试解析整个日志
    const fallbackError = classifySection(log);
    if (fallbackError) {
      errors.push(fallbackError);
    }
  } else {
    // 分类每个错误段落
    for (const section of sections) {
      const classified = classifySection(section);
      if (classified) {
        // 避免重复的错误
        const isDuplicate = errors.some(
          (e) =>
            e.type === classified.type &&
            e.message === classified.message &&
            e.locations[0]?.filePath === classified.locations[0]?.filePath &&
            e.locations[0]?.line === classified.locations[0]?.line,
        );
        if (!isDuplicate) {
          errors.push(classified);
        }
      }
    }
  }

  return errors;
}

/**
 * 获取最高优先级的错误
 */
export function getPrimaryError(errors: ClassifiedError[]): ClassifiedError | null {
  if (errors.length === 0) return null;

  const priority: ErrorType[] = [
    "test_failure",
    "type_error",
    "compile_error",
    "lint_error",
    "dependency_error",
    "build_error",
    "timeout_error",
    "unknown",
  ];

  // 按优先级排序
  const sorted = [...errors].sort((a, b) => {
    const aPriority = priority.indexOf(a.type);
    const bPriority = priority.indexOf(b.type);
    return aPriority - bPriority;
  });

  return sorted[0];
}

/**
 * 格式化错误信息用于派发任务
 */
export function formatErrorForDispatch(error: ClassifiedError): string {
  const lines: string[] = [];

  lines.push(`## CI Error Analysis`);
  lines.push("");
  lines.push(`**Error Type:** ${error.type}`);
  lines.push(`**Message:** ${error.message}`);
  lines.push("");

  if (error.locations.length > 0 && error.locations[0].filePath) {
    lines.push(`**File:** ${error.locations[0].filePath}`);
    if (error.locations[0].line) {
      lines.push(`**Line:** ${error.locations[0].line}`);
    }
    lines.push("");
  }

  if (error.context?.testName) {
    lines.push(`**Test:** ${error.context.testName}`);
    lines.push("");
  }

  if (error.suggestions && error.suggestions.length > 0) {
    lines.push(`**Suggestions:**`);
    for (const suggestion of error.suggestions) {
      lines.push(`- ${suggestion}`);
    }
    lines.push("");
  }

  lines.push(`**Raw Error:**`);
  lines.push("```");
  lines.push(error.rawError.slice(0, 2000));
  lines.push("```");

  return lines.join("\n");
}
