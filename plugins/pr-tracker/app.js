// App-half coordinator for PR Tracker: shared GitHub CLI cache, deduplicated refreshes,
// and persistent 1-to-1 PR <-> AI session linking across all windows.

const plugin = require("@opencode/plugin");
const github = require("./github");

const CACHE_TTL_MS = 60 * 1000;
const DETAIL_TTL_MS = 30 * 1000;

module.exports = plugin.defineApp((ctx) => {
    const Process = ctx.GetService("Process");
    const Store = ctx.GetService("Store");
    const Contracts = ctx.GetService("Contracts");
    const Toast = ctx.GetService("Toast");
    const System = ctx.GetService("System");
    const Server = ctx.GetService("Server");

    const linksStore = Store.Value("links", {
        bySession: {},
        byPr: {},
        prCache: {},
        ignoredChecks: {},
        archivedPrs: {},
    });
    const badgesStore = Store.Value("badges", {});

    function readLinks() {
        const raw = linksStore.Get();
        const obj = raw && typeof raw === "object" ? raw : {};
        const rawBySession = obj.bySession && typeof obj.bySession === "object" ? obj.bySession : {};
        const bySession = {};
        for (const sid of Object.keys(rawBySession)) {
            const val = rawBySession[sid];
            if (Array.isArray(val)) {
                const uniq = [];
                for (const k of val) {
                    if (typeof k === "string" && k && !uniq.includes(k)) uniq.push(k);
                }
                if (uniq.length > 0) bySession[sid] = uniq;
            } else if (typeof val === "string" && val) {
                bySession[sid] = [val];
            }
        }
        return {
            bySession,
            byPr: obj.byPr && typeof obj.byPr === "object" ? { ...obj.byPr } : {},
            prCache: obj.prCache && typeof obj.prCache === "object" ? { ...obj.prCache } : {},
            ignoredChecks: obj.ignoredChecks && typeof obj.ignoredChecks === "object" ? { ...obj.ignoredChecks } : {},
            archivedPrs: obj.archivedPrs && typeof obj.archivedPrs === "object" ? { ...obj.archivedPrs } : {},
        };
    }

    let links = readLinks();
    let currentUser = null;
    let userPromise = null;
    let revision = 0;
    let provided = null;

    // Runtime caches (ephemeral per app run)
    const repoByDir = {};        // dir -> { owner, repo, repoKey, branch, updatedAt }
    const branchPrsByDir = {};   // dir -> { prs, loading, error, updatedAt }
    const repoPrsByKey = {};     // repoKey -> { prs, loading, error, updatedAt }
    const searchByKey = {};      // `${repoKey}::${query}` -> { prs, loading, error, updatedAt }
    const detailsByKey = {};     // prKey -> { detail, loading, error, updatedAt }
    const mergingByKey = {};     // prKey -> true while merge is in flight
    const inFlight = {};         // key -> true

    function saveLinks() {
        linksStore.Set(links);
    }

    function cachePrSummary(pr) {
        if (!pr || !pr.key) return;
        const prev = links.prCache[pr.key];
        const hasChecks = pr.checks && pr.checks.total > 0;
        const checks = hasChecks ? pr.checks : (prev && prev.checks && prev.checks.total > 0 ? prev.checks : pr.checks);
        const reviewDecision = pr.reviewDecision || (prev && prev.reviewDecision) || "";
        const mergeable = pr.mergeable || (prev && prev.mergeable) || "";
        const mergeStateStatus = pr.mergeStateStatus || (prev && prev.mergeStateStatus) || "";
        const merged = {
            key: pr.key,
            owner: pr.owner,
            repo: pr.repo,
            number: pr.number,
            title: pr.title,
            state: pr.state,
            isDraft: pr.isDraft,
            url: pr.url,
            headRefName: pr.headRefName || (prev && prev.headRefName) || "",
            baseRefName: pr.baseRefName || (prev && prev.baseRefName) || "",
            author: pr.author || (prev && prev.author) || "",
            reviewDecision,
            mergeable,
            mergeStateStatus,
            reviewRequests: pr.reviewRequests || (prev && prev.reviewRequests) || [],
            checks,
            status: pr.status,
            updatedAt: pr.updatedAt,
            mergedAt: pr.mergedAt || (prev && prev.mergedAt) || "",
            closedAt: pr.closedAt || (prev && prev.closedAt) || "",
            additions: pr.additions || (prev && prev.additions) || 0,
            deletions: pr.deletions || (prev && prev.deletions) || 0,
            changedFiles: pr.changedFiles || (prev && prev.changedFiles) || 0,
            isMine: pr.isMine,
            reviewRequested: pr.reviewRequested,
        };
        merged.status = github.deriveStatus(merged, currentUser || "");
        links.prCache[pr.key] = merged;
    }

    /** Manually link a PR to a session (multiple PRs can be linked to one session). */
    function linkSessionPr(sessionId, prKey) {
        if (!sessionId || !prKey) return;
        // If this PR was linked to another session, remove it from that session's list
        const prevSession = links.byPr[prKey];
        if (prevSession && prevSession !== sessionId && Array.isArray(links.bySession[prevSession])) {
            const remaining = links.bySession[prevSession].filter((k) => k !== prKey);
            if (remaining.length > 0) links.bySession[prevSession] = remaining;
            else delete links.bySession[prevSession];
        }
        const list = Array.isArray(links.bySession[sessionId]) ? [...links.bySession[sessionId]] : [];
        if (!list.includes(prKey)) {
            list.push(prKey);
        }
        links.bySession[sessionId] = list;
        links.byPr[prKey] = sessionId;
        saveLinks();
        publish();
    }

    function unlinkSessionPr(sessionId, prKey) {
        if (!sessionId) return;
        const list = Array.isArray(links.bySession[sessionId]) ? links.bySession[sessionId] : [];
        if (prKey) {
            const remaining = list.filter((k) => k !== prKey);
            if (remaining.length > 0) links.bySession[sessionId] = remaining;
            else delete links.bySession[sessionId];
            if (links.byPr[prKey] === sessionId) {
                delete links.byPr[prKey];
            }
        } else {
            for (const k of list) {
                if (links.byPr[k] === sessionId) delete links.byPr[k];
            }
            delete links.bySession[sessionId];
        }
        saveLinks();
        publish();
    }

    async function ensureUser() {
        if (currentUser !== null) return currentUser;
        if (!userPromise) {
            userPromise = github.fetchCurrentUser(Process).then((u) => {
                currentUser = u || "";
                return currentUser;
            }).catch(() => {
                currentUser = "";
                return "";
            });
        }
        return await userPromise;
    }

    async function refreshSession(payload) {
        const sessionId = payload && payload.sessionId;
        const directory = payload && payload.directory;
        const force = Boolean(payload && payload.force);

        // Keep active linked PRs' full details fresh; skip completed (MERGED/CLOSED) unless forced.
        if (sessionId && Array.isArray(links.bySession[sessionId])) {
            for (const prKey of links.bySession[sessionId]) {
                const cached = links.prCache[prKey];
                const completed = cached && (cached.state === "MERGED" || cached.state === "CLOSED");
                if (completed && !force) continue;
                task.spawn(() => refreshDetails({ prKey, force }));
            }
        }

        if (!directory) return;

        const now = System.Now();
        const existing = branchPrsByDir[directory];
        if (!force && existing && !existing.loading && now - existing.updatedAt < CACHE_TTL_MS) {
            return;
        }

        const flightKey = `dir:${directory}`;
        if (inFlight[flightKey]) return;
        inFlight[flightKey] = true;
        branchPrsByDir[directory] = {
            prs: (existing && existing.prs) || [],
            loading: true,
            error: null,
            updatedAt: (existing && existing.updatedAt) || 0,
        };
        publish();

        try {
            const [user, repoCtx] = await Promise.all([
                ensureUser(),
                github.resolveRepoAndBranch(Process, directory),
            ]);
            if (repoCtx) {
                repoByDir[directory] = { ...repoCtx, updatedAt: System.Now() };
                const prs = await github.fetchBranchPrs(Process, repoCtx, user);
                for (const p of prs) cachePrSummary(p);
                saveLinks();
                branchPrsByDir[directory] = {
                    prs,
                    loading: false,
                    error: null,
                    updatedAt: System.Now(),
                };
                // Also kick off repo PRs in background if stale
                task.spawn(() => refreshRepo({ directory, force }));
            } else {
                repoByDir[directory] = { owner: "", repo: "", repoKey: "", branch: "", updatedAt: System.Now() };
                branchPrsByDir[directory] = {
                    prs: [],
                    loading: false,
                    error: null,
                    updatedAt: System.Now(),
                };
            }
        } catch (err) {
            branchPrsByDir[directory] = {
                prs: (existing && existing.prs) || [],
                loading: false,
                error: String(err && err.message ? err.message : err),
                updatedAt: System.Now(),
            };
        } finally {
            delete inFlight[flightKey];
            publish();
        }
    }

    async function refreshAllLinked(opts) {
        const force = Boolean(opts && opts.force);
        const includeCompleted = Boolean(opts && opts.includeCompleted);
        const onlyCompleted = Boolean(opts && opts.onlyCompleted);
        const keys = Object.keys(links.byPr);
        for (const prKey of keys) {
            const cached = links.prCache[prKey];
            const isArchived = links.archivedPrs[prKey] === true;
            const completed = Boolean(cached && (cached.state === "MERGED" || cached.state === "CLOSED"));
            if (isArchived && !includeCompleted) continue;
            if (onlyCompleted && !completed) continue;
            if (!includeCompleted && !onlyCompleted && completed) continue;
            await refreshDetails({ prKey, force });
        }
    }

    async function refreshRepo(payload) {
        const directory = payload && payload.directory;
        const force = Boolean(payload && payload.force);
        if (!directory) return;

        let repoCtx = repoByDir[directory];
        if (!repoCtx || !repoCtx.repoKey) {
            repoCtx = await github.resolveRepoAndBranch(Process, directory);
            if (!repoCtx) return;
            repoByDir[directory] = { ...repoCtx, updatedAt: System.Now() };
        }

        const repoKey = repoCtx.repoKey;
        const now = System.Now();
        const existing = repoPrsByKey[repoKey];
        if (!force && existing && !existing.loading && now - existing.updatedAt < CACHE_TTL_MS) {
            return;
        }

        const flightKey = `repo:${repoKey}`;
        if (inFlight[flightKey]) return;
        inFlight[flightKey] = true;
        repoPrsByKey[repoKey] = {
            prs: (existing && existing.prs) || [],
            loading: true,
            error: null,
            updatedAt: (existing && existing.updatedAt) || 0,
        };
        publish();

        try {
            const user = await ensureUser();
            const prs = await github.fetchRepoPrs(Process, repoCtx, user);
            for (const p of prs) cachePrSummary(p);
            saveLinks();
            repoPrsByKey[repoKey] = {
                prs,
                loading: false,
                error: null,
                updatedAt: System.Now(),
            };
        } catch (err) {
            repoPrsByKey[repoKey] = {
                prs: (existing && existing.prs) || [],
                loading: false,
                error: String(err && err.message ? err.message : err),
                updatedAt: System.Now(),
            };
        } finally {
            delete inFlight[flightKey];
            publish();
        }
    }

    async function searchPrs(payload) {
        const directory = payload && payload.directory;
        const query = String((payload && payload.query) || "").trim();
        if (!directory || !query) return;

        let repoCtx = repoByDir[directory];
        if (!repoCtx || !repoCtx.repoKey) {
            repoCtx = await github.resolveRepoAndBranch(Process, directory);
            if (!repoCtx) return;
            repoByDir[directory] = { ...repoCtx, updatedAt: System.Now() };
        }

        const cacheKey = `${repoCtx.repoKey}::${query.toLowerCase()}`;
        const now = System.Now();
        const existing = searchByKey[cacheKey];
        if (existing && !existing.loading && now - existing.updatedAt < CACHE_TTL_MS) {
            return;
        }

        const flightKey = `search:${cacheKey}`;
        if (inFlight[flightKey]) return;
        inFlight[flightKey] = true;
        searchByKey[cacheKey] = {
            prs: (existing && existing.prs) || [],
            loading: true,
            error: null,
            updatedAt: (existing && existing.updatedAt) || 0,
        };
        publish();

        try {
            const user = await ensureUser();
            const prs = await github.searchRepoPrs(Process, repoCtx, query, user);
            for (const p of prs) cachePrSummary(p);
            saveLinks();
            searchByKey[cacheKey] = {
                prs,
                loading: false,
                error: null,
                updatedAt: System.Now(),
            };
        } catch (err) {
            searchByKey[cacheKey] = {
                prs: (existing && existing.prs) || [],
                loading: false,
                error: String(err && err.message ? err.message : err),
                updatedAt: System.Now(),
            };
        } finally {
            delete inFlight[flightKey];
            publish();
        }
    }

    async function refreshDetails(payload) {
        const prKey = payload && payload.prKey;
        const force = Boolean(payload && payload.force);
        if (!prKey) return;

        const now = System.Now();
        const existing = detailsByKey[prKey];
        if (!force && existing && !existing.loading && now - existing.updatedAt < DETAIL_TTL_MS) {
            return;
        }

        const flightKey = `detail:${prKey}`;
        if (inFlight[flightKey]) return;
        inFlight[flightKey] = true;
        detailsByKey[prKey] = {
            detail: (existing && existing.detail) || null,
            loading: true,
            error: null,
            updatedAt: (existing && existing.updatedAt) || 0,
        };
        publish();

        try {
            const user = await ensureUser();
            const detail = await github.fetchPrDetails(Process, prKey, user);
            cachePrSummary(detail);
            saveLinks();
            detailsByKey[prKey] = {
                detail,
                loading: false,
                error: null,
                updatedAt: System.Now(),
            };
        } catch (err) {
            detailsByKey[prKey] = {
                detail: (existing && existing.detail) || null,
                loading: false,
                error: String(err && err.message ? err.message : err),
                updatedAt: System.Now(),
            };
        } finally {
            delete inFlight[flightKey];
            publish();
        }
    }

    async function handleMergeAction(payload) {
        const prKey = payload && payload.prKey;
        const method = (payload && payload.method) || "squash";
        const auto = Boolean(payload && payload.auto);
        const deleteBranch = Boolean(payload && payload.deleteBranch);
        if (!prKey || mergingByKey[prKey]) return;
        mergingByKey[prKey] = true;
        publish();
        try {
            await github.mergePr(Process, prKey, method, { auto, deleteBranch });
            Toast.Show({
                title: auto ? "Auto-merge enabled" : "Pull request merged",
                description: prKey,
            });
            await refreshDetails({ prKey, force: true });
        } catch (err) {
            Toast.Show({
                title: "Merge failed",
                description: String(err && err.message ? err.message : err),
            });
        } finally {
            delete mergingByKey[prKey];
            publish();
        }
    }

    async function handleCommentAction(kind, payload) {
        const prKey = payload && payload.prKey;
        const body = payload && payload.body;
        try {
            if (kind === "post-comment") {
                await github.postPrComment(Process, prKey, body);
                Toast.Show({ title: "Comment posted", description: prKey });
            } else if (kind === "reply-review") {
                await github.replyToReviewComment(Process, prKey, payload.commentId, body);
                Toast.Show({ title: "Reply posted", description: prKey });
            } else if (kind === "submit-review") {
                await github.submitReview(Process, prKey, payload.event, body || "");
                Toast.Show({ title: `Review submitted (${payload.event})`, description: prKey });
            }
            await refreshDetails({ prKey, force: true });
        } catch (err) {
            Toast.Show({
                title: "GitHub action failed",
                description: String(err && err.message ? err.message : err),
            });
        }
    }

    function request(kind, payload) {
        if (kind === "refresh-session") {
            task.spawn(() => refreshSession(payload));
        } else if (kind === "refresh-repo") {
            task.spawn(() => refreshRepo(payload));
        } else if (kind === "search-prs") {
            task.spawn(() => searchPrs(payload));
        } else if (kind === "refresh-details") {
            task.spawn(() => refreshDetails(payload));
        } else if (kind === "refresh-linked") {
            task.spawn(() => refreshAllLinked(payload || {}));
        } else if (kind === "link") {
            linkSessionPr(payload.sessionId, payload.prKey);
            task.spawn(() => refreshDetails({ prKey: payload.prKey, force: true }));
        } else if (kind === "unlink") {
            unlinkSessionPr(payload.sessionId, payload.prKey);
        } else if (kind === "ignore-check") {
            const repoKey = String((payload && payload.repoKey) || "").toLowerCase();
            const checkName = String((payload && payload.checkName) || "");
            const mode = payload && payload.mode; // "ongoing" | "failed" | "both"
            if (repoKey && checkName) {
                const repoMap = links.ignoredChecks[repoKey] && typeof links.ignoredChecks[repoKey] === "object"
                    ? { ...links.ignoredChecks[repoKey] }
                    : {};
                const cur = repoMap[checkName] && typeof repoMap[checkName] === "object"
                    ? { ...repoMap[checkName] }
                    : {};
                if (mode === "ongoing" || mode === "both") cur.ongoing = true;
                if (mode === "failed" || mode === "both") cur.failed = true;
                repoMap[checkName] = cur;
                links.ignoredChecks = { ...links.ignoredChecks, [repoKey]: repoMap };
                saveLinks();
                publish();
            }
        } else if (kind === "set-archived") {
            const prKey = payload && payload.prKey;
            const archived = Boolean(payload && payload.archived);
            if (prKey) {
                links.archivedPrs = { ...links.archivedPrs, [prKey]: archived };
                saveLinks();
                publish();
            }
        } else if (kind === "unignore-check") {
            const repoKey = String((payload && payload.repoKey) || "").toLowerCase();
            const checkName = String((payload && payload.checkName) || "");
            if (repoKey && checkName && links.ignoredChecks[repoKey]) {
                const repoMap = { ...links.ignoredChecks[repoKey] };
                delete repoMap[checkName];
                const next = { ...links.ignoredChecks };
                if (Object.keys(repoMap).length > 0) next[repoKey] = repoMap;
                else delete next[repoKey];
                links.ignoredChecks = next;
                saveLinks();
                publish();
            }
        } else if (kind === "merge-pr") {
            task.spawn(() => handleMergeAction(payload));
        } else if (kind === "post-comment" || kind === "reply-review" || kind === "submit-review") {
            task.spawn(() => handleCommentAction(kind, payload));
        }
    }

    function syncSidebarBadges() {
        const urgency = (k) => {
            if (k === "needs_action" || k === "checks_failed") return 5;
            if (k === "needs_review") return 4;
            if (k === "ready") return 3;
            if (k === "approved" || k === "open") return 2;
            if (k === "draft") return 1;
            return 0;
        };
        const out = {};
        for (const sid of Object.keys(links.bySession)) {
            const keys = Array.isArray(links.bySession[sid]) ? links.bySession[sid] : [];
            if (keys.length === 0) continue;
            let best = null;
            for (const prKey of keys) {
                const det = detailsByKey[prKey] && detailsByKey[prKey].detail;
                const rawPr = det || links.prCache[prKey];
                if (!rawPr) continue;
                // Apply repo-level ignored check rules so sidebar badge reflects effective status
                const repoKey = `${String(rawPr.owner || "").toLowerCase()}/${String(rawPr.repo || "").toLowerCase()}`;
                const rules = links.ignoredChecks[repoKey];
                let pr = rawPr;
                if (rules && rawPr.checks && Array.isArray(rawPr.checks.items)) {
                    let passed = 0;
                    let failed = 0;
                    let requiredFailed = 0;
                    let optionalFailed = 0;
                    let pending = 0;
                    for (const c of rawPr.checks.items) {
                        const rule = rules[c.name];
                        const ign = Boolean(rule && ((c.state === "pending" && rule.ongoing) || (c.state === "fail" && rule.failed)));
                        if (ign) continue;
                        if (c.state === "pass") passed += 1;
                        else if (c.state === "fail") {
                            failed += 1;
                            if (c.required === false) optionalFailed += 1;
                            else requiredFailed += 1;
                        } else pending += 1;
                    }
                    pr = { ...rawPr, checks: { ...rawPr.checks, passed, failed, requiredFailed, optionalFailed, pending } };
                    pr.status = github.deriveStatus(pr, currentUser || "");
                }
                const st = pr.status || { kind: "open", icon: "pr-open" };
                if (!best || urgency(st.kind) > urgency(best.kind)) {
                    best = { kind: st.kind, icon: st.icon || "pr-open" };
                }
            }
            if (best) {
                out[sid] = { count: keys.length, kind: best.kind, icon: best.icon };
            }
        }
        badgesStore.Set(out);
    }

    function publish() {
        syncSidebarBadges();
        revision += 1;
        provided = Contracts.Provide("pr-tracker", {
            revision,
            currentUser: currentUser || "",
            links: {
                bySession: { ...links.bySession },
                byPr: { ...links.byPr },
                prCache: { ...links.prCache },
                ignoredChecks: { ...links.ignoredChecks },
                archivedPrs: { ...links.archivedPrs },
            },
            repoByDir: { ...repoByDir },
            branchPrsByDir: { ...branchPrsByDir },
            repoPrsByKey: { ...repoPrsByKey },
            searchByKey: { ...searchByKey },
            detailsByKey: { ...detailsByKey },
            mergingByKey: { ...mergingByKey },
            request,
        });
    }

    function eventSessionId(ev) {
        const d = ev && ev.data;
        if (!d || typeof d !== "object") return null;
        return d.sessionID || d.sessionId || d.id || (d.info && d.info.id) || null;
    }

    // When a session is archived, automatically archive all PRs linked to it.
    Server.OnEvent("session.archived", { server: "*" }).Connect((ev) => {
        const sid = eventSessionId(ev);
        if (!sid) return;
        const prs = Array.isArray(links.bySession[sid]) ? links.bySession[sid] : [];
        if (prs.length === 0) return;
        const next = { ...links.archivedPrs };
        let changed = false;
        for (const prKey of prs) {
            if (next[prKey] !== true) {
                next[prKey] = true;
                changed = true;
            }
        }
        if (changed) {
            links.archivedPrs = next;
            saveLinks();
            publish();
        }
    });

    // When a session is unarchived, unarchive its linked PRs too.
    Server.OnEvent("session.unarchived", { server: "*" }).Connect((ev) => {
        const sid = eventSessionId(ev);
        if (!sid) return;
        const prs = Array.isArray(links.bySession[sid]) ? links.bySession[sid] : [];
        if (prs.length === 0) return;
        const next = { ...links.archivedPrs };
        let changed = false;
        for (const prKey of prs) {
            if (next[prKey] === true) {
                delete next[prKey];
                changed = true;
            }
        }
        if (changed) {
            links.archivedPrs = next;
            saveLinks();
            publish();
        }
    });

    publish();
});