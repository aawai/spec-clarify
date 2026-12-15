import { Box, Text } from "ink";
import { Callout, KeyValueList, type KeyValueRow } from "../ui/primitives.js";
import { COLORS, SYMBOLS, terminalLink } from "../ui/theme.js";

export interface ServeBannerViewProps {
  version: string;
  title: string;
  address: string;
  port: number;
  lanAddresses?: string[];
  itemCount: number;
  groupCount: number;
  reviewCount: number;
  sourceDocCount: number;
  revisionCount: number;
  assetCount: number;
  databasePath: string;
  secureCookies: boolean;
  mcpEnabled: boolean;
  legacyMcpToken?: boolean;
  userCount: number;
  configFlag: string;
  devReload: boolean;
}

export function ServeBannerView(props: ServeBannerViewProps) {
  const isWildcard = props.address === "0.0.0.0" || props.address === "::";
  const rows: KeyValueRow[] = [{ label: "项目", value: <Text bold>{props.title}</Text> }];

  if (isWildcard) {
    const localUrl = `http://127.0.0.1:${props.port}`;
    rows.push({
      label: "本地访问",
      value: (
        <Text bold color={COLORS.accent}>
          {terminalLink(localUrl, localUrl)}
        </Text>
      ),
    });
    const lanList = props.lanAddresses ?? [];
    if (lanList.length > 0) {
      rows.push({
        label: "局域网",
        value: (
          <Box flexDirection="column">
            {lanList.map((ip) => {
              const url = `http://${ip}:${props.port}`;
              return (
                <Text key={ip} color={COLORS.accent}>
                  {terminalLink(url, url)}
                </Text>
              );
            })}
          </Box>
        ),
      });
    }
  } else {
    const url = `http://${props.address}:${props.port}`;
    rows.push({
      label: "监听地址",
      value: (
        <Text bold color={COLORS.accent}>
          {terminalLink(url, url)}
        </Text>
      ),
    });
  }

  const extras: string[] = [];
  if (props.revisionCount > 0) extras.push(`${props.revisionCount} 个修订集`);
  if (props.assetCount > 0) extras.push(`${props.assetCount} 份资源`);
  const extraSuffix = extras.length ? ` · ${extras.join(" · ")}` : "";

  rows.push({
    label: "工作区",
    value: `${props.itemCount} 个条目 · ${props.groupCount} 个分组 · ${props.reviewCount} 份审核文档 · ${props.sourceDocCount} 份源文档${extraSuffix}`,
  });
  rows.push({ label: "数据库", value: <Text dimColor>{props.databasePath}</Text> });
  rows.push({
    label: "Cookie",
    value: props.secureCookies ? "仅 HTTPS（--secure-cookies）" : "HTTP / HTTPS 允许",
  });
  rows.push({
    label: "MCP 端点",
    value: props.mcpEnabled ? (
      <Text color={COLORS.success}>
        {props.legacyMcpToken
          ? "已启用 /mcp（按 PAT 权限 · 兼容只读静态令牌）"
          : "已启用 /mcp（按 PAT 权限）"}
      </Text>
    ) : (
      <Text dimColor>未启用</Text>
    ),
  });

  return (
    <Box flexDirection="column">
      <Box
        flexDirection="column"
        borderStyle="single"
        borderTop={false}
        borderRight={false}
        borderBottom={false}
        borderColor={COLORS.muted}
        paddingLeft={1}
      >
        <Box flexDirection="row" gap={1}>
          <Text bold color={COLORS.success}>
            {`${SYMBOLS.dotOn} 服务运行中`}
          </Text>
          <Text dimColor>·</Text>
          <Text bold color={COLORS.accent}>
            spec-clarify
          </Text>
          <Text dimColor>{`v${props.version}`}</Text>
          {props.devReload ? (
            <Text bold color={COLORS.warning}>
              [开发热重载]
            </Text>
          ) : null}
        </Box>

        <Box marginTop={1}>
          <KeyValueList rows={rows} minLabelWidth={10} />
        </Box>

        <Box marginTop={1}>
          <Text dimColor>文档修改后刷新页面即生效 · 按 Ctrl+C 停止服务</Text>
        </Box>
      </Box>

      {props.userCount === 0 ? (
        <Callout variant="warning" title="尚无可用账号" marginTop={1}>
          <Text>请先创建首个管理员账号：</Text>
          <Text bold color={COLORS.accent}>
            {`npx spec-clarify user add admin --name <姓名> --role admin${props.configFlag}`}
          </Text>
        </Callout>
      ) : null}
    </Box>
  );
}

export function ServeShutdownView() {
  return <Text dimColor>{`${SYMBOLS.dotOff} 服务已停止`}</Text>;
}
