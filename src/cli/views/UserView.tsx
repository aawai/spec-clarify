import { Box, Text } from "ink";
import { ROLE_LABELS, type Role, type User } from "../../store/users.js";
import { Callout, CredentialCard, DataTable } from "../ui/primitives.js";
import { COLORS, SYMBOLS } from "../ui/theme.js";

function roleColor(role: Role): string | undefined {
  if (role === "admin") return COLORS.accent;
  if (role === "product") return COLORS.success;
  return COLORS.muted;
}

export interface UserListViewProps {
  users: User[];
  configFlag?: string;
}

export function UserListView({ users, configFlag = "" }: UserListViewProps) {
  if (users.length === 0) {
    return (
      <Callout variant="info" title="暂无账号">
        <Text>
          可执行{" "}
          <Text bold color={COLORS.accent}>
            {`npx spec-clarify user add admin --name <姓名> --role admin${configFlag}`}
          </Text>{" "}
          创建首个管理员账号。
        </Text>
      </Callout>
    );
  }

  const enabledCount = users.filter((u) => !u.disabled).length;
  const disabledCount = users.length - enabledCount;

  const rows = users.map((user) => {
    const roleLabel = ROLE_LABELS[user.role];
    const statusText = user.disabled ? `${SYMBOLS.dotOff} 已停用` : `${SYMBOLS.dotOn} 已启用`;
    return {
      username: { text: user.username, node: <Text bold>{user.username}</Text> },
      displayName: { text: user.displayName },
      role: {
        text: roleLabel,
        node: <Text color={roleColor(user.role)}>{roleLabel}</Text>,
      },
      status: {
        text: statusText,
        node: (
          <Text color={user.disabled ? COLORS.muted : COLORS.success} dimColor={user.disabled}>
            {statusText}
          </Text>
        ),
      },
    };
  });

  return (
    <Box flexDirection="column">
      <DataTable
        columns={[
          { key: "username", header: "用户名", minWidth: 10 },
          { key: "displayName", header: "姓名", minWidth: 8 },
          { key: "role", header: "角色", minWidth: 6 },
          { key: "status", header: "状态", minWidth: 8 },
        ]}
        rows={rows}
      />
      <Box marginTop={1}>
        <Text
          dimColor
        >{`共 ${users.length} 个账号 · 已启用 ${enabledCount} · 已停用 ${disabledCount}`}</Text>
      </Box>
    </Box>
  );
}

export interface UserCreatedViewProps {
  username: string;
  displayName: string;
  role: Role;
  password: string;
}

export function UserCreatedView({ username, displayName, role, password }: UserCreatedViewProps) {
  return (
    <CredentialCard
      title="已创建账号"
      username={username}
      displayName={displayName}
      roleLabel={ROLE_LABELS[role]}
      passwordLabel="初始密码"
      password={password}
      marginTop={0}
    />
  );
}

export interface UserPasswordResetViewProps {
  username: string;
  password: string;
}

export function UserPasswordResetView({ username, password }: UserPasswordResetViewProps) {
  return (
    <CredentialCard
      title="已重置密码"
      username={username}
      sessionNote="已注销该账号全部已登录会话并吊销所有 PAT"
      passwordLabel="新密码"
      password={password}
      marginTop={0}
    />
  );
}

export type UserUpdatedAction =
  | { kind: "role"; username: string; previousRole: Role; nextRole: Role }
  | { kind: "rename"; username: string; previousName: string; nextName: string }
  | { kind: "disable"; username: string }
  | { kind: "enable"; username: string };

export function UserUpdatedView({ action }: { action: UserUpdatedAction }) {
  if (action.kind === "role") {
    return (
      <Box flexDirection="row" gap={1}>
        <Text bold color={COLORS.success}>
          {SYMBOLS.ok}
        </Text>
        <Text>
          已将 <Text bold>{action.username}</Text> 角色修改为{" "}
          <Text bold color={COLORS.accent}>
            {ROLE_LABELS[action.nextRole]}
          </Text>
          <Text dimColor>{`（原角色：${ROLE_LABELS[action.previousRole]}）`}</Text>
        </Text>
      </Box>
    );
  }
  if (action.kind === "rename") {
    return (
      <Box flexDirection="row" gap={1}>
        <Text bold color={COLORS.success}>
          {SYMBOLS.ok}
        </Text>
        <Text>
          已将 <Text bold>{action.username}</Text> 姓名修改为{" "}
          <Text bold color={COLORS.accent}>
            {action.nextName}
          </Text>
          <Text dimColor>{`（原姓名：${action.previousName}）`}</Text>
        </Text>
      </Box>
    );
  }
  if (action.kind === "disable") {
    return (
      <Box flexDirection="column">
        <Box flexDirection="row" gap={1}>
          <Text bold color={COLORS.success}>
            {SYMBOLS.ok}
          </Text>
          <Text>
            账号 <Text bold>{action.username}</Text> 已停用
          </Text>
        </Box>
        <Box paddingLeft={2}>
          <Text dimColor>已注销该账号全部已登录会话。</Text>
        </Box>
      </Box>
    );
  }
  return (
    <Box flexDirection="row" gap={1}>
      <Text bold color={COLORS.success}>
        {SYMBOLS.ok}
      </Text>
      <Text>
        账号 <Text bold>{action.username}</Text> 已启用
      </Text>
    </Box>
  );
}
