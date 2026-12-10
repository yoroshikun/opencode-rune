// GitHub PR data helpers backed by the locally authenticated `gh` CLI and `git`.
// Pure CommonJS (Psychoscript) — no ESM, no external dependencies.

// Default branches that should never be treated as a feature PR branch.
const DEFAULT_BRANCHES = {
    main: true,
    master: true,
    dev: true,
    develop: true,
    trunk: true,
};

function normalizeRestPr(raw, owner, repo, currentUser) {
    const htmlUrl = raw.html_url || `https://github.com/${owner}/${repo}/pull/${raw.number}`;
    const parsed = parsePrUrl(htmlUrl) || {
        owner,
        repo,
        number: raw.number,
        key: `${owner.toLowerCase()}/${repo.toLowerCase()}#${raw.number}`,
    };
    const isMerged = Boolean(raw.merged_at || (raw.pull_request && raw.pull_request.merged_at));
    const state = isMerged ? "MERGED" : String(raw.state || "open").toUpperCase();
    const isDraft = Boolean(raw.draft);
    const author = (raw.user && raw.user.login) || "";
    const reqs = Array.isArray(raw.requested_reviewers)
        ? raw.requested_reviewers.map((r) => ({ login: (r && r.login) || "" })).filter((r) => r.login)
        : [];
    const me = currentUser ? currentUser.toLowerCase() : "";
    const isMine = Boolean(me && author.toLowerCase() === me);
    const reviewRequested = Boolean(me && reqs.some((r) => r.login.toLowerCase() === me));
    const pr = {
        key: parsed.key,
        owner: parsed.owner,
        repo: parsed.repo,
        number: parsed.number,
        title: raw.title || `PR #${parsed.number}`,
        state,
        isDraft,
        url: htmlUrl,
        headRefName: (raw.head && raw.head.ref) || "",
        baseRefName: (raw.base && raw.base.ref) || "",
        author,
        reviewDecision: "",
        reviewRequests: reqs,
        checks: { total: 0, passed: 0, failed: 0, pending: 0, items: [] },
        updatedAt: raw.updated_at || "",
        mergedAt: raw.merged_at || (raw.pull_request && raw.pull_request.merged_at) || "",
        closedAt: raw.closed_at || "",
        additions: raw.additions || 0,
        deletions: raw.deletions || 0,
        changedFiles: raw.changed_files || 0,
        isMine,
        reviewRequested,
    };
    pr.status = deriveStatus(pr, currentUser);
    return pr;
}

const PR_VIEW_FIELDS = [
    "number",
    "title",
    "body",
    "state",
    "isDraft",
    "url",
    "headRefName",
    "baseRefName",
    "author",
    "reviewDecision",
    "mergeable",
    "mergeStateStatus",
    "statusCheckRollup",
    "comments",
    "reviews",
    "latestReviews",
    "reviewRequests",
    "createdAt",
    "updatedAt",
    "additions",
    "deletions",
    "changedFiles",
].join(",");

/** Parse `https://github.com/<owner>/<repo>/pull/<number>` into `{ owner, repo, number, key }`. */
function parsePrUrl(url) {
    if (typeof url !== "string") return null;
    const m = url.match(/https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)/i);
    if (!m) return null;
    const owner = m[1];
    const repo = m[2];
    const number = Number(m[3]);
    if (!Number.isFinite(number) || number <= 0) return null;
    return {
        owner,
        repo,
        number,
        key: `${owner.toLowerCase()}/${repo.toLowerCase()}#${number}`,
    };
}

/** Parse a `key` like `owner/repo#123` into `{ owner, repo, number, key }`. */
function parsePrKey(key) {
    if (typeof key !== "string") return null;
    const m = key.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)$/);
    if (!m) return null;
    const number = Number(m[3]);
    if (!Number.isFinite(number) || number <= 0) return null;
    return {
        owner: m[1],
        repo: m[2],
        number,
        key: `${m[1].toLowerCase()}/${m[2].toLowerCase()}#${number}`,
    };
}

