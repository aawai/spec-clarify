import { Box, Text } from "ink";
import { Callout } from "../ui/primitives.js";
import { COLORS, SYMBOLS } from "../ui/theme.js";

export interface UsageErrorViewProps {
  message: string;
  command?: string;
  suggestion?: string;
}

export function UsageErrorView({ message, command, suggestion }: UsageErrorViewProps) {
  const helpCmd = command ? `spec-clarify ${command} --help` : "spec-clarify --help";
  return (
    <Callout variant="error" title="参数错误" hint={`运行 ${helpCmd} 查看正确用法`}>
      <Text>{message}</Text>
      {suggestion ? (
        <Box marginTop={1} flexDirection="row" gap={1}>
          <Text dimColor>{SYMBOLS.arrow}</Text>
          <Text>
            你是不是想执行：
            <Text bold color={COLORS.accent}>
              {`spec-clarify ${suggestion}`}
            </Text>
          </Text>
        </Box>
      ) : null}
    </Callout>
  );
}

export interface RuntimeErrorViewProps {
  title: string;
  message: string;
  hint?: string;
}

export function RuntimeErrorView({ title, message, hint }: RuntimeErrorViewProps) {
  return (
    <Callout variant="error" title={title} hint={hint}>
      <Text>{message}</Text>
    </Callout>
  );
}
