import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import { API_ENDPOINTS, type ApiEndpointContract } from "@/lib/api/contracts";

/**
 * Consumer ↔ contract comparison (API_CONTRACT.md §3).
 *
 * The registry in `lib/api/contracts.ts` describes what the backend *serves*.
 * This suite proves the other direction: every `/api/...` reference that
 * actually exists in the UI or the operator smoke scripts resolves to a
 * documented endpoint, uses only documented query parameters, and is listed in
 * `API_CONTRACT.md`. A handler rename, a dropped query parameter, or a new
 * call site the doc does not know about fails here.
 *
 * Scope is the real consumer surface only — `app/**` + `components/**` for the
 * browser and `scripts/dev/**` for the non-browser smoke scripts. `app/api/**`
 * is the provider side; tests are not consumers.
 */

const ROOT = process.cwd();

const UI_ROOTS = ["app", "components"];
const SCRIPT_ROOTS = ["scripts/dev"];
const SOURCE_EXTENSIONS = /\.(?:ts|tsx|mjs|js)$/;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      // The route handlers themselves are the provider, not a consumer.
      if (full === join(ROOT, "app", "api")) continue;
      walk(full, out);
    } else if (SOURCE_EXTENSIONS.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/** Remove comments so prose about an endpoint is not mistaken for a call. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    // The `[^:]` guard keeps `https://` from being read as a line comment.
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

interface Usage {
  readonly file: string;
  readonly reference: string;
  readonly path: string;
  readonly queryKeys: readonly string[];
}

/**
 * Normalise a URL literal to the registry's template form:
 * `${SITE}/api/documents/${id}` and `/api/documents/<uuid>` both become
 * `/api/documents/[param]`. Static route segments are preserved so the
 * comparison stays exact.
 */
function normalise(reference: string): { path: string; queryKeys: string[] } {
  const start = reference.indexOf("/api/");
  const withoutOrigin = start === -1 ? reference : reference.slice(start);
  const [rawPath, rawQuery = ""] = withoutOrigin.split("?");
  const path = rawPath
    .replace(/\$\{[^}]*\}/g, "[param]")
    // Registry templates (`[id]`) and concrete ids both match one segment.
    .replace(/\[[^\]/]+\]/g, "[param]")
    .replace(/\/+$/, "");
  const queryKeys = rawQuery
    .split("&")
    .map((pair) => pair.split("=")[0]?.trim())
    .filter((key): key is string => Boolean(key));
  return { path, queryKeys };
}

/** Match a normalised path against the registry, treating `[param]` as a wildcard. */
function endpointFor(path: string): ApiEndpointContract | undefined {
  const segments = path.split("/");
  return endpoints.find((endpoint) => {
    const template = normalise(endpoint.path).path.split("/");
    if (template.length !== segments.length) return false;
    return template.every((segment, index) =>
      segment === "[param]" ? segments[index].length > 0 : segment === segments[index],
    );
  });
}

/**
 * Local variables that hold an API path, e.g.
 * `const qrSrc = \`/api/passes/${passId}/qr\`` → `qrSrc: "/api/passes/[param]/qr"`.
 * A query suffix (`${qrSrc}?format=png`) is built on such a binding, not on a
 * literal that contains `/api/`, so it needs this second pass.
 */
function pathBindings(source: string): Map<string, { path: string; queryKeys: string[] }> {
  const bindings = new Map<string, { path: string; queryKeys: string[] }>();
  for (const match of source.matchAll(
    /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*[`"']([^`"'\n]*\/api\/[^`"'\n]*)[`"']/g,
  )) {
    bindings.set(match[1]!, normalise(match[2]!));
  }
  return bindings;
}