/** Parse a git remote URL (SSH or HTTPS) for github.com into `{ owner, repo }`. */
function parseGitHubRemote(remoteUrl) {
    if (typeof remoteUrl !== "string") return null;
    const trimmed = remoteUrl.trim();
    const ssh = trimmed.match(/^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/i);
    if (ssh) return { owner: ssh[1], repo: ssh[2] };
    const sshProto = trimmed.match(/^ssh:\/\/git@github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/i);
    if (sshProto) return { owner: sshProto[1], repo: sshProto[2] };
    const https = trimmed.match(/^https?:\/\/(?:[^@]+@)?(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i);
    if (https) return { owner: https[1], repo: https[2] };
    return null;
}

/** Summarize `statusCheckRollup` items into counts and normalized check entries with URLs. */
function summarizeChecks(rollup) {
    const raw = Array.isArray(rollup) ? rollup : [];
    const items = [];
    let passed = 0;
    let failed = 0;
    let pending = 0;

    for (const c of raw) {
        if (!c || typeof c !== "object") continue;
        const name = c.name || c.context || "Check";
        const url = c.detailsUrl || c.targetUrl || null;
        const workflow = c.workflowName || null;
        let state = "pending";

        if (c.__typename === "StatusContext" || c.state) {
            const st = String(c.state || "").toUpperCase();
            if (st === "SUCCESS") state = "pass";
            else if (st === "FAILURE" || st === "ERROR") state = "fail";
            else state = "pending";
        } else {
            const status = String(c.status || "").toUpperCase();
            const conclusion = String(c.conclusion || "").toUpperCase();
            if (status && status !== "COMPLETED") {
                state = "pending";
            } else if (conclusion === "SUCCESS" || conclusion === "SKIPPED" || conclusion === "NEUTRAL") {
                state = "pass";
            } else if (
                conclusion === "FAILURE" ||
                conclusion === "TIMED_OUT" ||
                conclusion === "CANCELLED" ||
                conclusion === "ACTION_REQUIRED" ||
                conclusion === "STARTUP_FAILURE" ||
                conclusion === "STALE"
            ) {
                state = "fail";
            } else {
                state = "pending";
            }
        }

        if (state === "pass") passed += 1;
        else if (state === "fail") failed += 1;
        else pending += 1;

        items.push({ name, state, url, workflow });
    }

    // Put failures first, then pending, then passed.
    const rank = { fail: 0, pending: 1, pass: 2 };
    items.sort((a, b) => rank[a.state] - rank[b.state]);

    return { total: items.length, passed, failed, pending, items };
}

/** Derive a rich status badge (label, icon, semantic color, bg) for a PR object. */
function deriveStatus(pr, currentUser) {
    const state = String(pr.state || "OPEN").toUpperCase();
    const checks = pr.checks || summarizeChecks(pr.statusCheckRollup);
    const review = String(pr.reviewDecision || "").toUpperCase();
    const mergeState = String(pr.mergeStateStatus || "").toUpperCase();
    const mergeable = String(pr.mergeable || "").toUpperCase();

    if (state === "MERGED") {
        return { kind: "merged", label: "Merged", icon: "pr-merged", color: "avatar-purple", bg: "surface-2" };
    }
    if (state === "CLOSED") {
        return { kind: "closed", label: "Closed", icon: "pr-closed", color: "status-danger", bg: "status-danger-bg" };
    }
    if (pr.isDraft) {
        return { kind: "draft", label: "Draft", icon: "pr-draft", color: "icon-weak", bg: "surface-2" };
    }
    if (review === "CHANGES_REQUESTED") {
        return { kind: "needs_action", label: "Needs Action", icon: "pr-open", color: "status-danger", bg: "status-danger-bg" };
    }
    if (mergeState === "DIRTY" || mergeable === "CONFLICTING") {
        return { kind: "needs_action", label: "Conflicts", icon: "pr-open", color: "status-danger", bg: "status-danger-bg" };
    }
    // Only show red "Checks Failed" when a required check fails (or required info is unavailable).
    const reqFailed = typeof checks.requiredFailed === "number" ? checks.requiredFailed : checks.failed;
    if (reqFailed > 0) {
        return { kind: "checks_failed", label: "Checks Failed", icon: "pr-open", color: "status-danger", bg: "status-danger-bg" };
    }

    // "Ready to Merge": GitHub reports mergeable_state === clean/has_hooks (all required
    // approvals + required checks + branch rules satisfied) and no unignored checks are failing/ongoing.
    const isClean = mergeState === "CLEAN" || mergeState === "HAS_HOOKS";
    if (isClean && checks.pending === 0) {
        return { kind: "ready", label: "Ready to Merge", icon: "pr-open", color: "status-success", bg: "status-success-bg" };
    }

    // "Approved": all required code owners / minimum approvals are satisfied AND PR is not blocked from merging.
    const isBlocked = mergeState === "BLOCKED";
    const approvedAndUnblocked =
        !isBlocked &&
        (review === "APPROVED" || (isClean && checks.pending > 0));
    if (approvedAndUnblocked) {
        return { kind: "approved", label: "Approved", icon: "pr-open", color: "status-success", bg: "status-success-bg" };
    }

    const reqs = Array.isArray(pr.reviewRequests) ? pr.reviewRequests : [];
    const requestedMe =
        currentUser &&
        reqs.some((r) => r && typeof r.login === "string" && r.login.toLowerCase() === currentUser.toLowerCase());
    if (requestedMe) {
        return { kind: "needs_review", label: "Needs Your Review", icon: "pr-open", color: "status-warning", bg: "status-warning-bg" };
    }
    if (review === "REVIEW_REQUIRED" || isBlocked || reqs.length > 0) {
        return { kind: "needs_review", label: "Needs Review", icon: "pr-open", color: "status-warning", bg: "status-warning-bg" };
    }
    return { kind: "open", label: "Open", icon: "pr-open", color: "status-success", bg: "status-success-bg" };
}

function normalizePrSummary(raw, owner, repo, currentUser) {
    const parsed = parsePrUrl(raw.url) || { owner, repo, number: raw.number, key: `${owner.toLowerCase()}/${repo.toLowerCase()}#${raw.number}` };
    const checks = summarizeChecks(raw.statusCheckRollup);
    const author = (raw.author && raw.author.login) || "";
    const reqs = Array.isArray(raw.reviewRequests) ? raw.reviewRequests : [];
    const me = currentUser ? currentUser.toLowerCase() : "";
    const isMine = Boolean(me && author.toLowerCase() === me);
    const reviewRequested = Boolean(me && reqs.some((r) => r && typeof r.login === "string" && r.login.toLowerCase() === me));
    const pr = {
        key: parsed.key,
        owner: parsed.owner,
        repo: parsed.repo,
        number: parsed.number,
        title: raw.title || `PR #${parsed.number}`,
        state: raw.state || "OPEN",
        isDraft: Boolean(raw.isDraft),
        url: raw.url || `https://github.com/${parsed.owner}/${parsed.repo}/pull/${parsed.number}`,
        headRefName: raw.headRefName || "",
        baseRefName: raw.baseRefName || "",
        author,
        reviewDecision: raw.reviewDecision || "",
        reviewRequests: reqs,
        checks,
        updatedAt: raw.updatedAt || "",
        additions: raw.additions || 0,
        deletions: raw.deletions || 0,
        changedFiles: raw.changedFiles || 0,
        isMine,
        reviewRequested,
    };
    pr.status = deriveStatus(pr, currentUser);
    return pr;
}

/** Group GitHub REST `/pulls/{n}/comments` into threaded conversations. */
function groupReviewComments(rawComments) {
    const list = Array.isArray(rawComments) ? rawComments : [];
    const byId = {};
    const roots = [];

    for (const c of list) {
        if (!c || typeof c !== "object") continue;
        const item = {
            id: c.id,
            inReplyToId: c.in_reply_to_id || null,
            path: c.path || "",
            line: c.line || c.original_line || null,
            diffHunk: c.diff_hunk || "",
            author: (c.user && c.user.login) || "unknown",
            body: c.body || "",
            createdAt: c.created_at || "",
            url: c.html_url || "",
            replies: [],
        };
        byId[item.id] = item;
    }

    for (const id of Object.keys(byId)) {
        const item = byId[id];
        if (item.inReplyToId && byId[item.inReplyToId]) {
            byId[item.inReplyToId].replies.push(item);
        } else {
            roots.push(item);
        }
    }

    for (const root of roots) {
        root.replies.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    }
    roots.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    return roots;
}

/** Extract unique GitHub PR URLs from arbitrary text. */
function extractPrUrls(text) {
    if (typeof text !== "string" || !text.includes("github.com/")) return [];
    const matches = text.match(/https?:\/\/(?:www\.)?github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+/gi);
    if (!matches) return [];
    const seen = {};
    const out = [];
    for (const url of matches) {
        const parsed = parsePrUrl(url);
        if (parsed && !seen[parsed.key]) {
            seen[parsed.key] = true;
            out.push(parsed);
        }
    }
    return out;
}

let resolvedGh = null;
let resolvingGh = null;

async function resolveGh(Process) {
    if (resolvedGh) return resolvedGh;
    if (resolvingGh) return resolvingGh;
    resolvingGh = (async () => {
        // GUI-launched macOS .app bundles inherit a minimal PATH (/usr/bin:/bin:/usr/sbin:/sbin),
        // so probe `gh` on PATH first, then standard install locations, then the user's login shell.
        const candidates = ["gh", "/opt/homebrew/bin/gh", "/usr/local/bin/gh"];
        for (const bin of candidates) {
            const probe = await Process.RunAsync({ program: bin, args: ["--version"], timeout: 5 });
            if (probe && probe.ok) {
                resolvedGh = bin;
                return bin;
            }
        }
        const shellProbe = await Process.RunAsync({
            program: "/bin/zsh",
            args: ["-lc", "command -v gh"],
            timeout: 5,
        });
        const found = shellProbe && shellProbe.ok ? String(shellProbe.stdout || "").trim().split("\n").pop() : "";
        if (found) {
            resolvedGh = found;
            return found;
        }
        return "gh";
    })();
    try {
        return await resolvingGh;
    } finally {
        resolvingGh = null;
    }
}

async function runCmd(Process, program, args, cwd, timeout) {
    const bin = program === "gh" ? await resolveGh(Process) : program;
    const spec = { program: bin, args, timeout: timeout || 20 };
    if (cwd) spec.cwd = cwd;
    let res = await Process.RunAsync(spec);
    // Retry once on transient GitHub 502/503/504 gateway errors.
    if (!res.ok && /50[234]|bad gateway|gateway time-?out/i.test(res.stderr || res.error || "")) {
        res = await Process.RunAsync(spec);
    }
    return res;
}

async function fetchCurrentUser(Process) {
    const res = await runCmd(Process, "gh", ["api", "user", "--jq", ".login"], null, 15);
    if (!res.ok) return null;
    const login = String(res.stdout || "").trim();
    return login || null;
}

async function resolveRepoAndBranch(Process, directory) {
    if (!directory) return null;
    const [branchRes, remoteRes] = await Promise.all([
        runCmd(Process, "git", ["branch", "--show-current"], directory, 10),
        runCmd(Process, "git", ["remote", "get-url", "origin"], directory, 10),
    ]);
    if (!remoteRes.ok) return null;
    const repoInfo = parseGitHubRemote(remoteRes.stdout);
    if (!repoInfo) return null;
    const branch = branchRes.ok ? String(branchRes.stdout || "").trim() : "";
    return {
        owner: repoInfo.owner,
        repo: repoInfo.repo,
        repoKey: `${repoInfo.owner.toLowerCase()}/${repoInfo.repo.toLowerCase()}`,
        branch,
    };
}

async function fetchBranchPrs(Process, repoCtx, currentUser) {
    if (!repoCtx || !repoCtx.branch) return [];
    // Never look up "on this branch" PRs for default branches like main/master/dev.
    if (DEFAULT_BRANCHES[repoCtx.branch.toLowerCase()]) return [];

    const slug = `${repoCtx.owner}/${repoCtx.repo}`;
    const head = encodeURIComponent(`${repoCtx.owner}:${repoCtx.branch}`);
    const res = await runCmd(
        Process,
        "gh",
        ["api", `repos/${slug}/pulls?head=${head}&state=all&per_page=5`],
        null,
        20
    );
    if (!res.ok) {
        throw new Error((res.stderr || res.error || "Failed to fetch branch PRs").trim());
    }
    const parsed = JSON.parse(res.stdout || "[]");
    return (Array.isArray(parsed) ? parsed : []).map((raw) =>
        normalizeRestPr(raw, repoCtx.owner, repoCtx.repo, currentUser)
    );
}

async function fetchRepoPrs(Process, repoCtx, currentUser) {
    if (!repoCtx) return [];
    const slug = `${repoCtx.owner}/${repoCtx.repo}`;
    // Use GitHub REST API instead of GraphQL `gh pr list` to avoid 504 timeouts on large repos.
    const res = await runCmd(
        Process,
        "gh",
        ["api", `repos/${slug}/pulls?state=open&sort=updated&direction=desc&per_page=30`],
        null,
        20
    );
    if (!res.ok) {
        throw new Error((res.stderr || res.error || "Failed to fetch repo PRs").trim());
    }
    const parsed = JSON.parse(res.stdout || "[]");
    const prs = (Array.isArray(parsed) ? parsed : []).map((raw) =>
        normalizeRestPr(raw, repoCtx.owner, repoCtx.repo, currentUser)
    );
    // Prioritize: review requested from me -> authored by me -> most recently updated
    prs.sort((a, b) => {
        const score = (p) => (p.reviewRequested ? 2 : p.isMine ? 1 : 0);
        const diff = score(b) - score(a);
        if (diff !== 0) return diff;
        return String(b.updatedAt).localeCompare(String(a.updatedAt));
    });
    return prs;
}

async function searchRepoPrs(Process, repoCtx, query, currentUser) {
    if (!repoCtx || !query) return [];
    const q = String(query).trim();
    if (!q) return [];
    const slug = `${repoCtx.owner}/${repoCtx.repo}`;

    // Direct PR number lookup (#123 or 123) via REST finds open, closed, or merged PRs immediately.
    const numMatch = q.match(/^#?(\d+)$/);
    if (numMatch) {
        const res = await runCmd(
            Process,
            "gh",
            ["api", `repos/${slug}/pulls/${numMatch[1]}`],
            null,
            15
        );
        if (res.ok && res.stdout) {
            const raw = JSON.parse(res.stdout);
            if (raw && raw.number) {
                return [normalizeRestPr(raw, repoCtx.owner, repoCtx.repo, currentUser)];
            }
        }
    }

    const searchQ = encodeURIComponent(`repo:${slug} is:pr ${q}`);
    const res = await runCmd(
        Process,
        "gh",
        ["api", `search/issues?q=${searchQ}&sort=updated&order=desc&per_page=20`],
        null,
        20
    );
    if (!res.ok) {
        throw new Error((res.stderr || res.error || "PR search failed").trim());
    }
    const parsed = JSON.parse(res.stdout || "{}");
    const items = Array.isArray(parsed.items) ? parsed.items : [];
    return items.map((raw) => normalizeRestPr(raw, repoCtx.owner, repoCtx.repo, currentUser));
}

function deriveReviewDecision(reviews) {
    // Compute effective review decision from each reviewer's latest decisive review.
    const latestByUser = {};
    for (const r of reviews) {
        if (!r || !r.author) continue;
        const st = String(r.state || "").toUpperCase();
        if (st === "APPROVED" || st === "CHANGES_REQUESTED" || st === "DISMISSED") {
            latestByUser[r.author.toLowerCase()] = st;
        }
    }
    const states = Object.values(latestByUser);
    if (states.includes("CHANGES_REQUESTED")) return "CHANGES_REQUESTED";
    if (states.includes("APPROVED")) return "APPROVED";
    return "";
}

function summarizeRestChecks(checkRunsPayload, statusPayload) {
    const items = [];
    let passed = 0;
    let failed = 0;
    let pending = 0;

    const runs = checkRunsPayload && Array.isArray(checkRunsPayload.check_runs) ? checkRunsPayload.check_runs : [];
    for (const r of runs) {
        if (!r || typeof r !== "object") continue;
        const status = String(r.status || "").toUpperCase();
        const conclusion = String(r.conclusion || "").toUpperCase();
        let state = "pending";
        if (status !== "COMPLETED") {
            state = "pending";
        } else if (conclusion === "SUCCESS" || conclusion === "SKIPPED" || conclusion === "NEUTRAL") {
            state = "pass";
        } else if (
            conclusion === "FAILURE" ||
            conclusion === "TIMED_OUT" ||
            conclusion === "CANCELLED" ||
            conclusion === "ACTION_REQUIRED" ||
            conclusion === "STARTUP_FAILURE" ||
            conclusion === "STALE"
        ) {
            state = "fail";
        }
        if (state === "pass") passed += 1;
        else if (state === "fail") failed += 1;
        else pending += 1;
        items.push({
            name: r.name || "Check",
            state,
            url: r.html_url || r.details_url || null,
            workflow: (r.app && r.app.name) || null,
        });
    }

    const statuses = statusPayload && Array.isArray(statusPayload.statuses) ? statusPayload.statuses : [];
    for (const s of statuses) {
        if (!s || typeof s !== "object") continue;
        const st = String(s.state || "").toUpperCase();
        let state = "pending";
        if (st === "SUCCESS") state = "pass";
        else if (st === "FAILURE" || st === "ERROR") state = "fail";
        if (state === "pass") passed += 1;
        else if (state === "fail") failed += 1;
        else pending += 1;
        items.push({
            name: s.context || "Status",
            state,
            url: s.target_url || null,
            workflow: null,
        });
    }

    const rank = { fail: 0, pending: 1, pass: 2 };
    items.sort((a, b) => rank[a.state] - rank[b.state]);
    return { total: items.length, passed, failed, pending, items };
}

function summarizeGhChecks(list) {
    const raw = Array.isArray(list) ? list : [];
    const items = [];
    let passed = 0;
    let failed = 0;
    let pending = 0;
    for (const c of raw) {
        if (!c || typeof c !== "object") continue;
        const bucket = String(c.bucket || "").toLowerCase();
        let state = "pending";
        if (bucket === "pass" || bucket === "skipping") state = "pass";
        else if (bucket === "fail" || bucket === "cancel") state = "fail";
        else state = "pending";
        if (state === "pass") passed += 1;
        else if (state === "fail") failed += 1;
        else pending += 1;
        items.push({
            name: c.name || "Check",
            state,
            url: c.link || null,
            workflow: c.workflow || null,
        });
    }
    const rank = { fail: 0, pending: 1, pass: 2 };
    items.sort((a, b) => rank[a.state] - rank[b.state]);
    return { total: items.length, passed, failed, pending, items };
}

async function fetchPrDetails(Process, prKey, currentUser) {
    const ref = parsePrKey(prKey);
    if (!ref) throw new Error(`Invalid PR key: ${prKey}`);
    const slug = `${ref.owner}/${ref.repo}`;

    // REST API for heavy data + tiny 1-field `reviewDecision` lookup for authoritative CODEOWNERS / approval status.
    const [prRes, issueCommentsRes, reviewCommentsRes, reviewsRes, decisionRes] = await Promise.all([
        runCmd(Process, "gh", ["api", `repos/${slug}/pulls/${ref.number}`], null, 20),
        runCmd(Process, "gh", ["api", `repos/${slug}/issues/${ref.number}/comments?per_page=100`], null, 20),
        runCmd(Process, "gh", ["api", `repos/${slug}/pulls/${ref.number}/comments?per_page=100`], null, 20),
        runCmd(Process, "gh", ["api", `repos/${slug}/pulls/${ref.number}/reviews?per_page=100`], null, 20),
        runCmd(Process, "gh", ["pr", "view", String(ref.number), "--repo", slug, "--json", "reviewDecision"], null, 15),
    ]);

    if (!prRes.ok) {
        throw new Error((prRes.stderr || prRes.error || "Failed to load PR details").trim());
    }
    const raw = JSON.parse(prRes.stdout || "{}");
    const summary = normalizeRestPr(raw, ref.owner, ref.repo, currentUser);

    // Fetch CI checks for head commit SHA via REST + required check names in parallel
    const headSha = raw.head && raw.head.sha;
    let checks = { total: 0, passed: 0, failed: 0, requiredFailed: 0, optionalFailed: 0, pending: 0, items: [] };
    let checksError = null;
    let requiredNames = null; // Set-like map { [name]: true } when required check info is known

    const reqChecksPromise = runCmd(
        Process,
        "gh",
        ["pr", "checks", String(ref.number), "--repo", slug, "--required", "--json", "name"],
        null,
        15
    );

    if (headSha) {
        const [runsRes, statusRes, reqRes] = await Promise.all([
            runCmd(Process, "gh", ["api", `repos/${slug}/commits/${headSha}/check-runs?per_page=100`], null, 20),
            runCmd(Process, "gh", ["api", `repos/${slug}/commits/${headSha}/status`], null, 20),
            reqChecksPromise,
        ]);
        let runsJson = null;
        let statusJson = null;
        try { if (runsRes.ok && runsRes.stdout) runsJson = JSON.parse(runsRes.stdout); } catch (_) {}
        try { if (statusRes.ok && statusRes.stdout) statusJson = JSON.parse(statusRes.stdout); } catch (_) {}
        checks = summarizeRestChecks(runsJson, statusJson);
        if (!runsRes.ok && !statusRes.ok) {
            checksError = (runsRes.stderr || statusRes.stderr || runsRes.error || "Failed to fetch checks").trim();
        }
        const reqOut = String(reqRes.stdout || "").trim();
        const reqErr = String(reqRes.stderr || "").trim();
        if (reqOut.startsWith("[")) {
            try {
                const parsed = JSON.parse(reqOut);
                requiredNames = {};
                for (const item of parsed) {
                    if (item && item.name) requiredNames[item.name] = true;
                }
            } catch (_) {}
        } else if (/no required checks/i.test(reqErr)) {
            requiredNames = {};
        }
    } else {
        await reqChecksPromise;
    }

    if (checks.total === 0) {
        // Fallback: `gh pr checks` handles pagination and both CheckRuns & StatusContexts.
        // Note: `gh pr checks` exits non-zero (1 or 8) when checks fail or are pending, even with valid JSON stdout.
        const ghChkRes = await runCmd(
            Process,
            "gh",
            ["pr", "checks", String(ref.number), "--repo", slug, "--json", "name,state,bucket,link,workflow"],
            null,
            20
        );
        const out = String(ghChkRes.stdout || "").trim();
        if (out.startsWith("[")) {
            try {
                checks = summarizeGhChecks(JSON.parse(out));
                checksError = null;
            } catch (_) {}
        } else if (!ghChkRes.ok && !checksError && (ghChkRes.stderr || ghChkRes.error)) {
            const msg = String(ghChkRes.stderr || ghChkRes.error).trim();
            if (!/no checks reported/i.test(msg)) {
                checksError = msg;
            }
        }
    }

    // Annotate each check as required vs optional and compute requiredFailed / optionalFailed
    let requiredFailed = 0;
    let optionalFailed = 0;
    checks.items = (checks.items || []).map((c) => {
        const required = requiredNames !== null ? Boolean(requiredNames[c.name]) : true;
        if (c.state === "fail") {
            if (required) requiredFailed += 1;
            else optionalFailed += 1;
        }
        return { ...c, required };
    });
    // Sort: required failures first, then optional failures, then pending, then passed
    const checkRank = (c) => {
        if (c.state === "fail") return c.required ? 0 : 1;
        if (c.state === "pending") return c.required ? 2 : 3;
        return 4;
    };
    checks.items.sort((a, b) => checkRank(a) - checkRank(b));
    checks.requiredFailed = requiredFailed;
    checks.optionalFailed = optionalFailed;

    let comments = [];
    if (issueCommentsRes.ok && issueCommentsRes.stdout) {
        try {
            const parsed = JSON.parse(issueCommentsRes.stdout);
            comments = (Array.isArray(parsed) ? parsed : []).map((c) => ({
                id: c.id || "",
                author: (c.user && c.user.login) || "unknown",
                body: c.body || "",
                createdAt: c.created_at || "",
                url: c.html_url || "",
            }));
        } catch (_) {}
    }

    let reviews = [];
    if (reviewsRes.ok && reviewsRes.stdout) {
        try {
            const parsed = JSON.parse(reviewsRes.stdout);
            reviews = (Array.isArray(parsed) ? parsed : [])
                .filter((r) => r && (r.body || r.state))
                .map((r) => ({
                    id: r.id || "",
                    author: (r.user && r.user.login) || "unknown",
                    state: r.state || "",
                    body: r.body || "",
                    createdAt: r.submitted_at || "",
                }));
        } catch (_) {}
    }

    let reviewThreads = [];
    if (reviewCommentsRes.ok && reviewCommentsRes.stdout) {
        try {
            const parsed = JSON.parse(reviewCommentsRes.stdout);
            reviewThreads = groupReviewComments(parsed);
        } catch (_) {}
    }

    let ghDecision = "";
    if (decisionRes.ok && decisionRes.stdout) {
        try {
            const d = JSON.parse(decisionRes.stdout);
            if (d && typeof d.reviewDecision === "string") ghDecision = d.reviewDecision;
        } catch (_) {}
    }

    summary.checks = checks;
    summary.reviewDecision = ghDecision || deriveReviewDecision(reviews);
    summary.mergeable = raw.mergeable === true ? "MERGEABLE" : raw.mergeable === false ? "CONFLICTING" : "";
    summary.mergeStateStatus = raw.mergeable_state || "";
    summary.status = deriveStatus(summary, currentUser);

    return {
        ...summary,
        checksError,
        autoMergeEnabled: Boolean(raw.auto_merge),
        body: raw.body || "",
        createdAt: raw.created_at || "",
        comments,
        reviews,
        reviewThreads,
    };
}

async function postPrComment(Process, prKey, body) {
    const ref = parsePrKey(prKey);
    if (!ref) throw new Error(`Invalid PR key: ${prKey}`);
    const res = await runCmd(
        Process,
        "gh",
        ["api", `repos/${ref.owner}/${ref.repo}/issues/${ref.number}/comments`, "-f", `body=${body}`],
        null,
        20
    );
    if (!res.ok) {
        throw new Error((res.stderr || res.error || "Failed to post comment").trim());
    }
    return true;
}

async function replyToReviewComment(Process, prKey, commentId, body) {
    const ref = parsePrKey(prKey);
    if (!ref) throw new Error(`Invalid PR key: ${prKey}`);
    const res = await runCmd(
        Process,
        "gh",
        ["api", `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/comments/${commentId}/replies`, "-f", `body=${body}`],
        null,
        20
    );
    if (!res.ok) {
        throw new Error((res.stderr || res.error || "Failed to post reply").trim());
    }
    return true;
}

async function mergePr(Process, prKey, method, opts) {
    const ref = parsePrKey(prKey);
    if (!ref) throw new Error(`Invalid PR key: ${prKey}`);
    const flag = method === "merge" ? "--merge" : method === "rebase" ? "--rebase" : "--squash";
    const args = ["pr", "merge", String(ref.number), "--repo", `${ref.owner}/${ref.repo}`, flag];
    if (opts && opts.auto) args.push("--auto");
    if (opts && opts.deleteBranch) args.push("--delete-branch");
    const res = await runCmd(Process, "gh", args, null, 30);
    if (!res.ok) {
        throw new Error((res.stderr || res.error || "Failed to merge PR").trim());
    }
    return true;
}

async function submitReview(Process, prKey, event, body) {
    const ref = parsePrKey(prKey);
    if (!ref) throw new Error(`Invalid PR key: ${prKey}`);
    const args = ["api", `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/reviews`, "-f", `event=${event}`];
    if (body && body.trim()) {
        args.push("-f", `body=${body}`);
    }
    const res = await runCmd(Process, "gh", args, null, 20);
    if (!res.ok) {
        throw new Error((res.stderr || res.error || "Failed to submit review").trim());
    }
    return true;
}

function relativeTime(iso) {
    if (!iso) return "";
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return "";
    const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (sec < 60) return "just now";
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    const days = Math.floor(hr / 24);
    if (days < 30) return `${days}d ago`;
    return `${Math.floor(days / 30)}mo ago`;
}

module.exports = {
    parsePrUrl,
    parsePrKey,
    parseGitHubRemote,
    summarizeChecks,
    deriveStatus,
    extractPrUrls,
    fetchCurrentUser,
    resolveRepoAndBranch,
    fetchBranchPrs,
    fetchRepoPrs,
    searchRepoPrs,
    fetchPrDetails,
    postPrComment,
    replyToReviewComment,
    mergePr,
    submitReview,
    relativeTime,
};