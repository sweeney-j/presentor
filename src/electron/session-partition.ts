import crypto from "node:crypto";
import { session, type Session as ElectronSession } from "electron";

export type RawResponseHeaders = Record<string, string | string[]>;

function stripFrameAncestorsFromPolicy(policy: string): string {
  const directives = policy
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !/^frame-ancestors(?=$|\s)/i.test(part));
  return directives.join("; ");
}

function isPotentiallyTrustworthyUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:") {
      return true;
    }
    if (parsed.protocol === "http:") {
      const host = parsed.hostname.toLowerCase();
      return (
        host === "localhost" ||
        host.endsWith(".localhost") ||
        host === "127.0.0.1" ||
        host === "[::1]" ||
        host === "::1"
      );
    }
    return false;
  } catch {
    return false;
  }
}

function relaxSetCookieForFraming(cookieHeader: string): string {
  const withoutSameSiteOrSecure = cookieHeader
    .replace(/;\s*samesite\s*=\s*[^;]*/gi, "")
    .replace(/;\s*secure\b/gi, "")
    .trim();
  return `${withoutSameSiteOrSecure}; SameSite=None; Secure`;
}

export function stripFramingRestrictionHeaders(
  responseHeaders: RawResponseHeaders | undefined,
  requestUrl?: string,
): RawResponseHeaders | undefined {
  if (!responseHeaders) {
    return undefined;
  }

  const sanitized: RawResponseHeaders = {};
  const relaxCookies = isPotentiallyTrustworthyUrl(requestUrl);

  for (const [headerName, headerValue] of Object.entries(responseHeaders)) {
    const lower = headerName.toLowerCase();
    if (lower === "x-frame-options") {
      continue;
    }

    if (
      lower === "content-security-policy" ||
      lower === "content-security-policy-report-only"
    ) {
      const rawList = Array.isArray(headerValue) ? headerValue : [headerValue];
      const cleanedList = rawList
        .map((policy) => stripFrameAncestorsFromPolicy(policy))
        .filter((policy) => policy.length > 0);

      if (cleanedList.length > 0) {
        sanitized[headerName] = Array.isArray(headerValue) ? cleanedList : cleanedList[0]!;
      }
      continue;
    }

    if (lower === "set-cookie" && relaxCookies) {
      const rawCookies = Array.isArray(headerValue) ? headerValue : [headerValue];
      const rewritten = rawCookies.map((c) => relaxSetCookieForFraming(c));
      sanitized[headerName] = Array.isArray(headerValue) ? rewritten : rewritten[0]!;
      continue;
    }

    sanitized[headerName] = headerValue;
  }

  return sanitized;
}

export function createEphemeralPartitionName(runId: string = crypto.randomUUID()): string {
  // Never prefix with "persist:" so Electron keeps all storage strictly in memory (ADR-0004).
  return `presentor-ephemeral-${runId}`;
}

export function createEphemeralStageSession(
  partitionName: string = createEphemeralPartitionName(),
): ElectronSession {
  const stageSession = session.fromPartition(partitionName, { cache: false });

  stageSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      cancel: false,
      responseHeaders: stripFramingRestrictionHeaders(details.responseHeaders, details.url),
    });
  });

  return stageSession;
}
