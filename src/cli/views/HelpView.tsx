import { Box, Text } from "ink";
import { type CommandHelpSpec, GLOBAL_COMMAND_GROUPS, GLOBAL_OPTIONS } from "../help-data.js";
import { BrandHeader, Section } from "../ui/primitives.js";
import { COLORS, SYMBOLS } from "../ui/theme.js";
import { displayWidth } from "../ui/width.js";

export interface GlobalHelpViewProps {
  version: string;
}

export function GlobalHelpView({ version }: GlobalHelpViewProps) {
  const allNames = GLOBAL_COMMAND_GROUPS.flatMap((group) => group.commands.map((c) => c.name));
  const cmdWidth = Math.max(18, ...allNames.map((name) => displayWidth(name) + 3));
  const optWidth = Math.max(22, ...GLOBAL_OPTIONS.map((opt) => displayWidth(opt.flag) + 3));

  return (
    <Box flexDirection="column">
      <BrandHeader version={version} subtitle="需求审核与澄清协作站点命令行工具" />
      <Box marginTop={1} flexDirection="row" gap={1}>
        <Text dimColor>用法</Text>
        <Text bold>spec-clarify &lt;命令&gt; [选项]</Text>
      </Box>

      {GLOBAL_COMMAND_GROUPS.map((group) => (
        <Section key={group.title} title={group.title}>
          {group.commands.map((cmd) => (
            <Box key={cmd.name} flexDirection="row">
              <Box width={cmdWidth} flexShrink={0}>
                <Text color={COLORS.accent} bold>
                  {cmd.name}
                </Text>
              </Box>
              <Box flexGrow={1} flexShrink={1}>
                <Text>{cmd.summary}</Text>
              </Box>
            </Box>
          ))}
        </Section>
      ))}

      <Section title="通用选项">
        {GLOBAL_OPTIONS.map((opt) => (
          <Box key={opt.flag} flexDirection="row">
            <Box width={optWidth} flexShrink={0}>
              <Text color={COLORS.accent}>{opt.flag}</Text>
            </Box>
            <Box flexGrow={1} flexShrink={1} flexDirection="column">
              <Text>
                {opt.description}
                {opt.meta ? <Text dimColor>{`（${opt.meta}）`}</Text> : null}
              </Text>
            </Box>
          </Box>
        ))}
      </Section>

      <Box marginTop={1} flexDirection="row" gap={1}>
        <Text dimColor>{SYMBOLS.pointer}</Text>
        <Text dimColor>
          运行 <Text bold>spec-clarify &lt;命令&gt; --help</Text> 查看具体选项与示例
        </Text>
      </Box>
    </Box>
  );
}

export interface CommandHelpViewProps {
  version: string;
  spec: CommandHelpSpec;
}

export function CommandHelpView({ version, spec }: CommandHelpViewProps) {
  const optWidth = Math.max(22, ...spec.options.map((opt) => displayWidth(opt.flag) + 3));
  const subWidth = spec.subcommands
    ? Math.max(20, ...spec.subcommands.map((sub) => displayWidth(sub.usage) + 3))
    : 20;

  return (
    <Box flexDirection="column">
      <BrandHeader version={version} title={spec.name} subtitle={spec.summary} />

      <Section title="用法">
        {spec.usage.map((line) => (
          <Text key={line} bold>
            {line}
          </Text>
        ))}
      </Section>

      {spec.subcommands?.length ? (
        <Section title="子命令">
          {spec.subcommands.map((sub) => (
            <Box key={sub.usage} flexDirection="row">
              <Box width={subWidth} flexShrink={0}>
                <Text color={COLORS.accent} bold>
                  {sub.usage}
                </Text>
              </Box>
              <Box flexGrow={1} flexShrink={1}>
                <Text>{sub.description}</Text>
              </Box>
            </Box>
          ))}
        </Section>
      ) : null}

      {spec.options.length ? (
        <Section title="选项">
          {spec.options.map((opt) => (
            <Box key={opt.flag} flexDirection="row">
              <Box width={optWidth} flexShrink={0}>
                <Text color={COLORS.accent}>{opt.flag}</Text>
              </Box>
              <Box flexGrow={1} flexShrink={1}>
                <Text>
                  {opt.description}
                  {opt.meta ? <Text dimColor>{`（${opt.meta}）`}</Text> : null}
                </Text>
              </Box>
            </Box>
          ))}
        </Section>
      ) : null}

      {spec.examples.length ? (
        <Section title="示例">
          {spec.examples.map((example) => (
            <Box key={example} flexDirection="row" gap={1}>
              <Text dimColor>$</Text>
              <Text>{example}</Text>
            </Box>
          ))}
        </Section>
      ) : null}

      {spec.notes?.length ? (
        <Section title="说明">
          {spec.notes.map((note) => (
            <Text key={note} dimColor>
              {`${SYMBOLS.info} ${note}`}
            </Text>
          ))}
        </Section>
      ) : null}
    </Box>
  );
}
