import { BadGatewayException, Injectable, Logger, BadRequestException } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { allGitHubBranches, isProviderRateLimit } from './provider-lists';
import { coded } from '../../common/errors/coded';

export interface GitHubRepo {
  id: number;
  full_name: string;
  name: string;
  owner: string;
  private: boolean;
  html_url: string;
  default_branch: string;
  description: string | null;
  updated_at: string;
}

export interface GitHubCommit {
  sha: string;
  message: string;
  author: string;
  authorAvatar: string | null;
  date: string;
  url: string;
}

export interface GitHubBranch {
  name: string;
  protected: boolean;
}

export interface GitHubDirEntry {
  name: string;
  path: string;
  /** Git blob sha: changes whenever the file's content changes. */
  sha: string;
  size: number;
  type: 'file' | 'dir' | 'other';
}

const NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;

/** Owner and repository name as GitHub allows them; `.` and `..` would name another address on the API host. */
export function isRepoName(owner: unknown, repo: unknown): boolean {
  return [owner, repo].every((n) => typeof n === 'string' && NAME_RE.test(n) && n !== '.' && n !== '..');
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

@Injectable()
export class GitHubService {
  private readonly logger = new Logger(GitHubService.name);
  private readonly baseUrl = 'https://api.github.com';

  constructor(private readonly http: HttpService) {}

  private headers(token: string) {
    return {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
  }

  async validateToken(token: string): Promise<{ login: string; avatarUrl: string }> {
    try {
      const { data } = await firstValueFrom(
        this.http.get(`${this.baseUrl}/user`, {
          headers: this.headers(token),
          timeout: 10000,
        }),
      );
      return { login: data.login, avatarUrl: data.avatar_url };
    } catch (err: any) {
      throw new BadRequestException(coded('GITHUB_TOKEN_INVALID', 'Invalid GitHub token'));
    }
  }

  async listRepos(token: string): Promise<GitHubRepo[]> {
    const repos: GitHubRepo[] = [];
    let page = 1;

    while (page <= 5) {
      let data: any;
      try {
        ({ data } = await firstValueFrom(
          this.http.get(`${this.baseUrl}/user/repos`, {
            headers: this.headers(token),
            params: { per_page: 100, page, sort: 'updated', direction: 'desc' },
            timeout: 15000,
          }),
        ));
      } catch (err: any) {
        // A later page that cannot be read: the repositories read so far are better than none.
        if (page > 1) break;
        this.logger.warn(`GitHub repository list failed: ${err?.message}`);
        throw new BadGatewayException(
          isProviderRateLimit(err)
            ? coded('GITHUB_RATE_LIMITED', 'GitHub is limiting requests for this connection. Try again in a few minutes.')
            : coded('GITHUB_REPOSITORIES_READ_FAILED', 'Could not read the repositories from GitHub. Try again in a moment.'),
        );
      }

      if (!Array.isArray(data) || data.length === 0) break;

      for (const r of data) {
        repos.push({
          id: r.id,
          full_name: r.full_name,
          name: r.name,
          owner: r.owner?.login || '',
          private: r.private,
          html_url: r.html_url,
          default_branch: r.default_branch,
          description: r.description,
          updated_at: r.updated_at,
        });
      }

      if (data.length < 100) break;
      page++;
    }

    return repos;
  }

  async getCommits(
    token: string,
    owner: string,
    repo: string,
    branch = 'main',
    count = 20,
  ): Promise<GitHubCommit[]> {
    if (!isRepoName(owner, repo)) return [];
    try {
      const { data } = await firstValueFrom(
        this.http.get(`${this.baseUrl}/repos/${owner}/${repo}/commits`, {
          headers: this.headers(token),
          params: { sha: branch, per_page: count },
          timeout: 10000,
        }),
      );

      return (data || []).map((c: any) => ({
        sha: c.sha,
        message: c.commit?.message?.split('\n')[0] || '',
        author: c.commit?.author?.name || c.author?.login || 'unknown',
        authorAvatar: c.author?.avatar_url || null,
        date: c.commit?.author?.date || '',
        url: c.html_url,
      }));
    } catch (err: any) {
      this.logger.warn(`Failed to fetch commits: ${err.message}`);
      return [];
    }
  }

  /**
   * Files directly inside one folder of a repository (#330), through the contents API on
   * api.github.com only. `owner`, `repo` and `path` must already be validated by the caller
   * (repoPathSegments); each path segment is URL-encoded here. A missing folder is null.
   */
  async listDirectory(
    token: string,
    owner: string,
    repo: string,
    path: string,
    ref: string,
  ): Promise<GitHubDirEntry[] | null> {
    try {
      const { data } = await firstValueFrom(
        this.http.get(`${this.baseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePath(path)}`, {
          headers: this.headers(token),
          params: { ref },
          timeout: 15000,
          maxRedirects: 0,
        }),
      );
      if (!Array.isArray(data)) return null;
      return data.map((e: any) => ({
        name: String(e.name),
        path: String(e.path),
        sha: String(e.sha),
        size: Number(e.size) || 0,
        type: e.type === 'dir' ? 'dir' : e.type === 'file' ? 'file' : 'other',
      }));
    } catch (err: any) {
      const status = err?.response?.status;
      if (status === 404) return null;
      if (isProviderRateLimit(err)) {
        throw new BadRequestException(coded('GITHUB_RATE_LIMITED', 'GitHub is limiting requests for this connection. Try again in a few minutes.'));
      }
      if (status === 401 || status === 403) {
        throw new BadRequestException(
          coded('GITHUB_REPOSITORY_REFUSED', 'GitHub refused to read this repository with the connected token. Reconnect GitHub with access to it.'),
        );
      }
      this.logger.warn(`GitHub contents listing failed: ${err?.message}`);
      throw new BadRequestException(coded('GITHUB_FOLDER_READ_FAILED', 'Could not read the folder from GitHub; try again.'));
    }
  }

  /** The raw text of one file (#330), at most `maxBytes`; same host and validation rules as listDirectory. */
  async getFileText(
    token: string,
    owner: string,
    repo: string,
    path: string,
    ref: string,
    maxBytes: number,
  ): Promise<string> {
    try {
      const { data } = await firstValueFrom(
        this.http.get(`${this.baseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePath(path)}`, {
          headers: { ...this.headers(token), Accept: 'application/vnd.github.raw+json' },
          params: { ref },
          timeout: 30000,
          maxRedirects: 0,
          responseType: 'text',
          transformResponse: (x: unknown) => x,
          maxContentLength: maxBytes,
        }),
      );
      return typeof data === 'string' ? data : String(data ?? '');
    } catch (err: any) {
      if (/maxContentLength/i.test(String(err?.message))) {
        throw new BadRequestException(coded('GITHUB_FILE_TOO_LARGE', `${path} is larger than ${Math.round(maxBytes / 1024)} KB`, { file: path, max: Math.round(maxBytes / 1024) }));
      }
      this.logger.warn(`GitHub file read failed: ${err?.message}`);
      throw new BadRequestException(coded('GITHUB_FILE_READ_FAILED', `Could not read ${path} from GitHub; try again.`, { file: path }));
    }
  }

  async getBranches(token: string, owner: string, repo: string): Promise<GitHubBranch[]> {
    if (!isRepoName(owner, repo)) return [];
    try {
      return await allGitHubBranches(async (page) => {
        const { data } = await firstValueFrom(
          this.http.get(`${this.baseUrl}/repos/${owner}/${repo}/branches`, {
            headers: this.headers(token),
            params: { per_page: 100, page },
            timeout: 10000,
          }),
        );
        return data;
      });
    } catch (err: any) {
      this.logger.warn(`Failed to fetch branches: ${err.message}`);
      return [];
    }
  }
}
