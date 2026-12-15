import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Box, Text } from "ink";
import { formatTime } from "../../export.js";
import type {
  DiffDocumentResult,
  GetItemResult,
  ListDocumentsResult,
  ListItemsResult,
} from "../../mcp/query.js";
import { Callout, DataTable } from "../ui/primitives.js";
import { COLORS, renderProgressBar, SYMBOLS, terminalLink } from "../ui/theme.js";

const BAR_WIDTH = 16;

export function StatusView({ result }: { result: ListItemsResult }) {
  const { summary, groups } = result;
  const pct = summary.total > 0 ? Math.round((summary.clarified / summary.total) * 100) : 100;

  const columns = [
    { key: "group", header: "分组" },
    { key: "done", header: "已澄清", align: "right" as const, minWidth: 6 },
    { key: "pending", header: "待处理", align: "right" as const, minWidth: 6 },
    { key: "bar", header: "进度" },
  ];

  const rows = groups.map((g) => {
    const bar = renderProgressBar(g.clarified, g.total, BAR_WIDTH);
    return {
      group: { text: g.label || g.title },
      done: { text: `${g.clarified}/${g.total}` },
      pending: {
        text: String(g.pending),
        node:
          g.pending > 0 ? (
            <Text color={COLORS.warning}>{String(g.pending)}</Text>
          ) : (
            <Text dimColor>0</Text>
          ),
      },
      bar: { text: bar, node: <Text color={COLORS.accent}>{bar}</Text> },
    };
  });

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={1}>
        <Text bold>{result.projectTitle}</Text>
        <Text dimColor>·</Text>
        <Text color={COLORS.accent}>
          {renderProgressBar(summary.clarified, summary.total, BAR_WIDTH)}
        </Text>
        <Text bold>{`${summary.clarified}/${summary.total} (${pct}%)`}</Text>
      </Box>

      <Box marginTop={1} flexDirection="row" gap={2}>
        <Text>{`未澄清 ${summary.open}`}</Text>
        <Text color={summary.stale > 0 ? COLORS.warning : undefined}>
          {`需复核 ${summary.stale}`}
        </Text>
        <Text color={summary.awaitingReply > 0 ? COLORS.accent : undefined}>
          {`待回复 ${summary.awaitingReply}`}
        </Text>
        <Text color={COLORS.success}>{`已落地 ${summary.applied}`}</Text>
        <Text color={summary.unappliedClarified > 0 ? COLORS.warning : undefined}>
          {`待落地 ${summary.unappliedClarified}`}
        </Text>
      </Box>

      {rows.length > 0 ? (
        <Box marginTop={1}>
          <DataTable columns={columns} rows={rows} />
        </Box>
      ) : null}

      {result.removedItemIds.length > 0 ? (
        <Box marginTop={1}>
          <Text dimColor>
            {`数据库另保留 ${result.removedItemIds.length} 条已从审核文档移除的历史记录`}
          </Text>
        </Box>
      ) : null}
    </Box>
  );
}

