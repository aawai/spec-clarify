import { Box, Text } from "ink";
import type { ProjectConfig, Workspace } from "../../project.js";
import { DataTable } from "../ui/primitives.js";
import { COLORS, SYMBOLS } from "../ui/theme.js";

export interface CheckViewProps {
  config: ProjectConfig;
  configPath: string;
  workspace: Workspace;
}

const BAR_WIDTH = 14;

function buildBar(count: number, maxCount: number): string {
  if (maxCount <= 0) return SYMBOLS.barEmpty.repeat(BAR_WIDTH);
  const filled = count === 0 ? 0 : Math.max(1, Math.round((count / maxCount) * BAR_WIDTH));
  return SYMBOLS.barFilled.repeat(filled) + SYMBOLS.barEmpty.repeat(BAR_WIDTH - filled);
}

export function CheckView({ config, configPath, workspace }: CheckViewProps) {
  const { review, reviews, documents, assets } = workspace;
  const sourceDocCount = documents.length - reviews.length;
  const revisionFiles = documents.reduce((sum, doc) => sum + (doc.revisions?.length ?? 0), 0);
  const revisionNote = config.revisions.length
    ? `、${config.revisions.length} 个修订集（${revisionFiles} 份修订文件）`
    : "";
  const assetNote = assets.length ? `、${assets.length} 份文件资源` : "";

  const groupRows = review.groups.map((group) => {
    const count = review.items.filter((item) => item.group === group).length;
    return { group, count };
  });
  const maxCount = Math.max(1, ...groupRows.map((entry) => entry.count));
  const showSource = reviews.length > 1;

  const severityCounts = config.severities
    .map((sev) => ({
      name: sev,
      count: review.items.filter((item) => item.severity === sev).length,
    }))
    .filter((entry) => entry.count > 0);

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
    const bar = buildBar(count, maxCount);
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
        <Text bold color={COLORS.success}>
          {`${SYMBOLS.ok} 校验通过`}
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
    </Box>
  );
}