/** Every `${binding}?query` suffix that adds parameters to a bound API path. */
function querySuffixUsages(
  file: string,
  source: string,
  bindings: Map<string, { path: string; queryKeys: string[] }>,
): Usage[] {
  const usages: Usage[] = [];
  for (const match of source.matchAll(/[`"]\$\{([A-Za-z_$][\w$]*)\}\?([^`"\n]+)[`"]/g)) {
    const base = bindings.get(match[1]!);
    if (!base) continue;
    const queryKeys = match[2]!
      .split("&")
      .map((pair) => pair.split("=")[0]?.trim())
      .filter((key): key is string => Boolean(key));
    usages.push({
      file: relative(ROOT, file),
      reference: `${match[1]}?${match[2]}`,
      path: base.path,
      queryKeys,
    });
  }
  return usages;
}

/** Every `/api/...` string or template literal in one file. */
function usagesIn(file: string): Usage[] {
  const source = stripComments(readFileSync(file, "utf8"));
  const literals = source.matchAll(/["'`]([^"'`\n]*?\/api\/[^"'`\n]*?)["'`]/g);
  const usages: Usage[] = [];
  for (const match of literals) {
    const reference = match[1];
    const { path, queryKeys } = normalise(reference);
    // A bare `/api/` prefix test (`href.startsWith("/api/")`) is not a call.
    if (!/^\/api\/[^/]/.test(path)) continue;
    usages.push({ file: relative(ROOT, file), reference, path, queryKeys });
  }
  usages.push(...querySuffixUsages(file, source, pathBindings(source)));
  return usages;
}

const uiFiles = UI_ROOTS.flatMap((root) => walk(join(ROOT, root)));
const scriptFiles = SCRIPT_ROOTS.flatMap((root) => walk(join(ROOT, root)));
const uniqueUsages = (usages: Usage[]) => {
  const seen = new Map<string, Usage>();
  for (const usage of usages) seen.set(`${usage.file}|${usage.reference}`, usage);
  return [...seen.values()];
};
const uiUsages = uniqueUsages(uiFiles.flatMap(usagesIn));
const scriptUsages = uniqueUsages(scriptFiles.flatMap(usagesIn));
const allUsages = [...uiUsages, ...scriptUsages];

const endpoints = Object.values(API_ENDPOINTS) as ApiEndpointContract[];

function allowedQueryKeys(endpoint: ApiEndpointContract): Set<string> {
  return new Set(endpoint.queryParameters.map((parameter) => parameter.name));
}

describe("every frontend/script call site resolves to a documented endpoint", () => {
  it("discovers the real consumer surface", () => {
    // If a refactor moves the API call out of these directories the suite would
    // silently stop checking anything, so pin the minimum it knows about.
    expect(uiUsages.length).toBeGreaterThanOrEqual(3);
    expect(scriptUsages.length).toBeGreaterThanOrEqual(3);
  });

  it.each(allUsages)("$reference", (usage) => {
    const endpoint = endpointFor(usage.path);
    expect(
      endpoint,
      `${usage.file} calls ${usage.path}, which no API_ENDPOINTS entry documents`,
    ).toBeDefined();
  });

  it("uses only query parameters the endpoint documents", () => {
    for (const usage of allUsages) {
      const endpoint = endpointFor(usage.path);
      if (!endpoint) continue;
      const allowed = allowedQueryKeys(endpoint);
      for (const key of usage.queryKeys) {
        expect(
          allowed.has(key),
          `${usage.file} sends ?${key}= to ${usage.path}, but the contract documents ${[
            ...allowed,
          ].join(", ") || "no query parameters"}`,
        ).toBe(true);
      }
    }
  });
});

describe("documented query parameters are the ones consumers actually send", () => {
  const sourceByUsage = allUsages.map((usage) => ({
    usage,
    endpoint: endpointFor(usage.path),
  }));

  it.each(
    endpoints
      .filter((endpoint) => endpoint.queryParameters.length > 0)
      .flatMap((endpoint) =>
        endpoint.queryParameters.map((parameter) => [endpoint.id, parameter.name] as const),
      ),
  )("%s documents ?%s and a consumer sends it", (endpointId, name) => {
    const endpoint = API_ENDPOINTS[endpointId as keyof typeof API_ENDPOINTS];
    const usedSomewhere = allUsages.some(
      (usage) => endpointFor(usage.path) === endpoint && usage.queryKeys.includes(name),
    );
    expect(usedSomewhere, `nothing sends ?${name}= to ${endpoint.path}`).toBe(true);
  });

  it("finds no orphan consumer attribution", () => {
    // Guard against the helper above matching a file that has no API usage.
    expect(sourceByUsage.every(({ endpoint }) => endpoint !== undefined)).toBe(true);
  });
});