export function ListView({ result }: { result: ListItemsResult }) {
  if (result.items.length === 0) {
    return (
      <Box flexDirection="column">
        <Text
          dimColor
        >{`${SYMBOLS.dotOff} 当前筛选条件下无匹配条目（共 ${result.summary.total} 条）。`}</Text>
      </Box>
    );
  }

  const columns = [
    { key: "id", header: "编号", minWidth: 4 },
    { key: "severity", header: "严重度", minWidth: 4 },
    { key: "status", header: "状态", minWidth: 6 },
    { key: "assignee", header: "负责人", minWidth: 4 },
    { key: "title", header: "标题" },
  ];

  const rows = result.items.map((item) => {
    const flags = [
      item.statusLabel,
      item.awaitingReply ? "待回复" : "",
      item.applied ? "已落地" : "",
    ]
      .filter(Boolean)
      .join("·");
    const statusColor =
      item.status === "stale"
        ? COLORS.warning
        : item.status === "clarified"
          ? COLORS.success
          : undefined;
    return {
      id: { text: item.id, node: <Text bold>{item.id}</Text> },
      severity: { text: item.severity ?? "-" },
      status: {
        text: flags,
        node: <Text color={statusColor}>{flags}</Text>,
      },
      assignee: {
        text: item.assignee?.displayName ?? "-",
        node: item.assignee ? <Text>{item.assignee.displayName}</Text> : <Text dimColor>-</Text>,
      },
      title: { text: item.title },
    };
  });

  return (
    <Box flexDirection="column">
      <DataTable columns={columns} rows={rows} />
      <Box marginTop={1}>
        <Text dimColor>
          {`展示 ${result.items.length} / ${result.total} 条匹配项（项目共 ${result.summary.total} 条）`}
        </Text>
      </Box>
    </Box>
  );
}

export function ShowView({ items }: { items: GetItemResult[] }) {
  return (
    <Box flexDirection="column" gap={1}>
      {items.map((item) => {
        const latestClar = [...item.entries].reverse().find((e) => e.kind === "clarification");
        const statusParts = [
          item.statusLabel,
          item.awaitingReply ? "待回复" : undefined,
          item.applied ? "已落地" : undefined,
          item.severity ? `严重度：${item.severity}` : undefined,
          item.assignee ? `负责人：${item.assignee.displayName}` : undefined,
        ].filter(Boolean);

        return (
          <Box key={item.id} flexDirection="column" marginBottom={1}>
            <Box flexDirection="row" gap={1}>
              <Text bold color={COLORS.accent}>
                {item.id}
              </Text>
              <Text bold>{item.title ?? "（已从审核文档移除）"}</Text>
            </Box>
            {statusParts.length > 0 ? <Text dimColor>{statusParts.join(" · ")}</Text> : null}
            {item.group ? (
              <Text dimColor>
                {`分组：${item.group.title} · 来源：${terminalLink(
                  `${item.group.source}${item.line ? `:${item.line}` : ""}`,
                  pathToFileURL(resolve(item.group.source)).href,
                )}`}
              </Text>
            ) : null}

            {item.fields && item.fields.length > 0 ? (
              <Box flexDirection="column" marginTop={1}>
                {item.fields.map((f, i) => (
                  <Text key={`${f.label}-${i}`}>{`- ${f.label}：${f.value}`}</Text>
                ))}
              </Box>
            ) : null}

            {item.body ? (
              <Box marginTop={1}>
                <Text>{item.body}</Text>
              </Box>
            ) : null}

            {latestClar ? (
              <Callout
                variant="success"
                title={`当前澄清 #${latestClar.id} · ${latestClar.author}（${latestClar.roleLabel}） · ${formatTime(latestClar.createdAt)}`}
                marginTop={1}
              >
                <Text>{latestClar.body}</Text>
              </Callout>
            ) : (
              <Box marginTop={1}>
                <Text dimColor>尚未澄清</Text>
              </Box>
            )}

            {item.status === "stale" && item.staleDiff ? (
              <Callout variant="warning" title="条目内容变更对照（staleDiff）" marginTop={1}>
                {item.staleDiff.split("\n").map((line, idx) => {
                  const color =
                    line.startsWith("+++") || line.startsWith("---")
                      ? COLORS.muted
                      : line.startsWith("@@")
                        ? COLORS.accent
                        : line.startsWith("+")
                          ? COLORS.success
                          : line.startsWith("-")
                            ? COLORS.error
                            : undefined;
                  return (
                    <Text key={idx} color={color}>
                      {line}
                    </Text>
                  );
                })}
              </Callout>
            ) : null}

            {item.entries.length > 0 ? (
              <Box flexDirection="column" marginTop={1}>
                <Text bold>{`记录时间线（${item.entries.length} 条记录）`}</Text>
                {item.entries.map((entry) => {
                  const anchorTag = entry.anchor
                    ? `[行内 ${entry.anchor.path}:${entry.anchor.currentLine ?? entry.anchor.originalLine}] `
                    : "";
                  return (
                    <Text
                      key={entry.id}
                      dimColor={entry.kind === "clarification" && entry.id === latestClar?.id}
                    >
                      {`  #${entry.id} [${entry.kindLabel}${entry.needsReply ? "·待回复" : ""}] ${anchorTag}${entry.author} · ${formatTime(entry.createdAt)}：${entry.body.replace(/\s+/g, " ").slice(0, 120)}`}
                    </Text>
                  );
                })}
              </Box>
            ) : null}
          </Box>
        );
      })}
    </Box>
  );
}

