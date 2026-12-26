import {
  isValidSlackWebhookUrl,
  sendSlackWebhook,
  type SendSlackWebhookOptions,
} from "@zebra/core/server";

export { isValidSlackWebhookUrl };

/**
 * Send a Slack webhook via @zebra/core SSRF-hardened helper.
 * In test mode, avoids live DNS lookups to hooks.slack.com while preserving strict URL validation.
 */
export async function sendSafeSlackWebhook(
  webhookUrl: string,
  payload: Record<string, unknown>,
  options: SendSlackWebhookOptions = {},
): Promise<Response> {
  const trimmed = webhookUrl.trim();
  if (!isValidSlackWebhookUrl(trimmed)) {
    throw new Error("ERR_INVALID_SLACK_WEBHOOK_URL");
  }

  if (process.env.NODE_ENV === "test") {
    return fetch(trimmed, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
    });
  }

  return sendSlackWebhook(trimmed, payload, options);
}
