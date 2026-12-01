import { Box, Text } from "ink";
import type { ResolutionAction } from "../../store/entries.js";
import { COLORS, SYMBOLS } from "../ui/theme.js";

export interface ResolutionSuccessItem {
  itemId: string;
  clarificationId: number;
}

export interface ResolutionFailureItem {
  itemId: string;
  message: string;
}

export interface ResolutionSuccessViewProps {
  action: ResolutionAction;
  items: ResolutionSuccessItem[];
  actor?: string;
  note?: string;
  totalRequested: number;
}

export function ResolutionSuccessView({
  action,
  items,
  actor,
  note,
  totalRequested,
}: ResolutionSuccessViewProps) {
  const verb = action === "applied" ? "已标记为已落地" : "已取消已落地";
  const failedCount = totalRequested - items.length;
  return (
    <Box flexDirection="column">
      {items.map((item) => (
        <Box key={item.itemId} flexDirection="row" gap={1}>
          <Text bold color={COLORS.success}>
            {SYMBOLS.ok}
          </Text>
          <Text>{`${item.itemId} ${verb}（澄清 #${item.clarificationId}）`}</Text>
        </Box>
      ))}
      {actor || note ? (
        <Box paddingLeft={2}>
          <Text dimColor>
            {[actor ? `操作人：${actor}` : undefined, note ? `说明：${note}` : undefined]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        </Box>
      ) : null}
      {totalRequested > 1 ? (
        <Box marginTop={1}>
          <Text dimColor>
            {failedCount > 0
              ? `共处理 ${totalRequested} 项：成功 ${items.length} 项，失败 ${failedCount} 项`
              : `共处理 ${totalRequested} 项，全部成功`}
          </Text>
        </Box>
      ) : null}
    </Box>
  );
}

export interface ResolutionFailureViewProps {
  items: ResolutionFailureItem[];
}

export function ResolutionFailureView({ items }: ResolutionFailureViewProps) {
  return (
    <Box flexDirection="column">
      {items.map((item) => (
        <Box key={item.itemId} flexDirection="row" gap={1}>
          <Text bold color={COLORS.error}>
            {SYMBOLS.fail}
          </Text>
          <Text color={COLORS.error}>{`${item.itemId} 失败：${item.message}`}</Text>
        </Box>
      ))}
    </Box>
  );
}
