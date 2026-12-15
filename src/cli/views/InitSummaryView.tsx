import { Box, Text } from "ink";
import type { InitResult } from "../../init.js";
import { Callout, CredentialCard, type NextStepItem, NextSteps } from "../ui/primitives.js";
import { COLORS, SYMBOLS } from "../ui/theme.js";

export interface InitSummaryViewProps {
  result: InitResult;
}

export function InitSummaryView({ result }: InitSummaryViewProps) {
  const dbPattern = result.database.startsWith("/")
    ? "data/spec-clarify.db*"
    : `${result.database}*`;
  const checklist: Array<{ label: string; detail: string }> = [
    { label: "配置文件", detail: `已创建 ${result.configFile}` },
    {
      label: "审核文档",
      detail:
        result.reviewStatus === "preserved"
          ? `保留已有文件 ${result.reviewPath}`
          : `已创建示例文档 ${result.reviewPath}`,
    },
  ];

  if (result.gitignoreStatus === "created") {
    checklist.push({
      label: ".gitignore",
      detail: `已创建并忽略 ${dbPattern}（${result.gitignorePath}）`,
    });
  } else if (result.gitignoreStatus === "updated") {
    checklist.push({
      label: ".gitignore",
      detail: `已追加忽略 ${dbPattern}（${result.gitignorePath}）`,
    });
  } else if (result.gitignoreStatus === "already_covered") {
    checklist.push({ label: ".gitignore", detail: "已包含本地数据库忽略规则" });
  }

  if (result.skillResult) {
    const verb = result.skillResult.updated ? "已更新" : "已安装";
    checklist.push({
      label: "内置 Skill",
      detail: `${verb} v${result.skillResult.version} 至 ${result.skillResult.target}（${result.skillResult.fileCount} 份文件）`,
    });
  }

  if (result.admin?.status === "exists") {
    checklist.push({
      label: "管理员账号",
      detail: `账号 ${result.admin.username} 已存在，已跳过创建`,
    });
  }

  const nextSteps: NextStepItem[] = [
    {
      command: `npx spec-clarify check${result.configFlag}`,
      description: "校验配置、源文档与审核文档",
    },
  ];
  if (!result.admin) {
    nextSteps.push({
      command: `npx spec-clarify user add admin --name <姓名> --role admin${result.configFlag}`,
      description: "创建首个管理员账号",
    });
  }
  nextSteps.push({
    command: `npx spec-clarify serve${result.configFlag}`,
    description: "启动审核意见澄清站点",
  });
  if (result.skillResult) {
    nextSteps.push({
      command: "spec-clarify mcp",
      description: `在 AI 助手中自动适配 MCP 配置，或运行 npx spec-clarify mcp --print-config${result.configFlag}`,
    });
  } else {
    nextSteps.push({
      command: "npx spec-clarify skill install",
      description: `安装内置 Agent Skill；或运行 npx spec-clarify mcp --print-config${result.configFlag} 查看 MCP 配置`,
    });
  }

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={1}>
        <Text bold color={COLORS.success}>
          {`${SYMBOLS.ok} 项目初始化完成`}
        </Text>
        <Text dimColor>·</Text>
        <Text bold>{result.title}</Text>
      </Box>

      <Box flexDirection="column" marginTop={1}>
        {checklist.map((entry) => (
          <Box key={entry.label} flexDirection="row" gap={1}>
            <Text color={COLORS.success}>{SYMBOLS.ok}</Text>
            <Text bold>{entry.label}</Text>
            <Text dimColor>{entry.detail}</Text>
          </Box>
        ))}
      </Box>

      {result.admin?.status === "created" ? (
        <CredentialCard
          title="已创建管理员账号"
          username={result.admin.username}
          displayName={result.admin.displayName}
          roleLabel="管理员"
          passwordLabel="初始密码"
          password={result.admin.password}
        />
      ) : null}

      {result.gitignoreStatus === "skipped" ? (
        <Callout variant="warning" title="建议忽略本地数据库" marginTop={1}>
          <Text>{`建议在 .gitignore 中添加 ${dbPattern} 以免误提交本地 SQLite 数据库。`}</Text>
        </Callout>
      ) : null}

      {result.skillResult?.legacyDir ? (
        <Callout variant="warning" title="检测到旧版 Skill 目录" marginTop={1}>
          <Text>{`检测到 ${result.skillResult.legacyDir}，建议手动移除以避免重复触发。`}</Text>
        </Callout>
      ) : null}

      <NextSteps items={nextSteps} />
    </Box>
  );
}
