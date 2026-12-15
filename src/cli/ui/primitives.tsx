import { Box, Text } from "ink";
import type { ReactNode } from "react";
import { COLORS, SYMBOLS } from "./theme.js";
import { displayWidth } from "./width.js";

export interface BrandHeaderProps {
  version: string;
  title?: string;
  subtitle?: string;
  badge?: { label: string; color?: string };
}

export function BrandHeader({ version, title, subtitle, badge }: BrandHeaderProps) {
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={1}>
        <Text bold color={COLORS.accent}>
          spec-clarify
        </Text>
        <Text dimColor>{`v${version}`}</Text>
        {title ? (
          <>
            <Text dimColor>│</Text>
            <Text bold>{title}</Text>
          </>
        ) : null}
        {badge ? (
          <Text bold color={badge.color ?? COLORS.accent}>
            {`[${badge.label}]`}
          </Text>
        ) : null}
      </Box>
      {subtitle ? <Text dimColor>{subtitle}</Text> : null}
    </Box>
  );
}

export interface SectionProps {
  title: string;
  children: ReactNode;
  marginTop?: number;
}

export function Section({ title, children, marginTop = 1 }: SectionProps) {
  return (
    <Box flexDirection="column" marginTop={marginTop}>
      <Text bold>{title}</Text>
      <Box flexDirection="column" paddingLeft={2} marginTop={0}>
        {children}
      </Box>
    </Box>
  );
}

export interface KeyValueRow {
  label: string;
  value: ReactNode;
}

export interface KeyValueListProps {
  rows: KeyValueRow[];
  minLabelWidth?: number;
}

export function KeyValueList({ rows, minLabelWidth = 8 }: KeyValueListProps) {
  const labelWidth = Math.max(minLabelWidth, ...rows.map((row) => displayWidth(row.label) + 2));
  return (
    <Box flexDirection="column">
      {rows.map((row, index) => (
        <Box key={`${row.label}-${index}`} flexDirection="row">
          <Box width={labelWidth} flexShrink={0}>
            <Text dimColor>{row.label}</Text>
          </Box>
          <Box flexGrow={1} flexShrink={1}>
            {typeof row.value === "string" ? <Text>{row.value}</Text> : row.value}
          </Box>
        </Box>
      ))}
    </Box>
  );
}

export type CalloutVariant = "success" | "warning" | "error" | "info";

const CALLOUT_STYLE: Record<CalloutVariant, { color?: string; symbol: string }> = {
  success: { color: COLORS.success, symbol: SYMBOLS.ok },
  warning: { color: COLORS.warning, symbol: SYMBOLS.warn },
  error: { color: COLORS.error, symbol: SYMBOLS.fail },
  info: { color: COLORS.accent, symbol: SYMBOLS.pointer },
};

export interface CalloutProps {
  variant: CalloutVariant;
  title: string;
  children?: ReactNode;
  hint?: string;
  marginTop?: number;
}

export function Callout({ variant, title, children, hint, marginTop = 0 }: CalloutProps) {
  const style = CALLOUT_STYLE[variant];
  return (
    <Box
      flexDirection="column"
      borderStyle="single"
      borderTop={false}
      borderRight={false}
      borderBottom={false}
      borderColor={style.color ?? COLORS.muted}
      paddingLeft={1}
      marginTop={marginTop}
    >
      <Text bold color={style.color}>
        {`${style.symbol} ${title}`}
      </Text>
      {children ? (
        <Box flexDirection="column" marginTop={0}>
          {children}
        </Box>
      ) : null}
      {hint ? (
        <Box marginTop={1}>
          <Text dimColor>{hint}</Text>
        </Box>
      ) : null}
    </Box>
  );
}

export interface TableColumn {
  key: string;
  header: string;
  align?: "left" | "right";
  minWidth?: number;
}

export interface TableCell {
  text: string;
  node?: ReactNode;
}

export interface DataTableProps {
  columns: TableColumn[];
  rows: Array<Record<string, TableCell>>;
  gap?: number;
  terminalWidth?: number;
}

