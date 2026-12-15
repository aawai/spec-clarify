import { createHmac } from "node:crypto";
import type { WebhookConfig, WebhookEventType } from "./project.js";

export interface WebhookPayload {
  event: WebhookEventType;
  timestamp: string;
  projectTitle: string;
  item: {
    id: string;
    title: string;
    group?: string;
  };
  actor: {
    username?: string;
    displayName: string;
    role?: string;
  };
  summary: string;
  url?: string;
}

export interface WebhookDispatchInput {
  event: WebhookEventType;
  timestamp?: string;
  item: WebhookPayload["item"];
  actor: WebhookPayload["actor"];
  summary: string;
  url?: string;
}

export interface WebhookDispatcherOptions {
  /** Override environment lookup (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv;
  /** Override error logger (defaults to `console.error`). */
  logError?: (message: string) => void;
}

const ENV_VAR_REF_RE = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/;

/**
 * Resolves a configured webhook secret: supports `${ENV_VAR}` interpolation so secrets never need
 * to be committed in plaintext. Returns `undefined` when an interpolated env var is unset.
 */
export function resolveWebhookSecret(
  rawSecret: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  logError?: (message: string) => void,
): string | undefined {
  if (!rawSecret) return undefined;
  const trimmed = rawSecret.trim();
  const envMatch = ENV_VAR_REF_RE.exec(trimmed);
  if (envMatch?.[1]) {
    const val = env[envMatch[1]];
    if (!val) {
      logError?.(
        `[spec-clarify webhook] Environment variable "${envMatch[1]}" is not set; sending request without signature`,
      );
      return undefined;
    }
    return val;
  }
  return trimmed;
}

/** Computes `sha256=<hex>` HMAC signature header value for a raw JSON request body. */
export function signWebhookPayload(body: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

/** Strips userinfo credentials, query tokens (e.g. `?access_token=`), and fragments for safe logging. */
export function sanitizeWebhookUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return rawUrl.split(/[?#]/)[0] ?? rawUrl;
  }
}

/**
 * Zero-dependency fire-and-forget asynchronous webhook dispatcher.
 * Instantiated per application context (no module-level mutable state).
 */
export class WebhookDispatcher {
  private readonly projectTitle: string;
  private readonly hooks: readonly WebhookConfig[];
  private readonly env: NodeJS.ProcessEnv;
  private readonly logError: (message: string) => void;
  private readonly pending = new Set<Promise<void>>();

  constructor(
    projectTitle: string,
    hooks: readonly WebhookConfig[],
    options: WebhookDispatcherOptions = {},
  ) {
    this.projectTitle = projectTitle;
    this.hooks = hooks;
    this.env = options.env ?? process.env;
    this.logError = options.logError ?? ((msg) => console.error(msg));
  }

  /** Dispatches matching webhooks asynchronously without ever blocking or throwing. */
  dispatch(input: WebhookDispatchInput): void {
    if (this.hooks.length === 0) return;
    const matched = this.hooks.filter((hook) => hook.events.includes(input.event));
    if (matched.length === 0) return;

    const payload: WebhookPayload = {
      event: input.event,
      timestamp: input.timestamp ?? new Date().toISOString(),
      projectTitle: this.projectTitle,
      item: input.item,
      actor: input.actor,
      summary: input.summary,
      ...(input.url ? { url: input.url } : {}),
    };
    const body = JSON.stringify(payload);

    for (const hook of matched) {
      const task = this.deliver(hook, payload.event, body).finally(() => {
        this.pending.delete(task);
      });
      this.pending.add(task);
    }
  }

  /** Waits for all in-flight fire-and-forget deliveries (primarily for tests and graceful shutdown). */
  async flush(): Promise<void> {
    if (this.pending.size === 0) return;
    await Promise.allSettled(this.pending);
  }

  private async deliver(hook: WebhookConfig, event: WebhookEventType, body: string): Promise<void> {
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json; charset=utf-8",
        "User-Agent": "spec-clarify-webhook",
        "X-Spec-Clarify-Event": event,
      };
      const secret = resolveWebhookSecret(hook.secret, this.env, this.logError);
      if (secret) {
        headers["X-Spec-Clarify-Signature-256"] = signWebhookPayload(body, secret);
      }
      const response = await fetch(hook.url, {
        method: "POST",
        headers,
        body,
        signal: AbortSignal.timeout(hook.timeoutMs),
      });
      const safeUrl = sanitizeWebhookUrl(hook.url);
      if (!response.ok) {
        this.logError(
          `[spec-clarify webhook] Delivery failed (${response.status}) for ${event} -> ${safeUrl}`,
        );
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logError(
        `[spec-clarify webhook] Delivery error for ${event} -> ${sanitizeWebhookUrl(hook.url)}: ${reason}`,
      );
    }
  }
}
