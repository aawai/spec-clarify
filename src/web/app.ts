import { Hono } from "hono";
import { compress } from "hono/compress";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";
import { SourceError } from "../project.js";
import { createAppServices, type AppOptions, type Env } from "./context.js";
import { registerActivityRoutes } from "./routes/activity.js";
import { registerAdminRoutes } from "./routes/admin.js";
import { registerAuthAndAccountRoutes, registerPreCsrfRoutes } from "./routes/auth.js";
import { registerDocsRoutes } from "./routes/docs.js";
import { registerTriageRoutes } from "./routes/triage.js";
import { isAllowedCsrfOrigin } from "./security.js";

export type { AppOptions } from "./context.js";

export function createApp(options: AppOptions) {
  const services = createAppServices(options);
  const { config, trustProxy, trustedOrigins, message } = services;
  const app = new Hono<Env>();

  // The item list for a few hundred items is several hundred KB of HTML; compressed it is a
  // small fraction of that, which matters on slow office networks. Skip binary/Range asset streams.
  const compressMiddleware = compress();
  app.use(async (c, next) => {
    if (c.req.path === "/docs/asset" || c.req.path.startsWith("/assets/fonts/")) return next();
    return compressMiddleware(c, next);
  });

  app.use(async (c, next) => {
    await next();
    if (!c.res.headers.has("Content-Security-Policy")) {
      const images = config.allowExternalImages ? "* data:" : "'self' data:";
      c.header(
        "Content-Security-Policy",
        `default-src 'self'; img-src ${images}; style-src 'self' 'unsafe-inline'; script-src 'self'; form-action 'self'; frame-ancestors 'none'`,
      );
    }
    c.header("X-Content-Type-Options", "nosniff");
  });

  // Bearer-authenticated `/mcp` is registered before CSRF and cookie session guards.
  registerPreCsrfRoutes(app, services);

  app.use(
    csrf({
      origin: (origin, c) => isAllowedCsrfOrigin(origin, c, { trustedOrigins, trustProxy }),
    }),
  );

  app.onError((error, c) => {
    // Middleware rejections (CSRF) carry their own response; they are not server faults.
    if (error instanceof HTTPException) return error.getResponse();
    if (error instanceof SourceError) {
      // Nothing is shown or recorded until the sources parse again: records must never attach to
      // an item text that the site can no longer read.
      return message(
        c,
        503,
        "文档加载失败",
        error.message,
        undefined,
        "请修复文档后刷新页面；恢复前全站暂停访问与提交。",
      );
    }
    console.error(error);
    return c.text("服务内部错误，请稍后重试或联系管理员", 500);
  });

  // Public routes (healthz, static assets, login), session guard, dev SSE, logout, and account.
  registerAuthAndAccountRoutes(app, services);
  registerAdminRoutes(app, services);

  // Authenticated workbench, item submission, export, activity feed, and document/asset routes.
  registerTriageRoutes(app, services);
  registerActivityRoutes(app, services);
  registerDocsRoutes(app, services);

  return app;
}
