import { Box, Text } from "ink";
import type { SkillCheckResult, SkillInstallResult } from "../skill.js";
import { Callout, KeyValueList } from "../ui/primitives.js";
import { COLORS, SYMBOLS } from "../ui/theme.js";

export function SkillInstallView({ result }: { result: SkillInstallResult }) {
  const verb = result.updated ? "已更新" : "已安装";
  const rows = [
    { label: "版本", value: `v${result.version}` },
    { label: "目录", value: result.target },
    { label: "文件", value: `${result.fileCount} 份` },
  ];
  if (result.removedFiles.length > 0) {
    rows.push({
      label: "已清理",
      value: `${result.removedFiles.length} 份过期文件（${result.removedFiles.join("、")}）`,
    });
  }
  return (
    <Box flexDirection="column">
      <Text bold color={COLORS.success}>
        {`${SYMBOLS.ok} ${verb} spec-clarify Skill`}
      </Text>
      <Box marginTop={1} paddingLeft={2}>
        <KeyValueList rows={rows} minLabelWidth={8} />
      </Box>
    </Box>
  );
}

export function SkillLegacyWarningView({ legacyDir }: { legacyDir: string }) {
  return (
    <Callout variant="warning" title="检测到旧版 Skill 目录">
      <Text>{`检测到旧版目录 ${legacyDir}，建议手动移除以避免重复触发。`}</Text>
    </Callout>
  );
}

export function SkillCheckView({ result }: { result: SkillCheckResult }) {
  if (result.status === "up_to_date") {
    return (
      <Box flexDirection="column">
        <Text bold color={COLORS.success}>
          {`${SYMBOLS.ok} spec-clarify Skill 已是最新`}
        </Text>
        <Box marginTop={1} paddingLeft={2}>
          <KeyValueList
            rows={[
              { label: "版本", value: `v${result.version}` },
              { label: "目录", value: result.target },
              { label: "文件", value: `${result.fileCount} 份，完全一致` },
            ]}
            minLabelWidth={8}
          />
        </Box>
      </Box>
    );
  }

  if (result.status === "missing") {
    return (
      <Callout
        variant="error"
        title="未安装 spec-clarify Skill"
        hint={`请执行：npx spec-clarify skill install${result.targetFlag}`}
      >
        <Text>{`目标目录不存在：${result.target}`}</Text>
      </Callout>
    );
  }

  return (
    <Callout
      variant="error"
      title={`spec-clarify Skill 与当前包（v${result.version}）不一致`}
      hint={`请执行：npx spec-clarify skill install${result.targetFlag}`}
    >
      <KeyValueList
        rows={[
          { label: "目录", value: result.target },
          ...(result.missing.length ? [{ label: "缺失", value: result.missing.join("、") }] : []),
          ...(result.modified.length
            ? [{ label: "有差异", value: result.modified.join("、") }]
            : []),
          ...(result.extra.length ? [{ label: "多余文件", value: result.extra.join("、") }] : []),
        ]}
        minLabelWidth={10}
      />
    </Callout>
  );
}
