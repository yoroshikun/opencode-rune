// New Thread screen (`new-session.composer.after` slot):
// Displays all linked PRs grouped into:
//   1. Needs Action (from me)
//   2. Waiting (active PRs not needing action from me)
//   3. Completed (Merged / Closed — collapsed by default, only refreshed when explicitly requested)

const ui = require("@opencode/ui");
const github = require("./github");

function checkDotColor(checks) {
    if (!checks || checks.total === 0) return null;
    const reqFailed = typeof checks.requiredFailed === "number" ? checks.requiredFailed : checks.failed;
    if (reqFailed > 0) return "status-danger";
    if (checks.pending > 0 || checks.failed > 0) return "status-warning";
    return "status-success";
}

const ARCHIVE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

function isCompleted(pr) {
    const st = String((pr && pr.state) || "").toUpperCase();
    const kind = pr && pr.status ? pr.status.kind : "";
    return st === "MERGED" || st === "CLOSED" || kind === "merged" || kind === "closed";
}

function isArchivedPr(env, snap, pr, sessionId, hasLoadedSessions) {
    if (!pr) return false;
    const overrides = snap && snap.links && snap.links.archivedPrs ? snap.links.archivedPrs : {};
    if (Object.prototype.hasOwnProperty.call(overrides, pr.key)) {
        return Boolean(overrides[pr.key]);
    }
    // If sessions have loaded and the linked session is no longer in the active list (archived/deleted), archive its PR too.
    if (hasLoadedSessions && sessionId && !env.Sessions.Get(sessionId)) {
        return true;
    }
    if (!isCompleted(pr)) return false;
    const doneAt = pr.mergedAt || pr.closedAt || pr.updatedAt;
    if (!doneAt) return false;
    const ts = Date.parse(doneAt);
    if (!Number.isFinite(ts)) return false;
    return Date.now() - ts >= ARCHIVE_AFTER_MS;
}

function needsActionFromMe(pr) {
    if (!pr || isCompleted(pr)) return false;
    const kind = pr.status ? pr.status.kind : "";
    // Someone requested my review
    if (pr.reviewRequested || (kind === "needs_review" && pr.status && pr.status.label === "Needs Your Review")) {
        return true;
    }
    // My own PR needs attention (changes requested, conflicts, checks failed) or is ready for me to merge
    if (pr.isMine && (kind === "needs_action" || kind === "checks_failed" || kind === "ready")) {
        return true;
    }
    // Fallback when author wasn't matched: changes requested / conflicts / failed checks still surface as needing action
    if (!pr.author && (kind === "needs_action" || kind === "checks_failed")) {
        return true;
    }
    return false;
}

function linkedRow(env, view, item, archived) {
    const pr = item.pr;
    const sessionId = item.sessionId;
    const session = sessionId ? env.Sessions.Get(sessionId) : null;
    const status = pr.status || { icon: "pr-open", color: "icon-base", label: pr.state || "Open", bg: "surface-2" };
    const dotColor = checkDotColor(pr.checks);
    const threadLabel = (session && session.title) || "Open thread";
    const ago = github.relativeTime(pr.updatedAt);
    const rowKey = `draft-pr-${pr.key}`;

    return ui.frame(
        {
            key: rowKey,
            w: "full",
            px: 10,
            py: 8,
            radius: 7,
            fill: "surface-1",
            hover: "surface-hover",
            press: "surface-press",
            hoverTransition: "instant",
            onPress: view.Handler(() => env.jumpToSession(sessionId)),
            onContextMenu: view.Handler((ev) => env.openPrRowContextMenu(pr, sessionId, archived, rowKey, ev)),
        },
        [ui.row({ w: "full", gap: 10, align: "center" },
        [
            ui.icon(status.icon, { size: 15, color: status.color }),
            ui.col({ grow: 1, minW: 0, gap: 3 }, [
                ui.row({ w: "full", gap: 6, align: "center" }, [
                    ui.text(`#${pr.number}`, {
                        size: 12,
                        weight: "semibold",
                        lineHeight: 16,
                        color: "text-weak",
                        tabular: true,
                        noWrap: true,
                    }),
                    ui.text(pr.title, {
                        size: 12,
                        weight: "medium",
                        lineHeight: 16,
                        color: "text-strong",
                        grow: 1,
                        minW: 0,
                        truncate: true,
                    }),
                ]),
                ui.row({ w: "full", gap: 6, align: "center" }, [
                    ui.row(
                        {
                            px: 5,
                            py: 1,
                            radius: 4,
                            fill: status.bg || "surface-2",
                            align: "center",
                        },
                        [
                            ui.text(status.label, {
                                size: 10,
                                weight: "medium",
                                lineHeight: 14,
                                color: status.color,
                                noWrap: true,
                            }),
                        ]
                    ),
                    dotColor
                        ? ui.box({ w: 6, h: 6, radius: 3, fill: dotColor })
                        : ui.spacer(),
                    ui.text(`${pr.owner}/${pr.repo}`, {
                        size: 10,
                        lineHeight: 14,
                        color: "text-faint",
                        noWrap: true,
                    }),
                    ui.text("·", { size: 10, lineHeight: 14, color: "text-faint", noWrap: true }),
                    ui.text(threadLabel, {
                        size: 10,
                        lineHeight: 14,
                        color: "text-interactive",
                        grow: 1,
                        minW: 0,
                        truncate: true,
                    }),
                ]),
            ]),
            // Right-side vertically centered time ago + compact GitHub icon button
            ui.row({ gap: 6, align: "center" }, [
                ago
                    ? ui.text(ago, {
                          size: 11,
                          lineHeight: 14,
                          color: "text-faint",
                          tabular: true,
                          noWrap: true,
                      })
                    : ui.spacer(),
                ui.row(
                    {
                        key: `draft-gh-${pr.key}`,
                        w: 24,
                        h: 24,
                        radius: 5,
                        align: "center",
                        justify: "center",
                        hover: "surface-2",
                        press: "surface-press",
                        hoverTransition: "instant",
                        role: "button",
                        label: `Open #${pr.number} in Chrome`,
                        help: `Open #${pr.number} in Chrome`,
                        onPress: view.Handler(() => env.openExternal(pr.url)),
                    },
                    [ui.icon("github", { size: 14, color: "icon-weak" })]
                ),
            ]),
        ])]
    );
}

