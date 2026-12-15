import { Box, Text } from "ink";
import { formatTime } from "../../export.js";
import type { ApiTokenWithOwner, TokenScope } from "../../store/tokens.js";
import { ROLE_LABELS } from "../../store/users.js";
import { DataTable, KeyValueList, type KeyValueRow } from "../ui/primitives.js";
import { COLORS, SYMBOLS } from "../ui/theme.js";

function tokenStateInfo(
  item: ApiTokenWithOwner,
  nowMs: number,
): { label: string; color?: "green" | "yellow" | "red" | "gray" } {
  if (item.revokedAt) return { label: "已吊销", color: "gray" };
  if (item.owner.disabled) return { label: "账号已停用", color: "red" };
  if (item.expiresAt && Date.parse(item.expiresAt) <= nowMs) {
    return { label: "已过期", color: "yellow" };
  }
  return { label: "有效", color: "green" };
}

export interface TokenListViewProps {
  tokens: ApiTokenWithOwner[];
  filterUser?: string;
}

export function TokenListView({ tokens, filterUser }: TokenListViewProps) {
  if (tokens.length === 0) {
    return (
      <Text dimColor>
        {filterUser ? `账号 ${filterUser} 暂无个人访问令牌。` : "暂无个人访问令牌。"}
      </Text>
    );
  }
  const nowMs = Date.now();
  let activeCount = 0;
  const rows = tokens.map((item) => {
    const state = tokenStateInfo(item, nowMs);
    if (state.label === "有效") activeCount++;
    const ownerText = `${item.owner.username}（${ROLE_LABELS[item.owner.role]}）`;
    const scopesText = item.scopes.join(",");
    const lastUsedText = item.lastUsedAt ? formatTime(item.lastUsedAt) : "未使用";
    const expiresText = item.expiresAt ? formatTime(item.expiresAt) : "长期有效";
    return {
      id: { text: `#${item.id}`, node: <Text dimColor>{`#${item.id}`}</Text> },
      owner: { text: ownerText },
      name: { text: item.name, node: <Text bold>{item.name}</Text> },
      scopes: { text: scopesText, node: <Text color={COLORS.accent}>{scopesText}</Text> },
      status: {
        text: state.label,
        node:
          state.color === "gray" ? (
            <Text dimColor>{state.label}</Text>
          ) : (
            <Text color={state.color}>{state.label}</Text>
          ),
      },
      lastUsed: { text: lastUsedText, node: <Text dimColor>{lastUsedText}</Text> },
      expires: { text: expiresText, node: <Text dimColor>{expiresText}</Text> },
    };
  });

  return (
    <Box flexDirection="column">
      <DataTable
        columns={[
          { key: "id", header: "ID" },
          { key: "owner", header: "所属账号" },
          { key: "name", header: "令牌名称" },
          { key: "scopes", header: "权限" },
          { key: "status", header: "状态" },
          { key: "lastUsed", header: "最近使用" },
          { key: "expires", header: "过期时间" },
        ]}
        rows={rows}
      />
      <Box marginTop={1}>
        <Text dimColor>{`共 ${tokens.length} 个令牌，其中有效 ${activeCount} 个`}</Text>
      </Box>
    </Box>
  );
}

export interface TokenCreatedViewProps {
  id: number;
  username: string;
  name: string;
  scopes: readonly TokenScope[];
  expiresAt?: string;
  token: string;
}

export function TokenCreatedView({
  id,
  username,
  name,
  scopes,
  expiresAt,
  token,
}: TokenCreatedViewProps) {
  const rows: KeyValueRow[] = [
    { label: "编号", value: `#${id}` },
    { label: "账号", value: <Text bold>{username}</Text> },
    { label: "名称", value: name },
    { label: "权限", value: <Text color={COLORS.accent}>{scopes.join(", ")}</Text> },
    { label: "有效期", value: expiresAt ? formatTime(expiresAt) : "长期有效" },
  ];

  return (
    <Box
      flexDirection="column"
      borderStyle="single"
      borderTop={false}
      borderRight={false}
      borderBottom={false}
      borderColor={COLORS.muted}
      paddingLeft={1}
      marginTop={0}
    >
      <Text bold color={COLORS.success}>
        {`${SYMBOLS.ok} 已创建个人访问令牌`}
      </Text>
      <Box marginTop={1} flexDirection="column">
        <KeyValueList rows={rows} minLabelWidth={8} />
        <Box marginTop={1}>
          <Text bold color={COLORS.warning}>
            {`令牌：${token}`}
          </Text>
        </Box>
      </Box>
      <Box marginTop={1}>
        <Text dimColor>
          明文令牌仅展示一次，请立即保存并切勿提交到 Git；可运行 spec-clarify mcp --print-config
          --http &lt;站点地址&gt; 生成客户端配置。
        </Text>
      </Box>
    </Box>
  );
}

export function TokenRevokedView({ id }: { id: number }) {
  return (
    <Box flexDirection="row" gap={1}>
      <Text bold color={COLORS.success}>
        {SYMBOLS.ok}
      </Text>
      <Text>{`已吊销令牌 #${id}`}</Text>
    </Box>
  );
}
