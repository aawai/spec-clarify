import { Box, Text } from "ink";
import { KeyValueList } from "../ui/primitives.js";
import { COLORS, SYMBOLS } from "../ui/theme.js";
import { formatBytes } from "../ui/width.js";

export interface BackupViewProps {
  source: string;
  destination: string;
  bytes: number;
}

export function BackupView({ source, destination, bytes }: BackupViewProps) {
  return (
    <Box flexDirection="column">
      <Text bold color={COLORS.success}>
        {`${SYMBOLS.ok} 已完成在线热备`}
      </Text>
      <Box marginTop={1} paddingLeft={2}>
        <KeyValueList
          rows={[
            { label: "源库", value: source },
            { label: "目标", value: destination },
            { label: "大小", value: formatBytes(bytes) },
          ]}
          minLabelWidth={8}
        />
      </Box>
    </Box>
  );
}
