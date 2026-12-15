import { Box, Text, useApp, useInput } from "ink";
import { useState } from "react";
import {
  DEFAULT_DOCUMENTS,
  DEFAULT_REVIEW_PATH,
  type InitAnswers,
  type InitContext,
  parseDocumentsInput,
  validateReviewPath,
} from "../../init.js";
import { validateUsername } from "../../store/users.js";
import { DEFAULT_SKILL_TARGET } from "../skill.js";
import { ConfirmInput, TextInput } from "../ui/inputs.js";
import { BrandHeader } from "../ui/primitives.js";
import { COLORS, SYMBOLS } from "../ui/theme.js";

type StepId =
  | "title"
  | "documents"
  | "review"
  | "gitignore"
  | "skill"
  | "createAdmin"
  | "adminUsername"
  | "adminDisplayName";

interface CompletedStep {
  id: StepId;
  label: string;
  displayValue: string;
}

export interface InitWizardProps {
  version: string;
  ctx: InitContext;
  onComplete: (answers: InitAnswers) => void;
  onCancel: () => void;
}

function buildBaseSteps(ctx: InitContext): StepId[] {
  const steps: StepId[] = [];
  if (ctx.explicitTitle === undefined) steps.push("title");
  if (!ctx.explicitDocuments) steps.push("documents");
  if (!ctx.explicitReview) steps.push("review");
  if (!ctx.alreadyIgnored) steps.push("gitignore");
  if (!ctx.withSkill) steps.push("skill");
  steps.push("createAdmin");
  return steps;
}

