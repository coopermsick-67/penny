import { handle } from "./api.mjs";
import handler from "vinext/server/fetch-handler";
import { runWithConnectorBinding } from "../lib/connector-context";
import type { ConnectorBinding } from "../lib/connector-contract.mjs";

// The label reader compiles WebAssembly and starts a worker, both from this site.
// ChatGPT may show the site in a frame. No other site can.
const securityPolicy = (nonce: string) =>
  [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://images.thdstatic.com https://mobileimages.lowes.com",
    "media-src 'self' blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self' https://chatgpt.com https://*.chatgpt.com",
  ].join("; ");

const worker = {
  async fetch(
    request: Request,
    env: Cloudflare.Env,
    ctx: ExecutionContext<{ CONNECTORS?: ConnectorBinding }>,
  ) {
    if (new URL(request.url).pathname.startsWith("/api/"))
      return handle(request, env);
    let binding = ctx.props?.CONNECTORS;
    // Local preview emulates the same request-scoped capability. This branch and
    // the auxiliary service binding are absent from production builds.
    if (import.meta.env.DEV && !binding && env.CONNECTORS) {
      const preview = env.CONNECTORS;
      const expiresAt = Date.now() + 60_000;
      binding = {
        async getContext() {
          if (Date.now() >= expiresAt)
            return { status: "request_context_expired" };
          return preview.getContext?.() ?? { status: "binding_unavailable" };
        },
        async invoke(connectorId, actionName, args) {
          if (Date.now() >= expiresAt) {
            return {
              status: "request_context_expired",
              message: "This request has expired. Please try again.",
            };
          }
          return preview.invoke(connectorId, actionName, args);
        },
      };
    }
    // The page carries one fresh nonce, so only this site's own scripts can run.
    const nonce = btoa(crypto.randomUUID());
    const policy = import.meta.env.DEV ? "" : securityPolicy(nonce);
    const headers = new Headers(request.headers);
    if (policy) headers.set("content-security-policy", policy);
    const response = await runWithConnectorBinding(binding, () =>
      handler.fetch(new Request(request, { headers }), env, ctx),
    );
    const safe = new Response(response.body, response);
    if (policy) safe.headers.set("Content-Security-Policy", policy);
    safe.headers.set("Strict-Transport-Security", "max-age=31536000");
    safe.headers.set("X-Content-Type-Options", "nosniff");
    safe.headers.set("Referrer-Policy", "same-origin");
    safe.headers.set("Permissions-Policy", "camera=(self), geolocation=(self), microphone=(), payment=()");
    return safe;
  },
};

export default worker;
