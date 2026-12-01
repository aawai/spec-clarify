import { Box, Text } from "ink";
import { KeyValueList } from "../ui/primitives.js";
import { COLORS, SYMBOLS } from "../ui/theme.js";
import { formatBytes } from "../ui/width.js";

export interface ExportViewProps {
  outputPath: string;
  itemCount: number;
  byteLength: number;
}

export function ExportView({ outputPath, itemCount, byteLength }: ExportViewProps) {
  return (
    <Box flexDirection="column">
      <Text bold color={COLORS.success}>
        {`${SYMBOLS.ok} 已导出澄清记录`}
      </Text>
      <Box marginTop={1} paddingLeft={2}>
        <KeyValueList
          rows={[
            { label: "文件", value: outputPath },
            { label: "条目", value: `共 ${itemCount} 个条目` },
            { label: "大小", value: formatBytes(byteLength) },
          ]}
          minLabelWidth={8}
        />
      </Box>
    </Box>
  );
}