describe("API_CONTRACT.md documents what the registry and the UI contain", () => {
  const doc = readFileSync(join(ROOT, "API_CONTRACT.md"), "utf8");
  const headings = [...doc.matchAll(/^### 2\.\d+ `([^`]+)`$/gm)].map((match) => match[1]);

  it("has one §2 heading per endpoint, with the documented methods", () => {
    expect(headings).toHaveLength(endpoints.length);
    for (const endpoint of endpoints) {
      const heading = headings.find((candidate) => candidate.endsWith(` ${endpoint.path}`));
      expect(heading, `API_CONTRACT.md has no §2 entry for ${endpoint.path}`).toBeDefined();
      for (const method of endpoint.methods) {
        expect(heading, `${endpoint.path} §2 heading omits ${method}`).toContain(method);
      }
    }
  });

  it.each(endpoints.map((endpoint) => [endpoint.path, endpoint] as const))(
    "%s lists all eleven attributes",
    (_path, endpoint) => {
      const headingIndex = doc.indexOf(`\`${endpoint.methods.join(", ")} ${endpoint.path}\``);
      // Multi-method endpoints are documented as "GET, POST <path>".
      const sectionStart =
        headingIndex === -1
          ? doc.search(new RegExp(`^### 2\\.\\d+ \`[^\`]*${endpoint.path}\``, "m"))
          : headingIndex;
      expect(sectionStart, `no section for ${endpoint.path}`).toBeGreaterThan(-1);
      const nextSection = doc.indexOf("\n### ", sectionStart + 1);
      const section = doc.slice(sectionStart, nextSection === -1 ? undefined : nextSection);
      for (const label of [
        "URL",
        "Method",
        "Authentication",
        "Permissions",
        "Request headers",
        "Request body",
        "Query parameters",
        "Response schema",
        "Success status",
        "Error status",
        "Database effects",
      ]) {
        expect(section, `${endpoint.path} section omits "${label}"`).toContain(`**${label}**`);
      }
    },
  );

  it.each(endpoints.map((endpoint) => [endpoint.path, endpoint] as const))(
    "%s documents exactly the declared success and error statuses",
    (_path, endpoint) => {
      const pattern = new RegExp(
        `^### 2\\.\\d+ \`[^\`]*${endpoint.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\`$`,
        "m",
      );
      const match = pattern.exec(doc);
      expect(match, `no §2 heading for ${endpoint.path}`).not.toBeNull();
      const start = match!.index;
      const next = doc.indexOf("\n### ", start + 1);
      const section = doc.slice(start, next === -1 ? undefined : next);

      const codes = (label: string): number[] => {
        const row = section.split("\n").find((line) => line.includes(`**${label}**`));
        expect(row, `${endpoint.path} has no "${label}" row`).toBeDefined();
        return [...row!.matchAll(/\b([1-5]\d{2})\b/g)].map((code) => Number(code[1]));
      };

      const documented = new Set([...codes("Success status"), ...codes("Error status")]);
      const declared = new Set([...endpoint.successStatuses, ...endpoint.errorStatuses]);
      expect([...documented].sort()).toEqual([...declared].sort());
    },
  );

  it("lists every UI file that calls an API route", () => {
    const uiCallSites = new Set(uiUsages.map((usage) => usage.file));
    for (const file of uiCallSites) {
      expect(doc, `API_CONTRACT.md §3 omits ${file}`).toContain(file);
    }
  });

  it("lists every smoke script that calls an API route", () => {
    const scriptCallSites = new Set(scriptUsages.map((usage) => usage.file));
    for (const file of scriptCallSites) {
      expect(doc, `API_CONTRACT.md §3 omits ${file}`).toContain(file);
    }
  });
});
