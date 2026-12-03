import { createSign } from "node:crypto";

export interface CheckRunPayload {
  name: string;
  headSha: string;
  status: "queued" | "in_progress" | "completed";
  conclusion?: "success" | "failure" | "neutral" | "cancelled" | "action_required" | undefined;
  title: string;
  summary: string;
  detailsUrl?: string | undefined;
}

export interface CreateIssuePayload {
  title: string;
  body: string;
  labels?: string[] | undefined;
}

export interface CreateDraftPrPayload {
  title: string;
  head: string;
  base: string;
  body: string;
}

export interface GitHubApiClient {
  hasWritePermission(repo: string, username: string): Promise<boolean>;
  postComment(repo: string, issueNumber: number, body: string): Promise<{ id: number }>;
  createIssue(repo: string, payload: CreateIssuePayload): Promise<{ number: number; url: string }>;
  createDraftPullRequest(
    repo: string,
    payload: CreateDraftPrPayload
  ): Promise<{ number: number; url: string }>;
  upsertCheckRun(repo: string, payload: CheckRunPayload): Promise<{ id: number }>;
  getFileContent(
    repo: string,
    filePath: string,
    ref: string
  ): Promise<{ content: string; sha: string } | null>;
  commitFileUpdate(
    repo: string,
    input: {
      branch: string;
      filePath: string;
      content: string;
      message: string;
      previousSha?: string | undefined;
    }
  ): Promise<{ commitSha: string }>;
}

export interface GitHubAppAuthConfig {
  appId: string;
  privateKeyPem: string;
  installationId: string;
  apiBaseUrl?: string | undefined;
}

export interface GitHubPatAuthConfig {
  token: string;
  apiBaseUrl?: string | undefined;
}

function base64UrlEncode(buf: Buffer | string): string {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function signGitHubAppJwt(appId: string, privateKeyPem: string, nowSec = Math.floor(Date.now() / 1000)): string {
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iat: nowSec - 60,
      exp: nowSec + 540,
      iss: appId
    })
  );
  const signingInput = `${header}.${payload}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  const signature = base64UrlEncode(signer.sign(privateKeyPem));
  return `${signingInput}.${signature}`;
}

/**
 * 生产 GitHub REST 客户端：原生支持 GitHub App 1 小时安装令牌自动刷新与 PAT 过渡模式。
 */
export class GitHubRestClient implements GitHubApiClient {
  private readonly apiBase: string;
  private cachedToken?: { value: string; expiresAtMs: number } | undefined;

  constructor(private readonly auth: GitHubAppAuthConfig | GitHubPatAuthConfig) {
    this.apiBase = (auth.apiBaseUrl ?? "https://api.github.com").replace(/\/$/, "");
  }

  private async getToken(): Promise<string> {
    if ("token" in this.auth) {
      return this.auth.token;
    }
    if (this.cachedToken && Date.now() < this.cachedToken.expiresAtMs - 60_000) {
      return this.cachedToken.value;
    }
    const jwt = signGitHubAppJwt(this.auth.appId, this.auth.privateKeyPem);
    const resp = await fetch(
      `${this.apiBase}/app/installations/${this.auth.installationId}/access_tokens`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${jwt}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28"
        }
      }
    );
    if (!resp.ok) {
      throw new Error(`Failed to mint GitHub App installation token: HTTP ${resp.status}`);
    }
    const data = (await resp.json()) as { token: string; expires_at: string };
    this.cachedToken = {
      value: data.token,
      expiresAtMs: Date.parse(data.expires_at) || Date.now() + 50 * 60_000
    };
    return data.token;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = await this.getToken();
    const resp = await fetch(`${this.apiBase}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...(init.headers ?? {})
      }
    });
    if (!resp.ok) {
      const txt = await resp.text().catch(() => "");
      throw new Error(`GitHub API ${init.method ?? "GET"} ${path} failed (${resp.status}): ${txt.slice(0, 200)}`);
    }
    return (await resp.json()) as T;
  }

  async hasWritePermission(repo: string, username: string): Promise<boolean> {
    try {
      const data = await this.request<{ permission: string }>(
        `/repos/${repo}/collaborators/${encodeURIComponent(username)}/permission`
      );
      return ["write", "maintain", "admin"].includes(data.permission);
    } catch {
      return false;
    }
  }

  async postComment(repo: string, issueNumber: number, body: string): Promise<{ id: number }> {
    return this.request<{ id: number }>(`/repos/${repo}/issues/${issueNumber}/comments`, {
      method: "POST",
      body: JSON.stringify({ body })
    });
  }

  async createIssue(
    repo: string,
    payload: CreateIssuePayload
  ): Promise<{ number: number; url: string }> {
    const data = await this.request<{ number: number; html_url: string }>(
      `/repos/${repo}/issues`,
      {
        method: "POST",
        body: JSON.stringify({
          title: payload.title,
          body: payload.body,
          labels: payload.labels ?? []
        })
      }
    );
    return { number: data.number, url: data.html_url };
  }

  async createDraftPullRequest(
    repo: string,
    payload: CreateDraftPrPayload
  ): Promise<{ number: number; url: string }> {
    const data = await this.request<{ number: number; html_url: string }>(
      `/repos/${repo}/pulls`,
      {
        method: "POST",
        body: JSON.stringify({
          title: payload.title,
          head: payload.head,
          base: payload.base,
          body: payload.body,
          draft: true
        })
      }
    );
    return { number: data.number, url: data.html_url };
  }

  async upsertCheckRun(repo: string, payload: CheckRunPayload): Promise<{ id: number }> {
    return this.request<{ id: number }>(`/repos/${repo}/check-runs`, {
      method: "POST",
      body: JSON.stringify({
        name: payload.name,
        head_sha: payload.headSha,
        status: payload.status,
        ...(payload.conclusion ? { conclusion: payload.conclusion } : {}),
        ...(payload.detailsUrl ? { details_url: payload.detailsUrl } : {}),
        output: {
          title: payload.title,
          summary: payload.summary
        }
      })
    });
  }

  async getFileContent(
    repo: string,
    filePath: string,
    ref: string
  ): Promise<{ content: string; sha: string } | null> {
    try {
      const data = await this.request<{ content: string; sha: string }>(
        `/repos/${repo}/contents/${filePath}?ref=${encodeURIComponent(ref)}`
      );
      return {
        content: Buffer.from(data.content, "base64").toString("utf8"),
        sha: data.sha
      };
    } catch {
      return null;
    }
  }

  async commitFileUpdate(
    repo: string,
    input: {
      branch: string;
      filePath: string;
      content: string;
      message: string;
      previousSha?: string | undefined;
    }
  ): Promise<{ commitSha: string }> {
    const data = await this.request<{ commit: { sha: string } }>(
      `/repos/${repo}/contents/${input.filePath}`,
      {
        method: "PUT",
        body: JSON.stringify({
          message: input.message,
          content: Buffer.from(input.content, "utf8").toString("base64"),
          branch: input.branch,
          ...(input.previousSha ? { sha: input.previousSha } : {})
        })
      }
    );
    return { commitSha: data.commit.sha };
  }
}

