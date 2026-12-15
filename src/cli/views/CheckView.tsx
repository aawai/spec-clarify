import { Box, Text } from "ink";
import { suggestAssetGlobs } from "../../assets.js";
import { checkWorkspace, type CheckDiagnostic, type CheckResult } from "../../check.js";
import type { ProjectConfig, Workspace } from "../../project.js";
import { Callout, DataTable } from "../ui/primitives.js";
import { COLORS, renderProgressBar, SYMBOLS } from "../ui/theme.js";

export interface CheckViewProps {
  config: ProjectConfig;
  configPath: string;
  workspace: Workspace;
  result?: CheckResult;
  strict?: boolean;
}

const BAR_WIDTH = 14;

function summarizeDiagnosticCodes(diags: readonly CheckDiagnostic[]): string {
  const counts = new Map<string, number>();
  for (const diag of diags) {
    counts.set(diag.code, (counts.get(diag.code) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([code, count]) => `${code} ×${count}`)
    .join(" · ");
}

export function CheckView({ config, configPath, workspace, result, strict }: CheckViewProps) {
  const report = result ?? checkWorkspace(config, workspace);
  const { review, reviews, documents, assets } = workspace;
  const sourceDocCount = documents.length - reviews.length;
  const revisionFiles = documents.reduce((sum, doc) => sum + (doc.revisions?.length ?? 0), 0);
  const revisionNote = config.revisions.length
    ? `、${config.revisions.length} 个修订集（${revisionFiles} 份修订文件）`
    : "";
  const configuredAssets = assets.filter((asset) => asset.source !== "referenced");
  const fallbackAssets = assets.filter((asset) => asset.source === "referenced");
  const assetNote =
    assets.length === 0
      ? ""
      : fallbackAssets.length === 0
        ? `、${assets.length} 份文件资源`
        : configuredAssets.length === 0
          ? `、${fallbackAssets.length} 份引用兜底资源`
          : `、${assets.length} 份文件资源（含 ${fallbackAssets.length} 份引用兜底）`;
  const suggestedGlobs =
    fallbackAssets.length > 0 ? suggestAssetGlobs(fallbackAssets.map((asset) => asset.path)) : [];
  const sampleFallbackPaths = fallbackAssets.slice(0, 5);

  const groupRows = review.groups.map((group) => {
    const count = review.items.filter((item) => item.group === group).length;
    return { group, count };
  });
  const maxCount = Math.max(1, ...groupRows.map((entry) => entry.count));
  const showSource = reviews.length > 1;

  const severityCounts = [
    ...config.severities
      .map((sev) => ({
        name: sev,
        count: review.items.filter((item) => item.severity === sev).length,
      }))
      .filter((entry) => entry.count > 0),
    ...report.unknownSeverities.map((entry) => ({
      name: `${entry.name}（未配置）`,
      count: entry.count,
    })),
  ];

  const errorDiags = report.diagnostics.filter((d) => d.severity === "error");
  const warningDiags = report.diagnostics.filter(
    (d) => d.severity === "warning" && d.code !== "FALLBACK_ASSET",
  );
  const passed = strict ? report.strictOk : report.ok;

  const columns = [
    ...(showSource ? [{ key: "source", header: "审核文档" }] : []),
    { key: "group", header: "分组" },
    { key: "count", header: "条目", align: "right" as const, minWidth: 4 },
    { key: "bar", header: "分布" },
  ];

  const reviewTitleByPath = new Map(reviews.map((doc) => [doc.path, doc.title || doc.path]));

  const rows = groupRows.map(({ group, count }) => {
    const sourceTitle = reviewTitleByPath.get(group.source) ?? group.source;
    const groupName = showSource ? group.label : group.title;
    const bar = renderProgressBar(count, maxCount, BAR_WIDTH);
    return {
      ...(showSource
        ? { source: { text: sourceTitle, node: <Text dimColor>{sourceTitle}</Text> } }
        : {}),
      group: { text: groupName },
      count: { text: String(count), node: <Text bold>{String(count)}</Text> },
      bar: {
        text: bar,
        node: <Text color={COLORS.accent}>{bar}</Text>,
      },
    };
  });

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={1}>
        <Text bold color={passed ? COLORS.success : COLORS.error}>
          {passed
            ? `${SYMBOLS.ok} 校验通过`
            : `${SYMBOLS.fail} 校验未通过（${report.summary.errors} 个错误，${report.summary.warnings} 个警告）`}
        </Text>
        <Text dimColor>·</Text>
        <Text bold>{config.title}</Text>
        <Text dimColor>{`(${configPath})`}</Text>
      </Box>

      {rows.length > 0 ? (
        <Box marginTop={1}>
          <DataTable columns={columns} rows={rows} />
        </Box>
      ) : null}

      {severityCounts.length > 0 ? (
        <Box marginTop={1} flexDirection="row" gap={1}>
          <Text dimColor>严重度分布</Text>
          <Text>{severityCounts.map((entry) => `${entry.name} ${entry.count}`).join(" · ")}</Text>
        </Box>
      ) : null}

      <Box marginTop={1}>
        <Text>
          {`共 ${review.items.length} 个条目、${review.groups.length} 个分组；${reviews.length} 份审核文档、${sourceDocCount} 份源文档${revisionNote}${assetNote}`}
        </Text>
      </Box>

      {errorDiags.length > 0 ? (
        <Callout variant="error" title={`静态质检错误（${errorDiags.length}）`} marginTop={1}>
          {errorDiags.slice(0, 20).map((diag, idx) => (
            <Box key={`${diag.code}-${idx}`} flexDirection="column">
              <Text color={COLORS.error}>
                {`  ${SYMBOLS.fail} [${diag.code}] ${diag.file}${diag.line ? `:${diag.line}` : ""} ${diag.message}`}
              </Text>
              {diag.suggestion ? <Text dimColor>{`    建议：${diag.suggestion}`}</Text> : null}
            </Box>
          ))}
          {errorDiags.length > 20 ? (
            <Box flexDirection="column">
              <Text
                dimColor
              >{`  … 其余 ${errorDiags.length - 20} 项请加 --json 查看完整输出`}</Text>
              <Text dimColor>{`  按类型统计：${summarizeDiagnosticCodes(errorDiags)}`}</Text>
            </Box>
          ) : null}
        </Callout>
      ) : null}

      {warningDiags.length > 0 ? (
        <Callout variant="warning" title={`静态质检警告（${warningDiags.length}）`} marginTop={1}>
          {warningDiags.slice(0, 20).map((diag, idx) => (
            <Box key={`${diag.code}-${idx}`} flexDirection="column">
              <Text color={COLORS.warning}>
                {`  ${SYMBOLS.info} [${diag.code}] ${diag.file}${diag.line ? `:${diag.line}` : ""} ${diag.message}`}
              </Text>
              {diag.suggestion ? <Text dimColor>{`    建议：${diag.suggestion}`}</Text> : null}
            </Box>
          ))}
          {warningDiags.length > 20 ? (
            <Box flexDirection="column">
              <Text
                dimColor
              >{`  … 其余 ${warningDiags.length - 20} 项请加 --json 查看完整输出`}</Text>
              <Text dimColor>{`  按类型统计：${summarizeDiagnosticCodes(warningDiags)}`}</Text>
            </Box>
          ) : null}
        </Callout>
      ) : null}

      {fallbackAssets.length > 0 ? (
        <Callout variant="warning" title="存在未在配置 assets 中声明的引用资源" marginTop={1}>
          <Text>
            {`以下 ${fallbackAssets.length} 份文档引用的本地附件当前由运行时自动兜底加载，建议补充至 spec-clarify.config.json 的 assets（同时覆盖同目录未链接附件）：`}
          </Text>
          {sampleFallbackPaths.map((asset) => (
            <Text key={asset.path} dimColor>{`  ${SYMBOLS.info} ${asset.path}`}</Text>
          ))}
          {fallbackAssets.length > sampleFallbackPaths.length ? (
            <Text dimColor>{`  … 等共 ${fallbackAssets.length} 份`}</Text>
          ) : null}
          {suggestedGlobs.length > 0 ? (
            <Box marginTop={1}>
              <Text bold color={COLORS.accent}>
                {`建议配置："assets": ${JSON.stringify(suggestedGlobs)}`}
              </Text>
            </Box>
          ) : null}
        </Callout>
      ) : null}
    </Box>
  );
}
