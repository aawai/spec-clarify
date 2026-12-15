import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import {
  resolveWebhookSecret,
  sanitizeWebhookUrl,
  signWebhookPayload,
  WebhookDispatcher,
  type WebhookPayload,
} from "./webhook.js";

test("resolveWebhookSecret interpolates ${ENV_VAR} and falls back cleanly for plaintext or missing vars", () => {
  const warnings: string[] = [];
  assert.equal(
    resolveWebhookSecret("${MY_HOOK_SECRET}", { MY_HOOK_SECRET: "s3cr3t" }, (m) =>
      warnings.push(m),
    ),
    "s3cr3t",
  );
  assert.equal(warnings.length, 0);

  assert.equal(
    resolveWebhookSecret("${MISSING_VAR}", {}, (m) => warnings.push(m)),
    undefined,
  );
  assert.equal(warnings.length, 1);

  assert.equal(resolveWebhookSecret("plain-secret", {}), "plain-secret");
  assert.equal(resolveWebhookSecret(undefined, {}), undefined);

  assert.equal(
    sanitizeWebhookUrl(
      "https://user:pass@oapi.dingtalk.com/robot/send?access_token=secret123#frag",
    ),
    "https://oapi.dingtalk.com/robot/send",
  );
});

test("WebhookDispatcher delivers signed JSON payloads, filters events, and isolates timeouts/errors", async () => {
  const received: Array<{
    path: string;
    eventHeader: string | undefined;
    sigHeader: string | undefined;
    rawBody: string;
    json: WebhookPayload;
  }> = [];

  const server = createServer((req, res) => {
    if (req.url === "/slow") {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.statusCode = 200;
          res.end("too late");
        }
      }, 1500);
      return;
    }
    if (req.url?.startsWith("/fail")) {
      res.statusCode = 500;
      res.end("boom");
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      received.push({
        path: req.url ?? "",
        eventHeader: req.headers["x-spec-clarify-event"] as string | undefined,
        sigHeader: req.headers["x-spec-clarify-signature-256"] as string | undefined,
        rawBody,
        json: JSON.parse(rawBody) as WebhookPayload,
      });
      res.statusCode = 204;
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const errors: string[] = [];

  try {
    const dispatcher = new WebhookDispatcher(
      "示例项目",
      [
        {
          url: `${baseUrl}/hook`,
          events: ["clarification", "assignment"],
          secret: "${TEST_HOOK_SECRET}",
          timeoutMs: 5000,
        },
        {
          url: `${baseUrl}/fail?access_token=secret123`,
          events: ["clarification"],
          timeoutMs: 5000,
        },
        {
          url: `${baseUrl}/slow`,
          events: ["question"],
          timeoutMs: 500,
        },
      ],
      {
        env: { TEST_HOOK_SECRET: "top-secret-key" },
        logError: (msg) => errors.push(msg),
      },
    );

    // 1. Matching event delivers signed payload to /hook and logs failure for /fail without throwing
    dispatcher.dispatch({
      event: "clarification",
      item: { id: "A1", title: "锁定时长", group: "登录" },
      actor: { username: "pm", displayName: "产品", role: "product" },
      summary: "锁定 15 分钟",
      url: "http://localhost:3100/items/A1",
    });

    // 2. Non-matching event for /hook is ignored by /hook, hits /slow and times out cleanly
    dispatcher.dispatch({
      event: "question",
      item: { id: "A1", title: "锁定时长", group: "登录" },
      actor: { username: "dev", displayName: "开发", role: "engineer" },
      summary: "需要管理员解锁吗？",
    });

    await dispatcher.flush();

    assert.equal(received.length, 1);
    const hit = received[0]!;
    assert.equal(hit.path, "/hook");
    assert.equal(hit.eventHeader, "clarification");
    assert.equal(hit.sigHeader, signWebhookPayload(hit.rawBody, "top-secret-key"));
    assert.equal(hit.json.projectTitle, "示例项目");
    assert.equal(hit.json.item.id, "A1");
    assert.equal(hit.json.actor.username, "pm");
    assert.equal(hit.json.summary, "锁定 15 分钟");

    assert.ok(
      errors.some((msg) => msg.includes("Delivery failed (500)")),
      `expected 500 log, got: ${errors.join(" | ")}`,
    );
    assert.ok(
      errors.every((msg) => !msg.includes("secret123")),
      `expected query token redacted from logs, got: ${errors.join(" | ")}`,
    );
    assert.ok(
      errors.some((msg) => msg.includes("/slow")),
      `expected timeout error log for /slow, got: ${errors.join(" | ")}`,
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