/**
 * 内存 GitHub 客户端：用于 M4 端到端闭环自动化测试，完整记录所有评论、Check、Issue、Draft PR 与文件提交。
 */
export class InMemoryGitHubClient implements GitHubApiClient {
  public readonly writersByRepo = new Map<string, Set<string>>();
  public readonly comments: Array<{ repo: string; issueNumber: number; body: string; id: number }> = [];
  public readonly issues: Array<{ repo: string; number: number; title: string; body: string; labels: string[] }> = [];
  public readonly draftPrs: Array<{ repo: string; number: number; title: string; head: string; base: string; body: string }> = [];
  public readonly checkRuns: Array<{ repo: string; id: number; payload: CheckRunPayload }> = [];
  public readonly files = new Map<string, { content: string; sha: string; history: string[] }>();

  private seq = 100;

  grantWritePermission(repo: string, username: string): void {
    let set = this.writersByRepo.get(repo);
    if (!set) {
      set = new Set();
      this.writersByRepo.set(repo, set);
    }
    set.add(username);
  }

  seedFile(repo: string, branch: string, filePath: string, content: string): void {
    this.files.set(`${repo}::${branch}::${filePath}`, {
      content,
      sha: `sha_init_${this.seq++}`,
      history: []
    });
  }

  async hasWritePermission(repo: string, username: string): Promise<boolean> {
    return this.writersByRepo.get(repo)?.has(username) ?? false;
  }

  async postComment(repo: string, issueNumber: number, body: string): Promise<{ id: number }> {
    const id = this.seq++;
    this.comments.push({ repo, issueNumber, body, id });
    return { id };
  }

  async createIssue(
    repo: string,
    payload: CreateIssuePayload
  ): Promise<{ number: number; url: string }> {
    const number = this.seq++;
    this.issues.push({
      repo,
      number,
      title: payload.title,
      body: payload.body,
      labels: payload.labels ?? []
    });
    return { number, url: `https://github.com/${repo}/issues/${number}` };
  }

  async createDraftPullRequest(
    repo: string,
    payload: CreateDraftPrPayload
  ): Promise<{ number: number; url: string }> {
    const number = this.seq++;
    this.draftPrs.push({ repo, number, ...payload });
    return { number, url: `https://github.com/${repo}/pull/${number}` };
  }

  async upsertCheckRun(repo: string, payload: CheckRunPayload): Promise<{ id: number }> {
    const id = this.seq++;
    this.checkRuns.push({ repo, id, payload });
    return { id };
  }

  async getFileContent(
    repo: string,
    filePath: string,
    ref: string
  ): Promise<{ content: string; sha: string } | null> {
    const rec = this.files.get(`${repo}::${ref}::${filePath}`);
    return rec ? { content: rec.content, sha: rec.sha } : null;
  }

  async commitFileUpdate(
    repo: string,
    input: {
      branch: string;
      filePath: string;
      content: string;
      message: string;
      previousSha?: string | undefined;
    }
  ): Promise<{ commitSha: string }> {
    const key = `${repo}::${input.branch}::${input.filePath}`;
    const existing = this.files.get(key);
    const commitSha = `sha_commit_${this.seq++}`;
    this.files.set(key, {
      content: input.content,
      sha: commitSha,
      history: [...(existing?.history ?? []), input.message]
    });
    return { commitSha };
  }
}
