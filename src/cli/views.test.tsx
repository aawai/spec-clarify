import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProjectConfig, Workspace } from "../project.js";
import { buildReview } from "../review/model.js";
import { suggestCommand } from "./args.js";
import { COMMAND_HELP } from "./help-data.js";
import { renderToPlainOrAnsi, stripAnsi } from "./render.js";
import { DataTable } from "./ui/primitives.js";
import { isColorDisabled, renderProgressBar, terminalLink } from "./ui/theme.js";
import { displayWidth, formatBytes } from "./ui/width.js";
import { BackupView } from "./views/BackupView.js";
import { CheckView } from "./views/CheckView.js";
import { RuntimeErrorView, UsageErrorView } from "./views/ErrorView.js";
import { ExportView } from "./views/ExportView.js";
import { CommandHelpView, GlobalHelpView } from "./views/HelpView.js";
import { InitSummaryView } from "./views/InitSummaryView.js";
import { DiffView, ListView, ShowView, StatusView } from "./views/InspectView.js";
import { ResolutionFailureView, ResolutionSuccessView } from "./views/ResolutionView.js";
import { ServeBannerView } from "./views/ServeView.js";
import { SkillCheckView, SkillInstallView, SkillLegacyWarningView } from "./views/SkillView.js";
import { TokenCreatedView, TokenListView, TokenRevokedView } from "./views/TokenView.js";
import {
  UserCreatedView,
  UserListView,
  UserPasswordResetView,
  UserUpdatedView,
} from "./views/UserView.js";

test("displayWidth, formatBytes, and suggestCommand handle CJK and typos accurately", () => {
  assert.equal(displayWidth("abc"), 3);
  assert.equal(displayWidth("中文"), 4);
  assert.equal(displayWidth("登录 A1"), 7);
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(2048), "2.0 KB");
  assert.equal(suggestCommand("serv"), "serve");
  assert.equal(suggestCommand("chck"), "check");
  assert.equal(suggestCommand("usr"), "user");
  assert.equal(suggestCommand("zzzzzz"), undefined);
});

test("Help views render global groups and per-command details cleanly without ANSI", () => {
  const globalOut = renderToPlainOrAnsi(<GlobalHelpView version="0.4.0" />, {
    columns: 88,
    color: false,
  });
  assert.match(globalOut, /spec-clarify v0\.4\.0/);
  assert.match(globalOut, /项目与站点/);
  assert.match(globalOut, /落地回执/);
  assert.match(globalOut, /账号与令牌/);
  assert.match(globalOut, /AI 与工具集成/);
  assert.equal(globalOut, stripAnsi(globalOut));

  const tokenOut = renderToPlainOrAnsi(
    <CommandHelpView version="0.4.0" spec={COMMAND_HELP.token!} />,
    { columns: 88, color: false },
  );
  assert.match(tokenOut, /--scopes/);
  assert.match(tokenOut, /--expires-days/);

  const serveOut = renderToPlainOrAnsi(
    <CommandHelpView version="0.4.0" spec={COMMAND_HELP.serve!} />,
    { columns: 88, color: false },
  );
  assert.match(serveOut, /SPEC_CLARIFY_PORT/);
  assert.match(serveOut, /--secure-cookies/);
  assert.match(serveOut, /示例/);
});