export function DiffView({
  diff,
  documents,
}: {
  diff?: DiffDocumentResult;
  documents?: ListDocumentsResult;
}) {
  if (diff) {
    const lines = diff.unifiedDiff ? diff.unifiedDiff.split("\n") : [];
    return (
      <Box flexDirection="column">
        <Box flexDirection="row" gap={1}>
          <Text bold>{diff.path}</Text>
          <Text dimColor>{`${diff.base?.label ?? "新增"} → ${diff.target.label}`}</Text>
          <Text color={COLORS.success}>{`+${diff.stats.added}`}</Text>
          <Text color={COLORS.error}>{`-${diff.stats.removed}`}</Text>
        </Box>
        {!diff.changed ? (
          <Box marginTop={1}>
            <Text dimColor>两个版本内容完全一致。</Text>
          </Box>
        ) : (
          <Box flexDirection="column" marginTop={1}>
            {lines.map((line, idx) => {
              const color =
                line.startsWith("+++") || line.startsWith("---")
                  ? COLORS.muted
                  : line.startsWith("@@")
                    ? COLORS.accent
                    : line.startsWith("+")
                      ? COLORS.success
                      : line.startsWith("-")
                        ? COLORS.error
                        : undefined;
              return (
                <Text key={idx} color={color}>
                  {line}
                </Text>
              );
            })}
          </Box>
        )}
        {diff.note ? (
          <Box marginTop={1}>
            <Text dimColor>{diff.note}</Text>
          </Box>
        ) : null}
      </Box>
    );
  }

  if (!documents || documents.configuredRevisions.length === 0) {
    return (
      <Box flexDirection="column">
        <Text dimColor>当前项目未配置修订集（revisions），暂无可对比文档版本。</Text>
      </Box>
    );
  }

  const changedDocs = documents.documents.filter(
    (d) => !d.isReview && d.revisions.some((r) => r.changed),
  );
  if (changedDocs.length === 0) {
    return (
      <Box flexDirection="column">
        <Text dimColor>各修订集文档相对基线暂无实质变更。</Text>
      </Box>
    );
  }

  const columns = [
    { key: "path", header: "文档路径" },
    { key: "revs", header: "变更修订" },
  ];
  const rows = changedDocs.map((doc) => ({
    path: { text: doc.path, node: <Text bold>{doc.path}</Text> },
    revs: {
      text: doc.revisions
        .filter((r) => r.changed)
        .map((r) => (r.isRemoved ? `${r.id}(移除)` : `${r.id}(+${r.added}/-${r.removed})`))
        .join(", "),
    },
  }));

  return (
    <Box flexDirection="column">
      <Text bold>{`${documents.projectTitle} · 修订变更文档概览`}</Text>
      <Box marginTop={1}>
        <DataTable columns={columns} rows={rows} />
      </Box>
      <Box marginTop={1}>
        <Text dimColor>
          使用 spec-clarify diff &lt;文档路径&gt; [--rev &lt;修订ID&gt;] [--base
          &lt;基线或修订ID&gt;] 查看具体差异。
        </Text>
      </Box>
    </Box>
  );
}
