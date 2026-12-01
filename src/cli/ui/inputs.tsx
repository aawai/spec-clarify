import { Box, Text, useInput } from "ink";
import { useEffect, useState } from "react";
import { COLORS, SYMBOLS } from "./theme.js";
import { splitGraphemes } from "./width.js";

// Strip ASCII control characters (0x00-0x1F, 0x7F) from typed/pasted input.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g;

export interface TextInputProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
  defaultValue?: string;
  placeholder?: string;
  error?: string;
  focus?: boolean;
}

export function TextInput({
  value,
  onChange,
  onSubmit,
  defaultValue,
  placeholder,
  error,
  focus = true,
}: TextInputProps) {
  const graphemes = splitGraphemes(value);
  const [cursor, setCursor] = useState(graphemes.length);

  useEffect(() => {
    setCursor((prev) => Math.min(prev, graphemes.length));
  }, [graphemes.length]);

  useInput(
    (input, key) => {
      if (key.ctrl && input === "c") return;
      if (key.escape) return;

      if (key.return) {
        onSubmit(value.trim() || defaultValue || "");
        return;
      }

      if (key.leftArrow) {
        setCursor((prev) => Math.max(0, prev - 1));
        return;
      }
      if (key.rightArrow) {
        setCursor((prev) => Math.min(graphemes.length, prev + 1));
        return;
      }
      if ((key.ctrl && input === "a") || key.home) {
        setCursor(0);
        return;
      }
      if ((key.ctrl && input === "e") || key.end) {
        setCursor(graphemes.length);
        return;
      }
      if (key.ctrl && input === "u") {
        onChange("");
        setCursor(0);
        return;
      }
      if (key.backspace) {
        if (cursor > 0) {
          const next = [...graphemes.slice(0, cursor - 1), ...graphemes.slice(cursor)].join("");
          onChange(next);
          setCursor(cursor - 1);
        }
        return;
      }
      if (key.delete) {
        if (cursor < graphemes.length) {
          const next = [...graphemes.slice(0, cursor), ...graphemes.slice(cursor + 1)].join("");
          onChange(next);
        }
        return;
      }

      if (key.ctrl || key.meta || key.upArrow || key.downArrow || key.tab) return;
      const sanitized = input.replace(CONTROL_CHARS_RE, "");
      if (!sanitized) return;

      const inserted = splitGraphemes(sanitized);
      const next = [...graphemes.slice(0, cursor), ...inserted, ...graphemes.slice(cursor)].join(
        "",
      );
      onChange(next);
      setCursor(cursor + inserted.length);
    },
    { isActive: focus },
  );

  const hint = placeholder ?? (defaultValue ? `默认：${defaultValue}` : "");
  const before = graphemes.slice(0, cursor).join("");
  const atCursor = graphemes[cursor] ?? " ";
  const after = graphemes.slice(cursor + 1).join("");

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={1}>
        <Text bold color={COLORS.accent}>
          {SYMBOLS.pointer}
        </Text>
        {graphemes.length === 0 ? (
          <Text>
            {focus ? <Text inverse> </Text> : null}
            {hint ? <Text dimColor>{hint}</Text> : null}
          </Text>
        ) : (
          <Text>
            {before}
            {focus ? <Text inverse>{atCursor}</Text> : atCursor === " " ? "" : atCursor}
            {after}
          </Text>
        )}
      </Box>
      {error ? (
        <Box paddingLeft={2} marginTop={0}>
          <Text color={COLORS.error}>{`${SYMBOLS.fail} ${error}`}</Text>
        </Box>
      ) : null}
    </Box>
  );
}

export interface ConfirmInputProps {
  defaultValue: boolean;
  onSubmit: (value: boolean) => void;
  focus?: boolean;
}

export function ConfirmInput({ defaultValue, onSubmit, focus = true }: ConfirmInputProps) {
  const [selected, setSelected] = useState(defaultValue);

  useEffect(() => {
    setSelected(defaultValue);
  }, [defaultValue]);

  useInput(
    (input, key) => {
      if (key.ctrl && input === "c") return;
      if (key.escape) return;

      if (key.return) {
        onSubmit(selected);
        return;
      }
      if (key.leftArrow || key.rightArrow || key.tab || input === " ") {
        setSelected((prev) => !prev);
        return;
      }
      const lower = input.toLowerCase();
      if (lower === "y") {
        setSelected(true);
        return;
      }
      if (lower === "n") {
        setSelected(false);
      }
    },
    { isActive: focus },
  );

  return (
    <Box flexDirection="row" gap={2}>
      <Text bold={selected} color={selected ? COLORS.accent : undefined} dimColor={!selected}>
        {selected ? `${SYMBOLS.pointer} [ 是 ]` : "  [ 是 ]"}
      </Text>
      <Text bold={!selected} color={!selected ? COLORS.accent : undefined} dimColor={selected}>
        {!selected ? `${SYMBOLS.pointer} [ 否 ]` : "  [ 否 ]"}
      </Text>
    </Box>
  );
}