test("CheckView renders group breakdown, severity distribution, and exact summary phrase", () => {
  const group = {
    key: "reviews/product.md#login",
    source: "reviews/product.md",
    title: "登录",
    label: "登录",
    section: "产品审核",
  };
  const review = buildReview([
    {
      groups: [group],
      drafts: [
        {
          id: "L1",
          title: "锁定时长",
          group,
          severity: "高",
          fields: [],
          body: "待确认。",
          relatedText: [],
          line: 5,
          endLine: 10,
        },
      ],
    },
  ]);

  const config: ProjectConfig = {
    title: "测试项目",
    root: "/tmp/demo",
    documentPatterns: ["specs/*.md"],
    assetPatterns: [],
    revisions: [],
    reviews: [{ path: "reviews/product.md", parse: () => ({ groups: [], drafts: [] }) }],
    severities: ["高", "中"],
    databasePath: "/tmp/demo/data/spec-clarify.db",
    trustDocumentHtml: false,
    allowExternalImages: false,
  };

  const reviewDoc = { path: "reviews/product.md", title: "产品审核", source: "", lineCount: 10 };
  const workspace: Workspace = {
    review,
    reviews: [reviewDoc],
    documents: [reviewDoc, { path: "specs/login.md", title: "登录", source: "", lineCount: 20 }],
    assets: [],
    resolve: () => undefined,
    resolveAsset: () => undefined,
  };

  const out = renderToPlainOrAnsi(
    <CheckView config={config} configPath="spec-clarify.config.json" workspace={workspace} />,
    { columns: 88, color: false },
  );
  assert.match(out, /校验通过/);
  assert.match(out, /严重度分布/);
  assert.match(out, /高 1/);
  assert.match(out, /共 1 个条目、1 个分组；1 份审核文档、1 份源文档/);

  const fallbackWorkspace: Workspace = {
    ...workspace,
    assets: [
      {
        path: "docs/小包客户预报及余额监控/图片和附件/001.png",
        size: 128,
        mime: "image/png",
        kind: "image",
        inline: true,
        source: "referenced",
      },
    ],
  };
  const fallbackOut = renderToPlainOrAnsi(
    <CheckView
      config={config}
      configPath="spec-clarify.config.json"
      workspace={fallbackWorkspace}
    />,
    { columns: 100, color: false },
  );
  assert.match(fallbackOut, /1 份引用兜底资源/);
  assert.match(fallbackOut, /存在未在配置 assets 中声明的引用资源/);
  assert.match(fallbackOut, /docs\/小包客户预报及余额监控\/图片和附件\/001\.png/);
  assert.match(fallbackOut, /"assets": \["docs\/小包客户预报及余额监控\/图片和附件\/\*\*\/\*"\]/);
});

test("ServeBannerView renders local/LAN URLs, MCP mode, and zero-user warning", () => {
  const out = renderToPlainOrAnsi(
    <ServeBannerView
      version="0.4.0"
      title="测试站点"
      address="0.0.0.0"
      port={3100}
      lanAddresses={["192.168.1.20"]}
      itemCount={12}
      groupCount={3}
      reviewCount={1}
      sourceDocCount={2}
      revisionCount={1}
      assetCount={4}
      databasePath="/tmp/data/spec-clarify.db"
      secureCookies={false}
      mcpEnabled={true}
      userCount={0}
      configFlag=" -c custom.json"
      devReload={true}
    />,
    { columns: 88, color: false },
  );
  assert.match(out, /服务运行中/);
  assert.match(out, /开发热重载/);
  assert.match(out, /http:\/\/127\.0\.0\.1:3100/);
  assert.match(out, /http:\/\/192\.168\.1\.20:3100/);
  assert.match(out, /已启用 \/mcp（按 PAT 权限）/);
  assert.match(out, /尚无可用账号/);
  assert.match(out, /user add admin --name <姓名> --role admin -c custom\.json/);

  const legacyOut = renderToPlainOrAnsi(
    <ServeBannerView
      version="0.7.3"
      title="测试站点"
      address="127.0.0.1"
      port={3100}
      itemCount={1}
      groupCount={1}
      reviewCount={1}
      sourceDocCount={1}
      revisionCount={0}
      assetCount={0}
      databasePath="/tmp/data/spec-clarify.db"
      secureCookies={true}
      mcpEnabled={true}
      legacyMcpToken={true}
      userCount={1}
      configFlag=""
      devReload={false}
    />,
    { columns: 88, color: false },
  );
  assert.match(legacyOut, /已启用 \/mcp（按 PAT 权限 · 兼容只读静态令牌）/);
});