function renderGroup(env, view, id, title, color, items, defaultOpen, rightAction, archived) {
    if (items.length === 0) return null;
    const key = `draft-grp:${id}`;
    const open = env.isCheckGroupOpen(key, defaultOpen);

    const headerChildren = [
        ui.row(
            {
                key: `draft-grp-toggle-${id}`,
                grow: 1,
                px: 4,
                py: 3,
                radius: 5,
                gap: 6,
                align: "center",
                hover: "surface-hover",
                hoverTransition: "instant",
                onPress: view.Handler(() => env.toggleCheckGroup(key, defaultOpen)),
            },
            [
                ui.text(open ? "▾" : "▸", { size: 10, color: "text-weak", noWrap: true }),
                ui.box({ w: 6, h: 6, radius: 3, fill: color }),
                ui.text(`${title} (${items.length})`, {
                    size: 11,
                    weight: "semibold",
                    lineHeight: 15,
                    color: "text-weak",
                    grow: 1,
                }),
            ]
        ),
    ];

    if (rightAction) {
        headerChildren.push(rightAction);
    }

    const section = [ui.row({ w: "full", align: "center", gap: 6 }, headerChildren)];
    if (open) {
        section.push(
            ui.col(
                { key: `draft-grp-list-${id}`, w: "full", gap: 4 },
                items.map((item) => linkedRow(env, view, item, Boolean(archived)))
            )
        );
    }
    return ui.col({ key: `draft-grp-wrap-${id}`, w: "full", gap: 4 }, section);
}

function render(env, view) {
    const snap = env.snapshot();
    const linked = env.resolveAllLinkedPrs(snap);
    if (!linked || linked.length === 0) {
        return null;
    }

    const actionItems = [];
    const waitingItems = [];
    const completedItems = [];
    const archivedItems = [];

    const hasLoadedSessions = (env.Sessions.List() || []).length > 0;
    for (const item of linked) {
        if (isArchivedPr(env, snap, item.pr, item.sessionId, hasLoadedSessions)) {
            archivedItems.push(item);
        } else if (isCompleted(item.pr)) {
            completedItems.push(item);
        } else if (needsActionFromMe(item.pr)) {
            actionItems.push(item);
        } else {
            waitingItems.push(item);
        }
    }

    const memoKey = [
        snap ? snap.revision : 0,
        env.uiRev(),
        linked.map((x) => `${x.pr.key}:${x.sessionId}:${x.pr.status ? x.pr.status.kind : ""}`).join(","),
    ].join("|");

    return view.Memo("pr-draft-linked", memoKey, () => {
        const groups = [
            renderGroup(env, view, "needs-action", "Needs Action", "status-warning", actionItems, true, null, false),
            renderGroup(env, view, "waiting", "Waiting", "status-info", waitingItems, true, null, false),
            renderGroup(
                env,
                view,
                "completed",
                "Completed",
                "avatar-purple",
                completedItems,
                false,
                ui.row(
                    {
                        key: "draft-pr-refresh-completed",
                        w: 24,
                        h: 24,
                        radius: 5,
                        align: "center",
                        justify: "center",
                        hover: "surface-hover",
                        press: "surface-press",
                        hoverTransition: "instant",
                        role: "button",
                        label: "Refresh completed PRs",
                        help: "Refresh completed PRs",
                        onPress: view.Handler(() => env.request("refresh-linked", { force: true, onlyCompleted: true })),
                    },
                    [ui.icon("refresh", { size: 13, color: "icon-weak" })]
                ),
                false
            ),
            renderGroup(env, view, "archived", "Archived", "icon-weaker", archivedItems, false, null, true),
        ].filter(Boolean);

        return ui.col({ w: "full", pt: 14, gap: 8 }, [
            ui.row({ w: "full", align: "center", gap: 6, px: 2 }, [
                ui.icon("pr-open", { size: 13, color: "icon-weak" }),
                ui.text(`Linked Pull Requests (${linked.length})`, {
                    size: 12,
                    weight: "semibold",
                    lineHeight: 16,
                    color: "text-weak",
                    grow: 1,
                }),
                actionItems.length + waitingItems.length > 0
                    ? ui.row(
                          {
                              key: "draft-pr-refresh",
                              w: 24,
                              h: 24,
                              radius: 5,
                              align: "center",
                              justify: "center",
                              hover: "surface-hover",
                              press: "surface-press",
                              hoverTransition: "instant",
                              role: "button",
                              label: "Refresh active linked PRs",
                              help: "Refresh active linked PRs",
                              onPress: view.Handler(() => env.request("refresh-linked", { force: true })),
                          },
                          [ui.icon("refresh", { size: 13, color: "icon-weak" })]
                      )
                    : ui.spacer(),
            ]),
            ui.col(
                {
                    key: "draft-pr-scroll",
                    w: "full",
                    maxH: 300,
                    scrollY: true,
                    gap: 8,
                },
                groups
            ),
        ]);
    });
}

module.exports = { render };