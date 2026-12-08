// Window-half entrypoint for PR Tracker.
// Wires up the header button (`session.header`), quick popover (`pr-popover`),
// PR details side panel (`pr-details`), commands, and automatic thread-to-PR refresh.

const plugin = require("@opencode/plugin");
const github = require("./github");
const headerView = require("./header");
const popoverView = require("./popover");
const panelView = require("./panel");
const draftView = require("./draft");

module.exports = plugin.defineWindow((ctx) => {
    const App = ctx.GetService("App");
    const Sessions = ctx.GetService("Sessions");
    const Tabs = ctx.GetService("Tabs");
    const Layout = ctx.GetService("Layout");
    const Popover = ctx.GetService("Popover");
    const Menu = ctx.GetService("Menu");
    const System = ctx.GetService("System");
    const Store = ctx.GetService("Store");
    const Timeline = ctx.GetService("Timeline");
    const Toast = ctx.GetService("Toast");
    const Contracts = ctx.GetService("Contracts");

    const live = Contracts.Use("pr-tracker");
    const prefsStore = Store.Value("prefs", { repoExpanded: true, mergeMethod: "squash", deleteBranch: false });
    const changed = ctx.CreateSignal();

    const commentEditor = ctx.CreateEditor("");
    const replyEditor = ctx.CreateEditor("");
    const searchEditor = ctx.CreateEditor("");

    let selectedPrKey = null;
    let replyThreadId = null;
    let bodyExpanded = true;
    let repoFilter = "all"; // "all" | "mine" | "review"
    let panelCursor = -1; // Vim cursor index into panel's navigable items
    // Overrides for collapsible check groups: key -> boolean
    const checkGroupExpanded = {};
    let searchTimer = null;
    let localRev = 0;

    function bump() {
        localRev += 1;
        changed.Fire();
    }

    function snapshot() {
        if (live.State() !== "active") return null;
        return live.Get();
    }

    function request(kind, payload) {
        const snap = snapshot();
        if (snap && typeof snap.request === "function") {
            snap.request(kind, payload);
        }
    }

    function getPrefs() {
        const raw = prefsStore.Get();
        return raw && typeof raw === "object" ? raw : { repoExpanded: true };
    }

    function isRepoSectionExpanded() {
        const p = getPrefs();
        return p.repoExpanded !== false;
    }

    function toggleRepoSection() {
        const p = getPrefs();
        prefsStore.Set({ ...p, repoExpanded: !isRepoSectionExpanded() });
        bump();
    }

    function mergeMethod() {
        const m = getPrefs().mergeMethod;
        return m === "merge" || m === "rebase" ? m : "squash";
    }

    function deleteBranchOnMerge() {
        return Boolean(getPrefs().deleteBranch);
    }

    async function openMergeOptionsMenu(anchorKey) {
        const cur = mergeMethod();
        const del = deleteBranchOnMerge();
        const picked = await Menu.OpenAsync({
            anchorKey,
            minWidth: 220,
            items: [
                { id: "squash", title: "Squash and merge", checked: cur === "squash" },
                { id: "merge", title: "Create a merge commit", checked: cur === "merge" },
                { id: "rebase", title: "Rebase and merge", checked: cur === "rebase" },
                { id: "toggle-delete", title: "Delete branch after merge", checked: del },
            ],
        });
        if (!picked) return;
        const p = getPrefs();
        if (picked === "toggle-delete") {
            prefsStore.Set({ ...p, deleteBranch: !del });
        } else {
            prefsStore.Set({ ...p, mergeMethod: picked });
        }
        bump();
    }

    function triggerMerge(prKey, auto) {
        request("merge-pr", {
            prKey,
            method: mergeMethod(),
            auto: Boolean(auto),
            deleteBranch: deleteBranchOnMerge(),
        });
    }

    /** Scan session title and timeline turns for GitHub PR URLs as secondary auto-link signal. */
    function scanMentionedPrKeys(session) {
        if (!session) return [];
        const keys = [];
        const seen = {};
        const addText = (text) => {
            for (const ref of github.extractPrUrls(text)) {
                if (!seen[ref.key]) {
                    seen[ref.key] = true;
                    keys.push(ref.key);
                }
            }
        };
        addText(session.title || "");
        try {
            const turns = Timeline.Turns(session.id) || [];
            for (const t of turns) {
                if (t && typeof t.preview === "string") addText(t.preview);
                if (t && typeof t.title === "string") addText(t.title);
            }
        } catch (_) {
            // Timeline may not be loaded yet for background sessions.
        }
        return keys;
    }

    function applyIgnoredChecks(snap, pr) {
        if (!pr || !pr.checks) return pr;
        const repoKey = `${String(pr.owner || "").toLowerCase()}/${String(pr.repo || "").toLowerCase()}`;
        const rules = snap && snap.links && snap.links.ignoredChecks ? snap.links.ignoredChecks[repoKey] : null;
        if (!rules || typeof rules !== "object") return pr;

        const items = Array.isArray(pr.checks.items) ? pr.checks.items : [];
        let passed = 0;
        let failed = 0;
        let requiredFailed = 0;
        let optionalFailed = 0;
        let pending = 0;
        let ignored = 0;
        const annotated = items.map((c) => {
            const rule = rules[c.name];
            const isIgnored = Boolean(
                rule &&
                    ((c.state === "pending" && rule.ongoing) ||
                        (c.state === "fail" && rule.failed))
            );
            if (isIgnored) {
                ignored += 1;
            } else if (c.state === "pass") {
                passed += 1;
            } else if (c.state === "fail") {
                failed += 1;
                if (c.required === false) optionalFailed += 1;
                else requiredFailed += 1;
            } else {
                pending += 1;
            }
            return isIgnored ? { ...c, ignored: true } : { ...c, ignored: false };
        });

        const checks = {
            total: items.length,
            activeTotal: passed + failed + pending,
            passed,
            failed,
            requiredFailed,
            optionalFailed,
            pending,
            ignored,
            items: annotated,
        };
        const updated = { ...pr, checks };
        updated.status = github.deriveStatus(updated, (snap && snap.currentUser) || "");
        return updated;
    }

    async function openCheckContextMenu(pr, check, anchorKey, ev) {
        if (!pr || !check) return;
        const repoKey = `${String(pr.owner || "").toLowerCase()}/${String(pr.repo || "").toLowerCase()}`;
        const items = [];
        if (check.ignored) {
            items.push({ id: "unignore", title: `Stop ignoring "${check.name}"` });
        } else {
            if (check.state === "pending") {
                items.push({ id: "ignore-ongoing", title: `Ignore "${check.name}" from Ongoing` });
            } else if (check.state === "fail") {
                items.push({ id: "ignore-failed", title: `Ignore "${check.name}" from Failed` });
            }
            items.push({ id: "ignore-both", title: `Always ignore "${check.name}"` });
        }
        if (check.url) {
            items.push({ id: "open-chrome", title: "Open check in Chrome ↗" });
        }
        const spec = { items, minWidth: 220 };
        if (ev && typeof ev.x === "number" && typeof ev.y === "number") {
            spec.x = ev.x;
            spec.y = ev.y;
        } else if (anchorKey) {
            spec.anchorKey = anchorKey;
        }
        const picked = await Menu.OpenAsync(spec);
        if (!picked) return;
        if (picked === "ignore-ongoing") {
            request("ignore-check", { repoKey, checkName: check.name, mode: "ongoing" });
        } else if (picked === "ignore-failed") {
            request("ignore-check", { repoKey, checkName: check.name, mode: "failed" });
        } else if (picked === "ignore-both") {
            request("ignore-check", { repoKey, checkName: check.name, mode: "both" });
        } else if (picked === "unignore") {
            request("unignore-check", { repoKey, checkName: check.name });
        } else if (picked === "open-chrome" && check.url) {
            openExternal(check.url);
        }
    }

    async function openPrRowContextMenu(pr, sessionId, isArchived, anchorKey, ev) {
        if (!pr) return;
        const items = [
            { id: "open-thread", title: "Jump to linked thread" },
            { id: "open-chrome", title: "Open in Chrome ↗" },
            { id: isArchived ? "unarchive" : "archive", title: isArchived ? "Unarchive" : "Archive" },
        ];
        if (sessionId) {
            items.push({ id: "unlink", title: "Unlink from thread" });
        }
        const spec = { items, minWidth: 190 };
        if (ev && typeof ev.x === "number" && typeof ev.y === "number") {
            spec.x = ev.x;
            spec.y = ev.y;
        } else if (anchorKey) {
            spec.anchorKey = anchorKey;
        }
        const picked = await Menu.OpenAsync(spec);
        if (!picked) return;
        if (picked === "open-thread" && sessionId) {
            jumpToSession(sessionId);
        } else if (picked === "open-chrome") {
            openExternal(pr.url);
        } else if (picked === "archive") {
            request("set-archived", { prKey: pr.key, archived: true });
        } else if (picked === "unarchive") {
            request("set-archived", { prKey: pr.key, archived: false });
        } else if (picked === "unlink" && sessionId) {
            request("unlink", { sessionId, prKey: pr.key });
        }
    }

    function lookupPr(snap, prKey, directory) {
        if (!snap || !prKey) return null;
        const det = snap.detailsByKey && snap.detailsByKey[prKey] && snap.detailsByKey[prKey].detail;
        if (det) return applyIgnoredChecks(snap, det);
        const cached = snap.links && snap.links.prCache ? snap.links.prCache[prKey] : null;
        if (cached && cached.checks && cached.checks.total > 0) return applyIgnoredChecks(snap, cached);
        const bPrs = directory && snap.branchPrsByDir[directory] ? snap.branchPrsByDir[directory].prs : [];
        const inBranch = bPrs.find((p) => p.key === prKey);
        if (inBranch) return applyIgnoredChecks(snap, inBranch);
        const repoCtx = directory ? snap.repoByDir[directory] : null;
        const rPrs = repoCtx && repoCtx.repoKey && snap.repoPrsByKey[repoCtx.repoKey] ? snap.repoPrsByKey[repoCtx.repoKey].prs : [];
        const inRepo = rPrs.find((p) => p.key === prKey);
        if (inRepo) return applyIgnoredChecks(snap, inRepo);
        if (cached) return applyIgnoredChecks(snap, cached);
        const ref = github.parsePrKey(prKey);
        if (!ref) return null;
        return {
            key: ref.key,
            owner: ref.owner,
            repo: ref.repo,
            number: ref.number,
            title: `PR #${ref.number}`,
            state: "OPEN",
            isDraft: false,
            url: `https://github.com/${ref.owner}/${ref.repo}/pull/${ref.number}`,
            headRefName: "",
            baseRefName: "",
            author: "",
            checks: { total: 0, passed: 0, failed: 0, pending: 0, items: [] },
            status: { kind: "open", label: "Open", icon: "pr-open", color: "status-success", bg: "status-success-bg" },
        };
    }

    /** Resolve ONLY PRs explicitly linked to a session (never auto-links branch PRs). */
    function resolveSessionPrs(snap, sid, directory) {
        if (!snap || !sid) return [];
        const linkedKeys = snap.links && snap.links.bySession && Array.isArray(snap.links.bySession[sid])
            ? snap.links.bySession[sid]
            : [];
        const out = [];
        for (const k of linkedKeys) {
            const pr = lookupPr(snap, k, directory);
            if (pr) out.push(pr);
        }
        return out;
    }

    /** Resolve all manually linked PRs across all sessions (for the New Thread screen). */
    function resolveAllLinkedPrs(snap) {
        if (!snap || !snap.links || !snap.links.byPr) return [];
        const urgency = (p) => {
            const k = p && p.status ? p.status.kind : "";
            if (k === "needs_action" || k === "checks_failed") return 3;
            if (k === "needs_review") return 2;
            if (k === "open" || k === "approved") return 1;
            return 0;
        };
        const out = [];
        for (const prKey of Object.keys(snap.links.byPr)) {
            const sessionId = snap.links.byPr[prKey];
            if (!sessionId) continue;
            const session = Sessions.Get(sessionId);
            const pr = lookupPr(snap, prKey, session && session.directory);
            if (pr) out.push({ pr, sessionId });
        }
        out.sort((a, b) => {
            const diff = urgency(b.pr) - urgency(a.pr);
            if (diff !== 0) return diff;
            return String(b.pr.updatedAt || "").localeCompare(String(a.pr.updatedAt || ""));
        });
        return out;
    }

    function resolveSessionPr(snap, sid, directory) {
        const list = resolveSessionPrs(snap, sid, directory);
        return list.length > 0 ? list[0] : null;
    }

    function openExternal(url) {
        if (typeof url === "string" && /^https?:\/\//i.test(url)) {
            System.OpenExternal(url);
        }
    }

    function openPanelForPr(prKey) {
        selectedPrKey = prKey;
        replyThreadId = null;
        panelCursor = -1;
        Popover.Close();
        request("refresh-details", { prKey });
        Layout.OpenPanel("pr-details");
        task.defer(() => Layout.Focus("pr-panel-root"));
        bump();
    }

    function jumpToSession(sessionId) {
        if (!sessionId) return;
        Popover.Close();
        Tabs.Open({ sessionId, focus: true });
    }

    function toggleReplyThread(threadId) {
        if (replyThreadId === threadId) {
            replyThreadId = null;
        } else {
            replyThreadId = threadId;
            replyEditor.SetText("");
        }
        bump();
        if (replyThreadId !== null) {
            replyEditor.Focus();
        }
    }

    function submitInlineReply(prKey, commentId) {
        const text = String(replyEditor.Text() || "").trim();
        if (!text) return;
        replyEditor.SetText("");
        replyThreadId = null;
        request("reply-review", { prKey, commentId, body: text });
        bump();
    }

    function quoteCommentInComposer(comment) {
        const firstLine = String(comment.body || "").split("\n")[0].slice(0, 120);
        const prefix = firstLine ? `> @${comment.author}: ${firstLine}\n\n` : `@${comment.author} `;
        const existing = String(commentEditor.Text() || "");
        commentEditor.SetText(existing ? `${existing}\n\n${prefix}` : prefix);
        commentEditor.Focus();
        bump();
    }

    function submitMainComment(prKey) {
        const text = String(commentEditor.Text() || "").trim();
        if (!text) return;
        commentEditor.SetText("");
        request("post-comment", { prKey, body: text });
        bump();
    }

    function submitPrReview(prKey, event) {
        const text = String(commentEditor.Text() || "").trim();
        if (event === "REQUEST_CHANGES" && !text) {
            Toast.Show({
                title: "Comment required",
                description: "Add a note explaining the requested changes before submitting.",
            });
            commentEditor.Focus();
            return;
        }
        commentEditor.SetText("");
        request("submit-review", { prKey, event, body: text });
        bump();
    }

    function syncRouted(force) {
        const session = Sessions.Routed();
        if (!session || !session.directory) return;
        request("refresh-session", {
            sessionId: session.id,
            directory: session.directory,
            force: Boolean(force),
        });
    }

    function triggerSearch(immediate) {
        if (searchTimer) {
            searchTimer.cancel();
            searchTimer = null;
        }
        const q = String(searchEditor.Text() || "").trim();
        if (!q) return;
        const session = Sessions.Routed();
        const directory = session && session.directory;
        if (!directory) return;
        if (immediate) {
            request("search-prs", { directory, query: q });
        } else {
            searchTimer = task.delay(0.35, () => {
                searchTimer = null;
                request("search-prs", { directory, query: q });
            });
        }
    }

    const env = {
        Sessions,
        Tabs,
        Layout,
        Popover,
        System,
        snapshot,
        request,
        resolveSessionPr,
        resolveSessionPrs,
        resolveAllLinkedPrs,
        applyIgnoredChecks,
        openCheckContextMenu,
        openPrRowContextMenu,
        openExternal,
        openPanelForPr,
        jumpToSession,
        isRepoSectionExpanded,
        toggleRepoSection,
        mergeMethod,
        deleteBranchOnMerge,
        openMergeOptionsMenu,
        triggerMerge,
        selectedPrKey: () => selectedPrKey,
        activeReplyThreadId: () => replyThreadId,
        toggleReplyThread,
        submitInlineReply,
        quoteCommentInComposer,
        submitMainComment,
        submitPrReview,
        isBodyExpanded: () => bodyExpanded,
        toggleBody: () => {
            bodyExpanded = !bodyExpanded;
            bump();
        },
        panelCursor: () => panelCursor,
        setPanelCursor: (idx) => {
            if (panelCursor === idx) return;
            panelCursor = idx;
            bump();
        },
        clearReplyThread: () => {
            if (replyThreadId !== null) {
                replyThreadId = null;
                bump();
            }
        },
        isCheckGroupOpen: (groupKey, defaultOpen) => {
            if (Object.prototype.hasOwnProperty.call(checkGroupExpanded, groupKey)) {
                return Boolean(checkGroupExpanded[groupKey]);
            }
            return Boolean(defaultOpen);
        },
        toggleCheckGroup: (groupKey, defaultOpen) => {
            const cur = Object.prototype.hasOwnProperty.call(checkGroupExpanded, groupKey)
                ? Boolean(checkGroupExpanded[groupKey])
                : Boolean(defaultOpen);
            checkGroupExpanded[groupKey] = !cur;
            bump();
        },
        commentEditor,
        replyEditor,
        searchEditor,
        searchQuery: () => String(searchEditor.Text() || "").trim(),
        triggerSearch,
        repoFilter: () => repoFilter,
        setRepoFilter: (next) => {
            if (repoFilter === next) return;
            repoFilter = next;
            bump();
        },
        uiRev: () => localRev,
    };

    live.Changed.Connect(() => {
        bump();
    });

    Sessions.RoutedChanged.Connect((session) => {
        if (session && session.directory) {
            // Reset selected PR to follow the newly routed thread's linked PR
            const snap = snapshot();
            const linked = snap && snap.links && snap.links.bySession ? snap.links.bySession[session.id] : null;
            if (Array.isArray(linked) && linked.length > 0) selectedPrKey = linked[0];
            syncRouted(false);
        }
        bump();
    });

    commentEditor.Changed.Connect(() => bump());
    replyEditor.Changed.Connect(() => bump());
    searchEditor.Changed.Connect(() => {
        bump();
        triggerSearch(false);
    });
    searchEditor.Submitted.Connect(() => {
        triggerSearch(true);
    });

    // Initial sync for current session
    task.defer(() => syncRouted(false));

    // Layer 1: Small PR status button in the session header
    ctx.AddSlot({
        id: "pr-button",
        at: "session.header",
        order: 15,
        render: (view, props) => headerView.header(env, view, props),
    });

    // New Thread screen: show all linked PRs consistently below the draft composer
    ctx.AddSlot({
        id: "pr-draft-list",
        at: "new-session.composer.after",
        order: 10,
        render: (view) => draftView.render(env, view),
    });

    // Layer 2: Quick PR popover anchored to the header button
    ctx.AddPopover({
        id: "pr-popover",
        title: "Pull Requests",
        width: 390,
        render: (view) => popoverView.render(env, view),
    });

    // Layer 3: Full PR Details side panel
    ctx.AddPanel({
        id: "pr-details",
        title: "Pull Requests",
        description: "View PR status, CI checks, and reply to comments",
        icon: "pr-open",
        width: 460,
        launcher: true,
        render: (view, props) => panelView.render(env, view, props),
    });

    // Global keybindings + command palette + slash command
    const isMac = App.Platform === "macos";

    ctx.AddCommand({
        id: "toggle-popover",
        title: "Pull Requests: Toggle quick view",
        bind: isMac ? "ctrl+mod+g" : "ctrl+alt+g",
        run: () => {
            syncRouted(false);
            Popover.Toggle({
                id: "pr-popover",
                anchorKey: "pr-tracker-btn",
                side: "bottom",
                align: "end",
                gap: 4,
            });
        },
    });

    ctx.AddCommand({
        id: "open-panel",
        title: "Pull Requests: Toggle side panel",
        bind: "mod+shift+g",
        slash: { name: "pr" },
        run: () => {
            const wasVisible = Layout.PanelState("pr-details") === "visible";
            syncRouted(false);
            Layout.TogglePanel("pr-details");
            if (!wasVisible) {
                task.defer(() => Layout.Focus("pr-panel-root"));
            }
        },
    });

    ctx.AddCommand({
        id: "refresh",
        title: "Pull Requests: Refresh PR status",
        bind: isMac ? "ctrl+mod+shift+g" : "ctrl+alt+shift+g",
        run: () => {
            syncRouted(true);
            if (selectedPrKey) {
                request("refresh-details", { prKey: selectedPrKey, force: true });
            }
        },
    });

    ctx.AddCommand({
        id: "open-in-chrome",
        title: "Pull Requests: Open linked PR in Chrome",
        run: () => {
            const snap = snapshot();
            const routed = Sessions.Routed();
            const sid = routed && routed.id;
            const dir = routed && routed.directory;
            const pr = (selectedPrKey && snap && snap.links && snap.links.prCache[selectedPrKey]) || resolveSessionPr(snap, sid, dir);
            if (pr && pr.url) {
                openExternal(pr.url);
            } else {
                Toast.Show({ title: "No linked PR", description: "Link a PR to this thread first." });
            }
        },
    });
});