test("User, Resolution, Skill, Export, InitSummary, and Error views render production copy", () => {
  const emptyUsers = renderToPlainOrAnsi(<UserListView users={[]} />, { color: false });
  assert.match(emptyUsers, /暂无账号/);

  const userList = renderToPlainOrAnsi(
    <UserListView
      users={[
        { id: 1, username: "admin", displayName: "张敏", role: "admin", disabled: false },
        { id: 2, username: "pm", displayName: "李明", role: "product", disabled: true },
      ]}
    />,
    { color: false },
  );
  assert.match(userList, /共 2 个账号 · 已启用 1 · 已停用 1/);

  const created = renderToPlainOrAnsi(
    <UserCreatedView username="admin" displayName="张敏" role="admin" password="secret-password" />,
    { color: false },
  );
  assert.match(created, /初始密码：secret-password/);

  const reset = renderToPlainOrAnsi(
    <UserPasswordResetView username="admin" password="new-password" />,
    { color: false },
  );
  assert.match(reset, /新密码：new-password/);

  const roleChanged = renderToPlainOrAnsi(
    <UserUpdatedView
      action={{ kind: "role", username: "pm", previousRole: "engineer", nextRole: "product" }}
    />,
    { color: false },
  );
  assert.match(roleChanged, /原角色：工程/);

  const resOk = renderToPlainOrAnsi(
    <ResolutionSuccessView
      action="applied"
      items={[{ itemId: "L1", clarificationId: 7 }]}
      actor="ai"
      note="已回填"
      totalRequested={1}
    />,
    { color: false },
  );
  assert.match(resOk, /L1 已标记为已落地（澄清 #7）/);

  const resFail = renderToPlainOrAnsi(
    <ResolutionFailureView items={[{ itemId: "L2", message: "条目尚未澄清" }]} />,
    { color: false },
  );
  assert.match(resFail, /L2 失败：条目尚未澄清/);

  const skillInstall = renderToPlainOrAnsi(
    <SkillInstallView
      result={{
        version: "0.4.0",
        target: "/tmp/.agents/skills/spec-clarify",
        updated: true,
        fileCount: 7,
        removedFiles: ["references/old.md"],
      }}
    />,
    { color: false },
  );
  assert.match(skillInstall, /已更新 spec-clarify Skill/);
  assert.match(skillInstall, /references\/old\.md/);

  const skillLegacy = renderToPlainOrAnsi(
    <SkillLegacyWarningView legacyDir="/tmp/.agents/skills/spec-clarify-review" />,
    { color: false },
  );
  assert.match(skillLegacy, /spec-clarify-review/);

  const skillDrifted = renderToPlainOrAnsi(
    <SkillCheckView
      result={{
        status: "drifted",
        version: "0.4.0",
        target: "/tmp/.agents/skills/spec-clarify",
        targetFlag: "",
        missing: ["SKILL.md"],
        modified: [],
        extra: ["old.md"],
      }}
    />,
    { color: false },
  );
  assert.match(skillDrifted, /缺失/);
  assert.match(skillDrifted, /多余文件/);

  const exportOut = renderToPlainOrAnsi(
    <ExportView outputPath="docs/out.md" itemCount={5} byteLength={2048} />,
    { color: false },
  );
  assert.match(exportOut, /已导出澄清记录/);
  assert.match(exportOut, /2\.0 KB/);

  const initSummary = renderToPlainOrAnsi(
    <InitSummaryView
      result={{
        configFile: "/tmp/spec-clarify.config.json",
        title: "演示项目",
        documents: ["docs/**/*.md"],
        database: "custom/my.db",
        reviewPath: "/tmp/docs/review.md",
        reviewStatus: "created",
        gitignorePath: "/tmp/.gitignore",
        gitignoreStatus: "skipped",
        configFlag: "",
      }}
    />,
    { color: false },
  );
  assert.match(initSummary, /项目初始化完成/);
  assert.match(initSummary, /建议忽略本地数据库/);
  assert.match(initSummary, /custom\/my\.db\*/);
  assert.match(initSummary, /npx spec-clarify check/);

  const backupOut = renderToPlainOrAnsi(
    <BackupView source="data/spec-clarify.db" destination="backups/a.db" bytes={4096} />,
    { color: false },
  );
  assert.match(backupOut, /已完成在线热备/);
  assert.match(backupOut, /4\.0 KB/);

  const tokenListOut = renderToPlainOrAnsi(
    <TokenListView
      tokens={[
        {
          id: 1,
          userId: 1,
          name: "Cursor",
          scopes: ["read", "comment"],
          createdAt: "2026-01-01T00:00:00.000Z",
          owner: {
            id: 1,
            username: "dev",
            displayName: "开发",
            role: "engineer",
            disabled: false,
          },
        },
      ]}
    />,
    { color: false },
  );
  assert.match(tokenListOut, /Cursor/);
  assert.match(tokenListOut, /共 1 个令牌，其中有效 1 个/);

  const tokenCreatedOut = renderToPlainOrAnsi(
    <TokenCreatedView
      id={2}
      username="dev"
      name="Antigravity"
      scopes={["read", "resolve"]}
      token="sc_pat_demo123"
    />,
    { color: false },
  );
  assert.match(tokenCreatedOut, /已创建个人访问令牌/);
  assert.match(tokenCreatedOut, /sc_pat_demo123/);
  assert.match(tokenCreatedOut, /明文令牌仅展示一次/);

  const tokenRevokedOut = renderToPlainOrAnsi(<TokenRevokedView id={2} />, { color: false });
  assert.match(tokenRevokedOut, /已吊销令牌 #2/);

  const usageErr = renderToPlainOrAnsi(
    <UsageErrorView message="无效命令：serv" suggestion="serve" />,
    { color: false },
  );
  assert.match(usageErr, /参数错误/);
  assert.match(usageErr, /spec-clarify serve/);

  const runtimeErr = renderToPlainOrAnsi(
    <RuntimeErrorView title="校验失败" message="条目编号重复：L1" hint="请修改审核文档" />,
    { color: false },
  );
  assert.match(runtimeErr, /校验失败/);
  assert.match(runtimeErr, /条目编号重复：L1/);
});

test("Inspect views (StatusView, ListView, ShowView, DiffView) and truncated CheckView summary render cleanly", () => {
  const listResult = {
    projectTitle: "演示项目",
    total: 1,
    offset: 0,
    limit: 100,
    removedItemIds: ["OLD1"],
    summary: {
      total: 3,
      open: 1,
      clarified: 1,
      stale: 1,
      awaitingReply: 1,
      pending: 2,
      applied: 1,
      unappliedClarified: 0,
    },
    groups: [
      { key: "g1", title: "登录", label: "登录", section: "", total: 3, clarified: 1, pending: 2 },
    ],
    items: [
      {
        id: "L1",
        title: "锁定时长",
        groupKey: "g1",
        groupTitle: "登录",
        severity: "高",
        status: "stale" as const,
        statusLabel: "需复核",
        awaitingReply: true,
        applied: false,
        entryCount: 2,
        assignee: { username: "dev", displayName: "开发", role: "engineer" as const },
      },
    ],
  };

  const statusOut = renderToPlainOrAnsi(<StatusView result={listResult} />, { color: false });
  assert.match(statusOut, /演示项目/);
  assert.match(statusOut, /1\/3 \(33%\)/);
  assert.match(statusOut, /需复核 1/);
  assert.match(statusOut, /保留 1 条已从审核文档移除/);

  const listOut = renderToPlainOrAnsi(<ListView result={listResult} />, { color: false });
  assert.match(listOut, /L1/);
  assert.match(listOut, /需复核·待回复/);
  assert.match(listOut, /展示 1 \/ 1 条匹配项/);

  const showOut = renderToPlainOrAnsi(
    <ShowView
      items={[
        {
          id: "L1",
          title: "锁定时长",
          group: { key: "g1", title: "登录", section: "", source: "review.md" },
          line: 5,
          severity: "高",
          status: "stale",
          statusLabel: "需复核",
          awaitingReply: true,
          applied: false,
          assignee: { username: "dev", displayName: "开发", role: "engineer" },
          fields: [{ label: "建议", value: "锁定 15 分钟" }],
          body: "正文内容",
          staleDiff: "--- clarification #1\n+++ current\n@@ -1,1 +1,1 @@\n-旧标题\n+新标题",
          entries: [
            {
              id: 1,
              kind: "clarification",
              kindLabel: "澄清",
              author: "产品",
              role: "product",
              roleLabel: "产品",
              body: "15 分钟",
              itemDigest: "d1",
              stale: true,
              createdAt: "2026-03-01T10:00:00.000Z",
            },
            {
              id: 2,
              kind: "comment",
              kindLabel: "评论",
              author: "开发",
              role: "engineer",
              roleLabel: "研发",
              body: "需要解锁吗？",
              itemDigest: "d2",
              stale: false,
              needsReply: true,
              anchor: {
                path: "specs/login.md",
                originalLine: 3,
                status: "relocated",
                currentLine: 4,
              },
              createdAt: "2026-03-01T10:05:00.000Z",
            },
          ],
        },
      ]}
    />,
    { color: false },
  );
  assert.match(showOut, /条目内容变更对照（staleDiff）/);
  assert.match(showOut, /-旧标题/);
  assert.match(showOut, /\+新标题/);
  assert.match(showOut, /\[行内 specs\/login\.md:4\]/);

  const diffOut = renderToPlainOrAnsi(
    <DiffView
      diff={{
        path: "specs/login.md",
        title: "登录",
        base: { id: "baseline", label: "基线" },
        target: { id: "v1", label: "修订一", sourcePath: "revs/v1/specs/login.md" },
        changed: true,
        stats: { changed: true, added: 1, removed: 1 },
        unifiedDiff: "@@ -1,1 +1,1 @@\n-旧行\n+新行",
      }}
    />,
    { color: false },
  );
  assert.match(diffOut, /specs\/login\.md/);
  assert.match(diffOut, /基线 → 修订一/);
  assert.match(diffOut, /\+新行/);

  const overviewOut = renderToPlainOrAnsi(
    <DiffView
      documents={{
        projectTitle: "演示项目",
        configuredRevisions: [{ id: "v1", label: "修订一", dir: "revs/v1" }],
        documents: [
          {
            path: "specs/login.md",
            title: "登录",
            lineCount: 10,
            isReview: false,
            revisions: [
              {
                id: "v1",
                label: "修订一",
                path: "revs/v1/specs/login.md",
                changed: true,
                added: 2,
                removed: 1,
              },
            ],
          },
        ],
      }}
    />,
    { color: false },
  );
  assert.match(overviewOut, /修订变更文档概览/);
  assert.match(overviewOut, /v1\(\+2\/-1\)/);

  // CheckView with > 20 warnings renders code frequency summary
  const review = buildReview([
    {
      groups: [{ key: "r#g", source: "review.md", title: "组", label: "组", section: "" }],
      drafts: [
        {
          id: "A1",
          group: { key: "r#g", source: "review.md", title: "组", label: "组", section: "" },
          title: "条目",
          fields: [],
          relatedText: [],
          line: 3,
          endLine: 5,
        },
      ],
    },
  ]);
  const cfg: ProjectConfig = {
    root: "/tmp",
    title: "演示",
    documentPatterns: [],
    assetPatterns: [],
    revisions: [],
    reviews: [{ path: "review.md", parse: () => ({ groups: [], drafts: [] }) }],
    severities: ["高"],
    databasePath: "/tmp/db.sqlite",
    trustDocumentHtml: false,
    allowExternalImages: false,
  };
  const ws: Workspace = {
    review,
    reviews: [{ path: "review.md", title: "审核", source: "", lineCount: 10 }],
    documents: [{ path: "review.md", title: "审核", source: "", lineCount: 10 }],
    assets: [],
    resolve: () => undefined,
    resolveAsset: () => undefined,
  };
  const warnings = Array.from({ length: 22 }, (_, i) => ({
    severity: "warning" as const,
    code: (i < 15 ? "PRD_JARGON" : "MISSING_SEVERITY") as "PRD_JARGON" | "MISSING_SEVERITY",
    file: "review.md",
    line: i + 1,
    itemId: "A1",
    message: `警告 ${i + 1}`,
  }));
  const checkTruncOut = renderToPlainOrAnsi(
    <CheckView
      config={cfg}
      configPath="spec-clarify.config.json"
      workspace={ws}
      result={{
        ok: true,
        strictOk: false,
        summary: {
          items: 1,
          groups: 1,
          reviews: 1,
          sourceDocuments: 0,
          revisions: 0,
          assets: 0,
          fallbackAssets: 0,
          errors: 0,
          warnings: 22,
        },
        suggestedAssets: [],
        unknownSeverities: [],
        diagnostics: warnings,
      }}
    />,
    { color: false },
  );
  assert.match(checkTruncOut, /按类型统计：PRD_JARGON ×15 · MISSING_SEVERITY ×7/);
});

test("CLI Swiss monochrome theme: fractional progress bars, OSC 8 links, NO_COLOR, and narrow DataTable", () => {
  assert.equal(renderProgressBar(0, 10, 8), "────────");
  assert.equal(renderProgressBar(10, 10, 8), "████████");
  assert.match(renderProgressBar(3, 10, 8), /^[█▏▎▍▌▋▊▉─]{8}$/);
  assert.equal(renderProgressBar(5, 10, 8, true), "====----");

  assert.equal(isColorDisabled({ NO_COLOR: "1" }), true);
  assert.equal(isColorDisabled({ FORCE_COLOR: "0" }), true);
  assert.equal(isColorDisabled({}), false);

  assert.equal(terminalLink("A\x1b[31m1", "https://example.com/\x07test", false), "A[31m1");
  const osc8 = terminalLink("specs/login.md:3", "file:///tmp/login.md", true);
  assert.equal(osc8, "\u001b]8;;file:///tmp/login.md\u0007specs/login.md:3\u001b]8;;\u0007");

  const narrowTable = renderToPlainOrAnsi(
    <DataTable
      terminalWidth={60}
      columns={[
        { key: "id", header: "编号" },
        { key: "title", header: "标题" },
      ]}
      rows={[
        { id: { text: "A1" }, title: { text: "锁定时长" } },
        { id: { text: "A2" }, title: { text: "会话续期" } },
      ]}
    />,
    { color: false },
  );
  assert.match(narrowTable, /编号:\s*A1/);
  assert.match(narrowTable, /标题:\s*锁定时长/);
  assert.match(narrowTable, /─+/);
});