export function InitWizard({ version, ctx, onComplete, onCancel }: InitWizardProps) {
  const { exit } = useApp();
  const [steps, setSteps] = useState<StepId[]>(() => buildBaseSteps(ctx));
  const [stepIndex, setStepIndex] = useState(0);
  const [completed, setCompleted] = useState<CompletedStep[]>([]);
  const [inputValue, setInputValue] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const [draft, setDraft] = useState<{
    title: string;
    documents: string[];
    review: { full: string; rel: string };
    updateGitignore: boolean;
    installSkill: boolean;
    adminUsername?: string;
  }>(() => ({
    title: ctx.explicitTitle ?? ctx.defaultTitle,
    documents: ctx.explicitDocuments ?? [...DEFAULT_DOCUMENTS],
    review: ctx.explicitReview ?? validateReviewPath(ctx.root, DEFAULT_REVIEW_PATH),
    updateGitignore: false,
    installSkill: ctx.withSkill,
  }));

  useInput((input, key) => {
    if ((key.ctrl && input === "c") || key.escape) {
      onCancel();
      exit();
      return;
    }
    if (key.ctrl && input === "b" && stepIndex > 0) {
      const prevIndex = stepIndex - 1;
      const prevStep = steps[prevIndex];
      const nextSteps = prevStep === "createAdmin" ? steps.slice(0, prevIndex + 1) : steps;
      setSteps(nextSteps);
      setStepIndex(prevIndex);
      setCompleted((prev) => prev.slice(0, prevIndex));
      setInputValue("");
      setError(undefined);
    }
  });

  const currentStep = steps[stepIndex];
  if (!currentStep) {
    return null;
  }

  const advance = (
    nextCompleted: CompletedStep,
    nextDraft: typeof draft,
    nextSteps: StepId[] = steps,
    finalAdminDisplayName?: string,
  ) => {
    const updatedCompleted = [...completed, nextCompleted];
    const nextIndex = stepIndex + 1;
    if (nextIndex >= nextSteps.length) {
      const answers: InitAnswers = {
        title: nextDraft.title,
        documents: nextDraft.documents,
        review: nextDraft.review,
        updateGitignore: nextDraft.updateGitignore,
        installSkill: nextDraft.installSkill,
        adminAccount:
          nextDraft.adminUsername && finalAdminDisplayName
            ? { username: nextDraft.adminUsername, displayName: finalAdminDisplayName }
            : undefined,
      };
      onComplete(answers);
      exit();
      return;
    }
    setCompleted(updatedCompleted);
    setDraft(nextDraft);
    setSteps(nextSteps);
    setStepIndex(nextIndex);
    setInputValue("");
    setError(undefined);
  };

  const skillTargetLabel = ctx.skillTarget?.trim() || DEFAULT_SKILL_TARGET;

  const renderActivePrompt = () => {
    switch (currentStep) {
      case "title":
        return (
          <Box flexDirection="column">
            <Text bold>站点名称</Text>
            <Text dimColor>显示在页头、页面标题与导出文档中</Text>
            <Box marginTop={0}>
              <TextInput
                value={inputValue}
                onChange={(val) => {
                  setInputValue(val);
                  setError(undefined);
                }}
                defaultValue={ctx.defaultTitle}
                error={error}
                onSubmit={(val) => {
                  const title = val.trim() || ctx.defaultTitle;
                  advance(
                    { id: "title", label: "站点名称", displayValue: title },
                    { ...draft, title },
                  );
                }}
              />
            </Box>
          </Box>
        );

      case "documents":
        return (
          <Box flexDirection="column">
            <Text bold>源文档 glob 路径</Text>
            <Text dimColor>多项请用逗号分隔，默认 docs/**/*.md</Text>
            <Box marginTop={0}>
              <TextInput
                value={inputValue}
                onChange={(val) => {
                  setInputValue(val);
                  setError(undefined);
                }}
                defaultValue={DEFAULT_DOCUMENTS[0]}
                error={error}
                onSubmit={(val) => {
                  const docs = parseDocumentsInput(val);
                  advance(
                    { id: "documents", label: "源文档 glob", displayValue: docs.join(", ") },
                    { ...draft, documents: docs },
                  );
                }}
              />
            </Box>
          </Box>
        );

      case "review":
        return (
          <Box flexDirection="column">
            <Text bold>审核文档路径</Text>
            <Text dimColor>须位于配置目录内；若文件已存在将保留原内容</Text>
            <Box marginTop={0}>
              <TextInput
                value={inputValue}
                onChange={(val) => {
                  setInputValue(val);
                  setError(undefined);
                }}
                defaultValue={DEFAULT_REVIEW_PATH}
                error={error}
                onSubmit={(val) => {
                  try {
                    const review = validateReviewPath(ctx.root, val);
                    advance(
                      { id: "review", label: "审核文档", displayValue: review.rel },
                      { ...draft, review },
                    );
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  }
                }}
              />
            </Box>
          </Box>
        );

      case "gitignore":
        return (
          <Box flexDirection="column">
            <Text bold>是否在 .gitignore 中忽略本地数据库？</Text>
            <Text dimColor>将追加 data/spec-clarify.db* 避免误提交 SQLite 文件</Text>
            <Box marginTop={0}>
              <ConfirmInput
                defaultValue={true}
                onSubmit={(yes) => {
                  advance(
                    {
                      id: "gitignore",
                      label: ".gitignore 忽略库",
                      displayValue: yes ? "是" : "否",
                    },
                    { ...draft, updateGitignore: yes },
                  );
                }}
              />
            </Box>
          </Box>
        );

      case "skill":
        return (
          <Box flexDirection="column">
            <Text bold>{`是否安装内置 Agent Skill（${skillTargetLabel}）？`}</Text>
            <Text dimColor>供 AI 助手执行审阅、质检、查询与落地回执工作流</Text>
            <Box marginTop={0}>
              <ConfirmInput
                defaultValue={true}
                onSubmit={(yes) => {
                  advance(
                    { id: "skill", label: "安装内置 Skill", displayValue: yes ? "是" : "否" },
                    { ...draft, installSkill: yes },
                  );
                }}
              />
            </Box>
          </Box>
        );

      case "createAdmin":
        return (
          <Box flexDirection="column">
            <Text bold>是否立即创建首个管理员账号？</Text>
            <Text dimColor>创建后将生成随机初始密码，用于首次登录站点</Text>
            <Box marginTop={0}>
              <ConfirmInput
                defaultValue={true}
                onSubmit={(yes) => {
                  const nextSteps = yes
                    ? [...steps, "adminUsername" as const, "adminDisplayName" as const]
                    : steps;
                  advance(
                    { id: "createAdmin", label: "创建管理员账号", displayValue: yes ? "是" : "否" },
                    draft,
                    nextSteps,
                  );
                }}
              />
            </Box>
          </Box>
        );

      case "adminUsername":
        return (
          <Box flexDirection="column">
            <Text bold>管理员用户名</Text>
            <Text dimColor>用于站点登录</Text>
            <Box marginTop={0}>
              <TextInput
                value={inputValue}
                onChange={(val) => {
                  setInputValue(val);
                  setError(undefined);
                }}
                defaultValue="admin"
                error={error}
                onSubmit={(val) => {
                  const raw = val.trim() || "admin";
                  let username: string;
                  try {
                    username = validateUsername(raw);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                    return;
                  }
                  if (ctx.existingUsernames.has(username.toLowerCase())) {
                    setError(`用户名 ${username} 已存在，请换一个用户名`);
                    return;
                  }
                  advance(
                    { id: "adminUsername", label: "管理员用户名", displayValue: username },
                    { ...draft, adminUsername: username },
                  );
                }}
              />
            </Box>
          </Box>
        );

      case "adminDisplayName":
        return (
          <Box flexDirection="column">
            <Text bold>管理员姓名</Text>
            <Text dimColor>显示在澄清与评论记录中的成员名称</Text>
            <Box marginTop={0}>
              <TextInput
                value={inputValue}
                onChange={(val) => {
                  setInputValue(val);
                  setError(undefined);
                }}
                defaultValue="管理员"
                error={error}
                onSubmit={(val) => {
                  const displayName = val.trim() || "管理员";
                  advance(
                    { id: "adminDisplayName", label: "管理员姓名", displayValue: displayName },
                    draft,
                    steps,
                    displayName,
                  );
                }}
              />
            </Box>
          </Box>
        );
    }
  };

  const isConfirm =
    currentStep === "gitignore" || currentStep === "skill" || currentStep === "createAdmin";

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
        <BrandHeader
          version={version}
          title="项目初始化向导"
          subtitle={`配置文件：${ctx.configFile}`}
        />
      </Box>

      {completed.length > 0 ? (
        <Box flexDirection="column" marginTop={1}>
          {completed.map((item) => (
            <Box key={item.id} flexDirection="row" gap={1}>
              <Text color={COLORS.success}>{SYMBOLS.ok}</Text>
              <Text dimColor>{item.label}</Text>
              <Text>{item.displayValue}</Text>
            </Box>
          ))}
        </Box>
      ) : null}

      <Box flexDirection="column" marginTop={1}>
        <Text dimColor>{`步骤 ${stepIndex + 1} / ${steps.length}`}</Text>
        {renderActivePrompt()}
      </Box>

      <Box marginTop={1}>
        <Text dimColor>
          {isConfirm
            ? `←/→ 或 y/n 切换 · Enter 确认${stepIndex > 0 ? " · Ctrl+B 上一步" : ""} · Esc / Ctrl+C 取消`
            : `Enter 确认 · 留空使用默认值${stepIndex > 0 ? " · Ctrl+B 上一步" : ""} · Esc / Ctrl+C 取消`}
        </Text>
      </Box>
    </Box>
  );
}