export function DataTable({
  columns,
  rows,
  gap = 2,
  terminalWidth = process.stdout.columns ?? 100,
}: DataTableProps) {
  if (terminalWidth < 80) {
    const ruleWidth = Math.max(24, Math.min(terminalWidth - 2, 48));
    return (
      <Box flexDirection="column" gap={1}>
        {rows.map((row, rowIdx) => (
          <Box key={rowIdx} flexDirection="column">
            {columns.map((col) => {
              const cell = row[col.key];
              if (!cell || !cell.text) return null;
              return (
                <Box key={col.key} flexDirection="row" gap={1}>
                  <Text dimColor>{`${col.header}:`}</Text>
                  {cell.node ?? <Text>{cell.text}</Text>}
                </Box>
              );
            })}
            {rowIdx < rows.length - 1 ? <Text dimColor>{"─".repeat(ruleWidth)}</Text> : null}
          </Box>
        ))}
      </Box>
    );
  }

  const widths = columns.map((col) => {
    const headerWidth = displayWidth(col.header);
    const maxCellWidth = rows.reduce((max, row) => {
      const cell = row[col.key];
      return Math.max(max, cell ? displayWidth(cell.text) : 0);
    }, 0);
    return Math.max(col.minWidth ?? 0, headerWidth, maxCellWidth);
  });
  const totalWidth = widths.reduce((sum, w) => sum + w, 0) + gap * Math.max(0, columns.length - 1);

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={gap}>
        {columns.map((col, idx) => (
          <Box
            key={col.key}
            width={widths[idx]}
            flexShrink={0}
            justifyContent={col.align === "right" ? "flex-end" : "flex-start"}
          >
            <Text dimColor>{col.header}</Text>
          </Box>
        ))}
      </Box>
      <Text dimColor>{"─".repeat(totalWidth)}</Text>
      {rows.map((row, rowIdx) => (
        <Box key={rowIdx} flexDirection="row" gap={gap}>
          {columns.map((col, idx) => {
            const cell = row[col.key] ?? { text: "" };
            return (
              <Box
                key={col.key}
                width={widths[idx]}
                flexShrink={0}
                justifyContent={col.align === "right" ? "flex-end" : "flex-start"}
              >
                {cell.node ?? <Text>{cell.text}</Text>}
              </Box>
            );
          })}
        </Box>
      ))}
    </Box>
  );
}

export interface CredentialCardProps {
  title: string;
  username: string;
  displayName?: string;
  roleLabel?: string;
  sessionNote?: string;
  passwordLabel: string;
  password: string;
  marginTop?: number;
}

export function CredentialCard({
  title,
  username,
  displayName,
  roleLabel,
  sessionNote,
  passwordLabel,
  password,
  marginTop = 1,
}: CredentialCardProps) {
  const rows: KeyValueRow[] = [{ label: "用户名", value: <Text bold>{username}</Text> }];
  if (displayName) rows.push({ label: "姓名", value: displayName });
  if (roleLabel) rows.push({ label: "角色", value: roleLabel });
  if (sessionNote) rows.push({ label: "会话", value: <Text dimColor>{sessionNote}</Text> });

  return (
    <Box
      flexDirection="column"
      borderStyle="single"
      borderTop={false}
      borderRight={false}
      borderBottom={false}
      borderColor={COLORS.muted}
      paddingLeft={1}
      marginTop={marginTop}
    >
      <Text bold color={COLORS.success}>
        {`${SYMBOLS.ok} ${title}`}
      </Text>
      <Box marginTop={1} flexDirection="column">
        <KeyValueList rows={rows} minLabelWidth={8} />
        <Box marginTop={1}>
          <Text bold color={COLORS.warning}>
            {`${passwordLabel}：${password}`}
          </Text>
        </Box>
      </Box>
      <Box marginTop={1}>
        <Text dimColor>请通过安全渠道告知本人，并提示其登录后在「账号」页修改密码。</Text>
      </Box>
    </Box>
  );
}

export interface NextStepItem {
  command: string;
  description?: string;
}

export interface NextStepsProps {
  items: NextStepItem[];
  marginTop?: number;
}

export function NextSteps({ items, marginTop = 1 }: NextStepsProps) {
  return (
    <Section title="下一步" marginTop={marginTop}>
      {items.map((item, idx) => (
        <Box key={`${item.command}-${idx}`} flexDirection="column">
          <Box flexDirection="row" gap={1}>
            <Text color={COLORS.accent}>{SYMBOLS.arrow}</Text>
            <Text bold>{item.command}</Text>
          </Box>
          {item.description ? (
            <Box paddingLeft={2}>
              <Text dimColor>{item.description}</Text>
            </Box>
          ) : null}
        </Box>
      ))}
    </Section>
  );
}
