import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const repository = 'ustc21xyx/tokyo-phone-open';
const ownerId = 98208832;
const agreement = readFileSync(new URL('../CLA.md', import.meta.url), 'utf8');
export const statement = agreement.match(/^我已阅读并同意 Tokyo Phone Open CLA v1\.0，.+。$/mu)?.[0];
if (!statement) throw new Error('无法读取 CLA v1.0 确认文字');

export function checkConsent(pr, commits, comments) {
  const contributors = new Map();
  const concerns = new Set();
  function include(user, source) {
    if (!user?.id || user.type !== 'User') {
      concerns.add(`${source} 的作者未关联个人账号，需人工核实`);
    } else if (user.id !== ownerId) {
      contributors.set(user.id, user.login);
    }
  }

  include(pr.user, 'PR');
  if (!commits.length || commits.length !== pr.commits || pr.commits > 250 ||
      new Set(commits.map(c => c.sha)).size !== pr.commits || !commits.some(c => c.sha === pr.head.sha)) {
    concerns.add('未取得完整提交列表，需人工核实');
  }
  for (const item of commits) {
    include(item.author, item.sha);
    if (/^\s*co-authored-by\s*:/im.test(item.commit.message)) {
      concerns.add(`${item.sha} 包含共同署名，需逐人核实`);
    }
  }

  const confirmations = new Map();
  for (const comment of comments) {
    if (comment.user?.type !== 'User' || !comment.user.id ||
        comment.body?.trim() !== statement || !comment.created_at ||
        comment.created_at !== comment.updated_at) continue;
    confirmations.set(comment.user.id, {
      login: comment.user.login, id: comment.user.id, url: comment.html_url, at: comment.created_at,
    });
  }
  for (const [id, login] of contributors) {
    if (!confirmations.has(id)) concerns.add(`@${login} 缺少本人确认`);
  }
  return {
    pr: pr.html_url, head: pr.head.sha, statement,
    contributors: Array.from(contributors, ([id, login]) => ({ id, login })),
    confirmations: [...confirmations.values()], review: [...concerns],
  };
}

function readApi(path) {
  const data = execFileSync('gh', ['api', '--hostname', 'github.com', `repos/${repository}/${path}`],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  return JSON.parse(data);
}

function pages(path, api) {
  const items = [];
  for (let page = 1; ; page++) {
    const batch = api(`${path}?per_page=100&page=${page}`);
    items.push(...batch);
    if (batch.length < 100) return items;
  }
}

export function inspect(number, api = readApi) {
  if (!/^[1-9]\d*$/.test(number ?? '')) throw new Error('请运行 node .github/check-cla.mjs <PR 编号>');
  const path = `pulls/${number}`;
  const pr = api(path);
  const base = pr.base.sha;
  const remote = api(`contents/CLA.md?ref=${base}`);
  if (Buffer.from(remote.content, 'base64').toString('utf8') !== agreement) {
    throw new Error('本地 CLA 与 PR 目标分支不一致，请核对协议版本');
  }
  const result = checkConsent(pr, pages(`${path}/commits`, api), pages(`issues/${number}/comments`, api));
  const current = api(path);
  if (current.head.sha !== pr.head.sha || current.base.sha !== base) {
    throw new Error('检查期间 PR 或目标分支有更新，请重试');
  }
  return {
    ...result, agreement: `https://github.com/${repository}/blob/${base}/CLA.md`,
    checkedAt: new Date().toISOString(),
  };
}

if (process.argv[1] === import.meta.filename) {
  try {
    const report = inspect(process.argv[2]);
    console.log(JSON.stringify(report, null, 2));
    if (report.review.length) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
