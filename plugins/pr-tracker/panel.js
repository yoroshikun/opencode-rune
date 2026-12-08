// Layer 3: Full PR Details Side Panel.
// Displays PR overview, 1-to-1 AI thread link bar, full CI checks list (opening in Chrome),
// Markdown description, inline code review threads with per-thread reply boxes,
// conversation comments with quote/reply, and a bottom comment/review composer.

const ui = require("@opencode/ui");
const github = require("./github");

function statusBadge(status) {
    if (!status) return ui.spacer();
    return ui.row(
        {
            px: 7,
            py: 2,
            radius: 5,
            fill: status.bg || "surface-2",
            align: "center",
            gap: 5,
        },
        [
            ui.icon(status.icon || "pr-open", { size: 13, color: status.color || "icon-base" }),
            ui.text(status.label || "Open", {
                size: 11,
                weight: "semibold",
                lineHeight: 15,
                color: status.color || "text-base",
                noWrap: true,
            }),
        ]
    );
}

function checkColor(state) {
    if (state === "fail") return "status-danger";
    if (state === "pass") return "status-success";
    return "status-warning";
}

function checkStatusText(state) {
    if (state === "fail") return "Failed";
    if (state === "pass") return "Passed";
    return "Ongoing";
}

function renderCheckRow(env, view, pr, c, idx, keyPrefix, focused) {
    const label = c.workflow ? `${c.workflow} / ${c.name}` : c.name;
    const clickable = Boolean(c.url);
    const rowKey = `${keyPrefix}-${idx}-${c.name}`;
    const isOptional = c.required === false;
    const isRequiredFail = !c.ignored && c.state === "fail" && !isOptional;
    const isOptionalFail = !c.ignored && c.state === "fail" && isOptional;
    const dotCol = c.ignored
        ? "icon-weaker"
        : isOptionalFail
          ? "status-warning"
          : checkColor(c.state);
    const textCol = c.ignored
        ? "text-faint"
        : isRequiredFail
          ? "status-danger-strong"
          : isOptionalFail
            ? "text-weak"
            : "text-base";
    const stateLabel = c.ignored
        ? "Ignored"
        : isOptionalFail
          ? "Optional"
          : checkStatusText(c.state);
    const stateCol = c.ignored
        ? "text-faint"
        : isOptionalFail
          ? "text-faint"
          : checkColor(c.state);
    const tip = clickable
        ? `Click to open in Chrome · Right-click to ${c.ignored ? "unignore" : "ignore"}`
        : `Right-click to ${c.ignored ? "unignore" : "ignore"}`;

    return ui.frame(
        {
            key: rowKey,
            w: "full",
            px: 8,
            py: 5,
            radius: 5,
            focusable: true,
            fill: isRequiredFail ? "status-danger-bg" : focused ? "surface-selected" : "surface-1",
            border: focused ? "border-focus" : null,
            borderWidth: focused ? 1 : 0,
            hover: "surface-hover",
            press: clickable ? "surface-press" : null,
            hoverTransition: "instant",
            help: tip,
            onPress: clickable ? view.Handler(() => env.openExternal(c.url)) : null,
            onContextMenu: view.Handler((ev) => env.openCheckContextMenu(pr, c, rowKey, ev)),
        },
        [
            ui.row({ w: "full", gap: 8, align: "center" }, [
                ui.box({ w: 8, h: 8, radius: 4, fill: dotCol }),
                ui.text(label, {
                    size: 12,
                    lineHeight: 16,
                    color: textCol,
                    grow: 1,
                    minW: 0,
                    truncate: true,
                }),
                ui.text(stateLabel, {
                    size: 11,
                    lineHeight: 14,
                    color: stateCol,
                    noWrap: true,
                }),
                clickable ? ui.text("↗", { size: 11, color: "text-interactive", noWrap: true }) : ui.spacer(),
            ]),
        ]
    );
}

function renderCheckGroup(env, view, pr, groupId, title, color, items, defaultOpen, nav) {
    if (items.length === 0) return null;
    const key = `panel:${pr.key}:${groupId}`;
    const open = env.isCheckGroupOpen(key, defaultOpen);
    const grpKey = `panel-chk-grp-${groupId}`;
    const grpIdx = nav.add({
        key: grpKey,
        kind: "check-group",
        toggle: () => env.toggleCheckGroup(key, defaultOpen),
        expand: () => { if (!open) env.toggleCheckGroup(key, defaultOpen); },
        collapse: () => { if (open) env.toggleCheckGroup(key, defaultOpen); },
    });
    const grpFocused = nav.isFocused(grpIdx);

    const children = [
        ui.row(
            {
                key: grpKey,
                w: "full",
                px: 6,
                py: 4,
                radius: 5,
                gap: 6,
                align: "center",
                focusable: true,
                fill: grpFocused ? "surface-selected" : null,
                border: grpFocused ? "border-focus" : null,
                borderWidth: grpFocused ? 1 : 0,
                hover: "surface-hover",
                hoverTransition: "instant",
                onPress: view.Handler(() => {
                    env.setPanelCursor(grpIdx);
                    env.toggleCheckGroup(key, defaultOpen);
                }),
            },
            [
                ui.text(open ? "▾" : "▸", { size: 11, color: "text-weak", noWrap: true }),
                ui.box({ w: 7, h: 7, radius: 4, fill: color }),
                ui.text(`${title} (${items.length})`, {
                    size: 11,
                    weight: "semibold",
                    lineHeight: 15,
                    color,
                    grow: 1,
                }),
            ]
        ),
    ];

    if (open) {
        children.push(
            ui.col(
                { w: "full", pl: 6, gap: 3 },
                items.map((c, idx) => {
                    const rowKey = `panel-chk-${groupId}-${idx}-${c.name}`;
                    const itemIdx = nav.add({
                        key: rowKey,
                        kind: "check",
                        url: c.url,
                        activate: () => { if (c.url) env.openExternal(c.url); },
                        ignoreMenu: () => env.openCheckContextMenu(pr, c, rowKey, null),
                    });
                    return renderCheckRow(env, view, pr, c, idx, `panel-chk-${groupId}`, nav.isFocused(itemIdx));
                })
            )
        );
    }

    return ui.col({ key: `panel-grp-wrap-${groupId}`, w: "full", gap: 3 }, children);
}

function renderChecksSection(env, view, pr, loading, nav) {
    const checks = pr.checks || { total: 0, passed: 0, failed: 0, pending: 0, ignored: 0, items: [] };
    const summaryParts = [];
    if (checks.failed > 0) summaryParts.push(`${checks.failed} failed`);
    if (checks.pending > 0) summaryParts.push(`${checks.pending} ongoing`);
    if (checks.passed > 0) summaryParts.push(`${checks.passed} passed`);
    if (checks.ignored > 0) summaryParts.push(`${checks.ignored} ignored`);

    const header = ui.row({ w: "full", align: "center", gap: 6 }, [
        ui.text(`Checks (${checks.total})`, {
            size: 12,
            weight: "semibold",
            lineHeight: 16,
            color: "text-strong",
            grow: 1,
        }),
        summaryParts.length > 0
            ? ui.text(summaryParts.join(" · "), {
                  size: 11,
                  weight: "medium",
                  color:
                      (typeof checks.requiredFailed === "number" ? checks.requiredFailed : checks.failed) > 0
                          ? "status-danger"
                          : checks.pending > 0 || checks.failed > 0
                            ? "status-warning"
                            : "status-success",
                  noWrap: true,
              })
            : ui.spacer(),
    ]);

    if (checks.total === 0) {
        return ui.col({ w: "full", gap: 4 }, [
            header,
            ui.text(
                loading
                    ? "Loading checks…"
                    : pr.checksError
                      ? `Failed to load checks: ${pr.checksError}`
                      : "No status checks reported.",
                { size: 12, color: pr.checksError ? "status-danger" : "text-faint" }
            ),
        ]);
    }

    const failed = checks.items.filter((c) => !c.ignored && c.state === "fail");
    const ongoing = checks.items.filter((c) => !c.ignored && c.state === "pending");
    const passed = checks.items.filter((c) => !c.ignored && c.state === "pass");
    const ignored = checks.items.filter((c) => c.ignored);

    const passedDefaultOpen = failed.length === 0 && ongoing.length === 0 && passed.length <= 4;

    const hasRequiredFail = failed.some((c) => c.required !== false);
    const groups = [
        renderCheckGroup(
            env,
            view,
            pr,
            "fail",
            hasRequiredFail ? "Failed" : "Failed (Optional)",
            hasRequiredFail ? "status-danger" : "status-warning",
            failed,
            hasRequiredFail,
            nav
        ),
        renderCheckGroup(env, view, pr, "pending", "Ongoing", "status-warning", ongoing, true, nav),
        renderCheckGroup(env, view, pr, "pass", "Passed", "status-success", passed, passedDefaultOpen, nav),
        renderCheckGroup(env, view, pr, "ignored", "Ignored", "icon-weaker", ignored, false, nav),
    ].filter(Boolean);

    return ui.col({ w: "full", gap: 6 }, [header, ...groups]);
}

function renderReviewThread(env, view, prKey, thread, focused) {
    const isReplying = env.activeReplyThreadId() === thread.id;
    const replyEditor = isReplying ? env.replyEditor : null;
    const location = thread.line ? `${thread.path}:${thread.line}` : thread.path || "Inline comment";

    const messages = [thread, ...(thread.replies || [])];
    const items = [
        ui.row({ w: "full", align: "center", gap: 6 }, [
            ui.row(
                {
                    grow: 1,
                    minW: 0,
                    radius: 4,
                    px: 2,
                    py: 1,
                    hover: thread.url ? "surface-hover" : null,
                    hoverTransition: "instant",
                    help: thread.url ? `Open thread in Chrome: ${location}` : location,
                    onPress: thread.url ? view.Handler(() => env.openExternal(thread.url)) : null,
                },
                [
                    ui.text(location, {
                        size: 11,
                        weight: "medium",
                        lineHeight: 15,
                        mono: true,
                        color: "text-interactive",
                        grow: 1,
                        minW: 0,
                        truncate: true,
                    }),
                ]
            ),
            ui.button({
                key: `reply-toggle-${thread.id}`,
                text: isReplying ? "Cancel" : "Reply",
                size: "small",
                variant: "ghost",
                onPress: view.Handler(() => env.toggleReplyThread(thread.id)),
            }),
        ]),
    ];

    for (const msg of messages) {
        items.push(
            ui.col(
                {
                    key: `r-msg-${msg.id}`,
                    w: "full",
                    pt: 6,
                    gap: 3,
                },
                [
                    ui.row({ w: "full", align: "center", gap: 6 }, [
                        ui.text(`@${msg.author}`, {
                            size: 11,
                            weight: "semibold",
                            lineHeight: 15,
                            color: "text-strong",
                            noWrap: true,
                        }),
                        ui.text(github.relativeTime(msg.createdAt), {
                            size: 11,
                            lineHeight: 15,
                            color: "text-faint",
                            noWrap: true,
                        }),
                    ]),
                    ui.markdown({
                        source: msg.body || "_No comment text_",
                        size: 12,
                        lineHeight: 18,
                    }),
                ]
            )
        );
    }

    if (isReplying && replyEditor) {
        items.push(
            ui.col({ w: "full", pt: 8, gap: 6 }, [
                ui.field({
                    key: `reply-field-${thread.id}`,
                    editor: replyEditor,
                    placeholder: `Reply to @${thread.author}… (Cmd+Enter to send)`,
                    multiline: true,
                    w: "full",
                    onSubmit: view.Handler(() => env.submitInlineReply(prKey, thread.id)),
                }),
                ui.row({ w: "full", gap: 6, align: "center" }, [
                    ui.spacer({ grow: 1 }),
                    ui.button({
                        key: `send-reply-${thread.id}`,
                        text: "Send Reply",
                        size: "small",
                        variant: "primary",
                        onPress: view.Handler(() => env.submitInlineReply(prKey, thread.id)),
                    }),
                ]),
            ])
        );
    }

    return ui.frame(
        {
            key: `thread-${thread.id}`,
            w: "full",
            pad: 10,
            radius: 8,
            focusable: true,
            fill: focused ? "surface-selected" : "surface-1",
            border: focused ? "border-focus" : "border-weak",
            borderWidth: 1,
        },
        [ui.col({ w: "full", gap: 4 }, items)]
    );
}

function renderConversationComment(env, view, comment, idx, focused) {
    return ui.frame(
        {
            key: `conv-${comment.id || idx}`,
            w: "full",
            pad: 10,
            radius: 8,
            focusable: true,
            fill: focused ? "surface-selected" : "surface-1",
            border: focused ? "border-focus" : "border-weak",
            borderWidth: 1,
        },
        [
            ui.col({ w: "full", gap: 4 }, [
                ui.row({ w: "full", align: "center", gap: 6 }, [
                    ui.text(`@${comment.author}`, {
                        size: 12,
                        weight: "semibold",
                        lineHeight: 16,
                        color: "text-strong",
                        noWrap: true,
                    }),
                    ui.text(github.relativeTime(comment.createdAt), {
                        size: 11,
                        lineHeight: 15,
                        color: "text-faint",
                        grow: 1,
                    }),
                    ui.button({
                        key: `quote-${comment.id || idx}`,
                        text: "Reply",
                        size: "small",
                        variant: "ghost",
                        onPress: view.Handler(() => env.quoteCommentInComposer(comment)),
                    }),
                ]),
                ui.markdown({
                    source: comment.body || "_Empty comment_",
                    size: 12,
                    lineHeight: 18,
                }),
            ]),
        ]
    );
}

function render(env, view, props) {
    const snap = env.snapshot();
    const routed = env.Sessions.Routed();
    const currentSid = (props && props.sessionId) || (routed && routed.id) || "";
    const currentSession = currentSid ? env.Sessions.Get(currentSid) : null;
    const directory = (currentSession && currentSession.directory) || "";

    const selectedKey = env.selectedPrKey() || (snap && env.resolveSessionPr(snap, currentSid, directory) && env.resolveSessionPr(snap, currentSid, directory).key) || null;
    const detailEntry = selectedKey && snap ? snap.detailsByKey[selectedKey] : null;
    const summaryPr = selectedKey && snap && snap.links ? snap.links.prCache[selectedKey] : null;
    const rawPr = (detailEntry && detailEntry.detail) || summaryPr || null;
    const pr = rawPr ? env.applyIgnoredChecks(snap, rawPr) : null;

    if (selectedKey && (!detailEntry || (!detailEntry.loading && !detailEntry.detail && !detailEntry.error))) {
        env.request("refresh-details", { prKey: selectedKey });
    }

    const memoKey = [
        selectedKey || "none",
        currentSid,
        snap ? snap.revision : 0,
        env.uiRev(),
        env.commentEditor.Version(),
        env.replyEditor.Version(),
    ].join("|");

    return view.Memo("pr-details-panel", memoKey, () => {
        if (!selectedKey || !pr) {
            return ui.col({ w: "full", h: "full", pad: 20, gap: 10 }, [
                ui.text("Pull Requests", { size: 15, weight: "semibold", color: "text-strong" }),
                ui.text(
                    "No pull request selected yet. Click the PR button in the session header to view PRs for this thread or repository.",
                    { size: 13, lineHeight: 19, color: "text-weak" }
                ),
            ]);
        }

        const linkedSid = snap && snap.links && snap.links.byPr ? snap.links.byPr[selectedKey] : null;
        const linkedSession = linkedSid ? env.Sessions.Get(linkedSid) : null;
        const isCurrentLinked = Boolean(linkedSid && linkedSid === currentSid);
        const loading = Boolean(detailEntry && detailEntry.loading);
        const errorMsg = detailEntry && detailEntry.error;
        const showBody = env.isBodyExpanded();

        const sessionPrs = env.resolveSessionPrs(snap, currentSid, directory);
        const cursor = env.panelCursor();
        const navItems = [];
        const nav = {
            add: (entry) => {
                const idx = navItems.length;
                navItems.push(entry);
                return idx;
            },
            isFocused: (idx) => cursor === idx,
        };
        const bodyItems = [];

        // Switcher strip when multiple PRs are linked to this session
        if (sessionPrs.length > 1) {
            bodyItems.push(
                ui.row(
                    {
                        key: "panel-pr-switcher",
                        w: "full",
                        gap: 6,
                        align: "center",
                        scrollX: true,
                    },
                    sessionPrs.map((sp) => {
                        const active = sp.key === selectedKey;
                        return ui.row(
                            {
                                key: `sw-${sp.key}`,
                                px: 8,
                                py: 4,
                                radius: 6,
                                gap: 5,
                                align: "center",
                                fill: active ? "accent-subtle" : "surface-1",
                                border: active ? "accent" : "border-weak",
                                borderWidth: 1,
                                hover: "surface-hover",
                                hoverTransition: "instant",
                                onPress: view.Handler(() => env.openPanelForPr(sp.key)),
                            },
                            [
                                ui.icon(sp.status ? sp.status.icon : "pr-open", {
                                    size: 12,
                                    color: sp.status ? sp.status.color : "icon-base",
                                }),
                                ui.text(`#${sp.number}`, {
                                    size: 11,
                                    weight: active ? "semibold" : "medium",
                                    color: active ? "text-interactive" : "text-base",
                                    tabular: true,
                                    noWrap: true,
                                }),
                            ]
                        );
                    })
                )
            );
        }

        // Header card
        bodyItems.push(
            ui.col({ w: "full", gap: 6 }, [
                ui.row({ w: "full", align: "center", gap: 6 }, [
                    statusBadge(pr.status),
                    ui.text(`#${pr.number}`, {
                        size: 13,
                        weight: "semibold",
                        color: "text-weak",
                        tabular: true,
                        noWrap: true,
                    }),
                    ui.spacer({ grow: 1 }),
                    ui.row(
                        {
                            key: "panel-refresh",
                            w: 26,
                            h: 26,
                            radius: 5,
                            align: "center",
                            justify: "center",
                            hover: "surface-hover",
                            press: "surface-press",
                            hoverTransition: "instant",
                            disabled: loading,
                            role: "button",
                            label: "Refresh PR details",
                            help: "Refresh PR details",
                            onPress: view.Handler(() => env.request("refresh-details", { prKey: selectedKey, force: true })),
                        },
                        [ui.icon("refresh", { size: 14, color: loading ? "icon-weaker" : "icon-weak" })]
                    ),
                    ui.button({
                        key: "panel-open-chrome",
                        text: "Chrome ↗",
                        size: "small",
                        variant: "secondary",
                        onPress: view.Handler(() => env.openExternal(pr.url)),
                    }),
                ]),
                ui.text(pr.title, {
                    size: 15,
                    weight: "semibold",
                    lineHeight: 21,
                    color: "text-strong",
                }),
                ui.row({ w: "full", gap: 8, align: "center" }, [
                    pr.author
                        ? ui.text(`@${pr.author}`, { size: 12, color: "text-weak", noWrap: true })
                        : ui.spacer(),
                    pr.headRefName
                        ? ui.text(`${pr.headRefName} → ${pr.baseRefName || "main"}`, {
                              size: 11,
                              mono: true,
                              color: "text-faint",
                              grow: 1,
                              minW: 0,
                              truncate: true,
                          })
                        : ui.spacer(),
                ]),
                pr.changedFiles
                    ? ui.row({ gap: 8, align: "center" }, [
                          ui.text(`+${pr.additions || 0}`, { size: 11, mono: true, color: "status-success", noWrap: true }),
                          ui.text(`-${pr.deletions || 0}`, { size: 11, mono: true, color: "status-danger", noWrap: true }),
                          ui.text(`${pr.changedFiles} files`, { size: 11, color: "text-faint", noWrap: true }),
                          pr.mergeable
                              ? ui.text(`· ${String(pr.mergeable).toLowerCase()}`, { size: 11, color: "text-faint", noWrap: true })
                              : ui.spacer(),
                      ])
                    : ui.spacer(),
            ])
        );

        // 1-to-1 AI Thread link bar
        bodyItems.push(
            ui.frame(
                {
                    key: "pr-thread-bar",
                    w: "full",
                    px: 10,
                    py: 8,
                    radius: 8,
                    fill: "surface-1",
                    border: "border-weak",
                    borderWidth: 1,
                },
                [
                    ui.row({ w: "full", align: "center", gap: 8 }, [
                        ui.col({ grow: 1, minW: 0, gap: 2 }, [
                            ui.text("Linked AI Thread", {
                                size: 10,
                                weight: "semibold",
                                lineHeight: 14,
                                color: "text-faint",
                            }),
                            ui.text(
                                linkedSid
                                    ? isCurrentLinked
                                        ? `Current thread (${(linkedSession && linkedSession.title) || linkedSid})`
                                        : (linkedSession && linkedSession.title) || linkedSid
                                    : "Not linked to any AI thread",
                                {
                                    size: 12,
                                    weight: "medium",
                                    lineHeight: 16,
                                    color: linkedSid ? "text-strong" : "text-weak",
                                    truncate: true,
                                }
                            ),
                        ]),
                        linkedSid && !isCurrentLinked
                            ? ui.button({
                                  key: "panel-jump-thread",
                                  text: "Jump",
                                  size: "small",
                                  variant: "secondary",
                                  onPress: view.Handler(() => env.jumpToSession(linkedSid)),
                              })
                            : ui.spacer(),
                        currentSid && !isCurrentLinked
                            ? ui.button({
                                  key: "panel-link-current",
                                  text: "Link Here",
                                  size: "small",
                                  variant: "secondary",
                                  onPress: view.Handler(() => env.request("link", { sessionId: currentSid, prKey: selectedKey })),
                              })
                            : ui.spacer(),
                        linkedSid
                            ? ui.button({
                                  key: "panel-unlink-thread",
                                  text: "Unlink",
                                  size: "small",
                                  variant: "ghost",
                                  onPress: view.Handler(() => env.request("unlink", { sessionId: linkedSid, prKey: selectedKey })),
                              })
                            : ui.spacer(),
                    ]),
                ]
            )
        );

        if (errorMsg) {
            bodyItems.push(
                ui.frame(
                    { w: "full", pad: 8, radius: 6, fill: "status-danger-bg", border: "status-danger", borderWidth: 1 },
                    [ui.text(errorMsg, { size: 12, lineHeight: 16, color: "status-danger-strong" })]
                )
            );
        }

        // Merge options (for open, non-draft PRs)
        const isOpenPr = String(pr.state || "").toUpperCase() === "OPEN" && !pr.isDraft;
        if (isOpenPr) {
            const merging = Boolean(snap && snap.mergingByKey && snap.mergingByKey[selectedKey]);
            const method = env.mergeMethod();
            const methodLabel =
                method === "merge"
                    ? "Merge pull request"
                    : method === "rebase"
                      ? "Rebase and merge"
                      : "Squash and merge";
            const mergeState = String(pr.mergeStateStatus || "").toUpperCase();
            const hasConflicts = mergeState === "DIRTY" || String(pr.mergeable || "").toUpperCase() === "CONFLICTING";
            const reqFailed = pr.checks && typeof pr.checks.requiredFailed === "number" ? pr.checks.requiredFailed : (pr.checks ? pr.checks.failed : 0);
            const isClean = (mergeState === "CLEAN" || mergeState === "HAS_HOOKS") && !hasConflicts && reqFailed === 0;
            const autoEnabled = Boolean(detailEntry && detailEntry.detail && detailEntry.detail.autoMergeEnabled);
            const delBranch = env.deleteBranchOnMerge();

            const statusNote = hasConflicts
                ? "Resolve merge conflicts before merging."
                : autoEnabled
                  ? "Auto-merge is enabled — will merge once requirements pass."
                  : isClean
                    ? "All checks and approvals satisfied — ready to merge."
                    : "Merge requirements (approvals or required checks) are not met yet.";

            const mergeButtons = [
                ui.button({
                    key: "panel-merge-now",
                    text: merging ? "Merging…" : methodLabel,
                    size: "small",
                    variant: isClean ? "primary" : "secondary",
                    disabled: merging || !isClean,
                    onPress: view.Handler(() => env.triggerMerge(selectedKey, false)),
                }),
                ui.button({
                    key: "panel-merge-method",
                    text: "▾",
                    size: "small",
                    variant: "secondary",
                    disabled: merging || hasConflicts,
                    help: "Choose merge method & delete-branch option",
                    onPress: view.Handler(() => env.openMergeOptionsMenu("panel-merge-method")),
                }),
            ];

            if (!isClean && !hasConflicts && !autoEnabled) {
                mergeButtons.push(
                    ui.button({
                        key: "panel-auto-merge",
                        text: "Auto-merge",
                        size: "small",
                        variant: "ghost",
                        disabled: merging,
                        help: `Enable auto-merge (${method})`,
                        onPress: view.Handler(() => env.triggerMerge(selectedKey, true)),
                    })
                );
            }

            const mergeIdx = nav.add({
                key: "pr-merge-card",
                kind: "merge",
                activate: () => {
                    if (merging || hasConflicts) return;
                    if (isClean) env.triggerMerge(selectedKey, false);
                    else if (!autoEnabled) env.triggerMerge(selectedKey, true);
                },
                openOptions: () => {
                    if (!merging) env.openMergeOptionsMenu("panel-merge-method");
                },
                autoMerge: () => {
                    if (!merging && !hasConflicts && !isClean && !autoEnabled) {
                        env.triggerMerge(selectedKey, true);
                    }
                },
            });
            const mergeFocused = nav.isFocused(mergeIdx);

            bodyItems.push(
                ui.frame(
                    {
                        key: "pr-merge-card",
                        w: "full",
                        pad: 10,
                        radius: 8,
                        focusable: true,
                        fill: isClean ? "status-success-bg" : mergeFocused ? "surface-selected" : "surface-1",
                        border: mergeFocused ? "border-focus" : isClean ? "status-success" : "border-weak",
                        borderWidth: 1,
                    },
                    [
                        ui.col({ w: "full", gap: 6 }, [
                            ui.row({ w: "full", align: "center", gap: 6 }, [
                                ui.text("Merge", {
                                    size: 12,
                                    weight: "semibold",
                                    lineHeight: 16,
                                    color: "text-strong",
                                    grow: 1,
                                }),
                                delBranch
                                    ? ui.text("Deletes branch", {
                                          size: 10,
                                          lineHeight: 14,
                                          color: "text-faint",
                                          noWrap: true,
                                      })
                                    : ui.spacer(),
                            ]),
                            ui.text(statusNote, {
                                size: 11,
                                lineHeight: 15,
                                color: hasConflicts ? "status-danger" : isClean ? "status-success" : "text-weak",
                            }),
                            ui.row({ w: "full", gap: 6, align: "center" }, mergeButtons),
                        ]),
                    ]
                )
            );
        }

        // Checks
        bodyItems.push(ui.divider({ my: 2 }));
        bodyItems.push(renderChecksSection(env, view, pr, loading, nav));

        // Description (collapsible)
        if (detailEntry && detailEntry.detail && detailEntry.detail.body) {
            bodyItems.push(ui.divider({ my: 2 }));
            bodyItems.push(
                ui.row(
                    {
                        key: "toggle-pr-body",
                        w: "full",
                        py: 2,
                        align: "center",
                        gap: 6,
                        hover: "surface-hover",
                        radius: 4,
                        onPress: view.Handler(() => env.toggleBody()),
                    },
                    [
                        ui.text(showBody ? "▾" : "▸", { size: 11, color: "text-weak", noWrap: true }),
                        ui.text("Description", { size: 12, weight: "semibold", color: "text-strong", grow: 1 }),
                    ]
                )
            );
            if (showBody) {
                bodyItems.push(
                    ui.frame(
                        { w: "full", pad: 10, radius: 8, fill: "surface-1", border: "border-weak", borderWidth: 1 },
                        [
                            ui.markdown({
                                source: detailEntry.detail.body,
                                size: 12,
                                lineHeight: 18,
                            }),
                        ]
                    )
                );
            }
        }

        // Inline Review Threads
        const threads = (detailEntry && detailEntry.detail && detailEntry.detail.reviewThreads) || [];
        bodyItems.push(ui.divider({ my: 2 }));
        bodyItems.push(
            ui.text(`Code Review Threads (${threads.length})`, {
                size: 12,
                weight: "semibold",
                lineHeight: 16,
                color: "text-strong",
            })
        );
        if (loading && !detailEntry.detail) {
            bodyItems.push(ui.text("Loading review threads…", { size: 12, color: "text-faint" }));
        } else if (threads.length === 0) {
            bodyItems.push(ui.text("No inline review comments yet.", { size: 12, color: "text-faint" }));
        } else {
            for (const thread of threads) {
                const tIdx = nav.add({
                    key: `thread-${thread.id}`,
                    kind: "thread",
                    url: thread.url,
                    activate: () => env.toggleReplyThread(thread.id),
                });
                bodyItems.push(renderReviewThread(env, view, selectedKey, thread, nav.isFocused(tIdx)));
            }
        }

        // Conversation Comments
        const comments = (detailEntry && detailEntry.detail && detailEntry.detail.comments) || [];
        bodyItems.push(ui.divider({ my: 2 }));
        bodyItems.push(
            ui.text(`Conversation (${comments.length})`, {
                size: 12,
                weight: "semibold",
                lineHeight: 16,
                color: "text-strong",
            })
        );
        if (comments.length === 0) {
            bodyItems.push(ui.text("No conversation comments yet.", { size: 12, color: "text-faint" }));
        } else {
            comments.forEach((c, idx) => {
                const cIdx = nav.add({
                    key: `conv-${c.id || idx}`,
                    kind: "comment",
                    url: c.url,
                    activate: () => env.quoteCommentInComposer(c),
                });
                bodyItems.push(renderConversationComment(env, view, c, idx, nav.isFocused(cIdx)));
            });
        }

        // Bottom reply / review composer
        const composer = ui.col(
            {
                key: "pr-panel-composer",
                w: "full",
                px: 14,
                py: 10,
                gap: 8,
                fill: "bg-weak",
                border: "border-weak",
                borderWidth: 1,
            },
            [
                ui.field({
                    key: "pr-main-comment-field",
                    editor: env.commentEditor,
                    placeholder: "Write a PR comment or review… (Cmd+Enter to comment)",
                    multiline: true,
                    w: "full",
                    onSubmit: view.Handler(() => env.submitMainComment(selectedKey)),
                }),
                ui.row({ w: "full", gap: 6, align: "center" }, [
                    ui.button({
                        key: "pr-btn-approve",
                        text: "Approve",
                        size: "small",
                        variant: "secondary",
                        onPress: view.Handler(() => env.submitPrReview(selectedKey, "APPROVE")),
                    }),
                    ui.button({
                        key: "pr-btn-req-changes",
                        text: "Request Changes",
                        size: "small",
                        variant: "ghost",
                        onPress: view.Handler(() => env.submitPrReview(selectedKey, "REQUEST_CHANGES")),
                    }),
                    ui.spacer({ grow: 1 }),
                    ui.button({
                        key: "pr-btn-comment",
                        text: "Comment",
                        size: "small",
                        variant: "primary",
                        onPress: view.Handler(() => env.submitMainComment(selectedKey)),
                    }),
                ]),
            ]
        );

        const vimHint = ui.row({ w: "full", px: 14, py: 4, gap: 8, align: "center" }, [
            ui.text("j/k move · Enter act · o Chrome · m merge opts · i ignore check · c comment · h/l PR · R refresh", {
                size: 10,
                lineHeight: 14,
                color: "text-faint",
                truncate: true,
            }),
        ]);

        return ui.frame(
            {
                key: "pr-panel-root",
                w: "full",
                h: "full",
                focusable: true,
                keys: [
                    "j",
                    "k",
                    "h",
                    "l",
                    "g",
                    "shift+g",
                    "o",
                    "i",
                    "m",
                    "a",
                    "c",
                    "r",
                    "shift+r",
                    "Enter",
                    "Escape",
                    "ArrowDown",
                    "ArrowUp",
                ],
                onKey: view.Handler((ev) => {
                    const key = ev && ev.keyName;
                    const count = navItems.length;
                    const cur = env.panelCursor();
                    const activeItem = cur >= 0 && cur < count ? navItems[cur] : null;

                    const moveTo = (next) => {
                        if (count === 0) return;
                        const clamped = Math.max(0, Math.min(count - 1, next));
                        env.setPanelCursor(clamped);
                        const target = navItems[clamped];
                        if (target && target.key) {
                            env.Layout.Focus(target.key);
                        }
                    };

                    if (key === "j" || key === "ArrowDown") {
                        moveTo(cur < 0 ? 0 : cur + 1);
                    } else if (key === "k" || key === "ArrowUp") {
                        moveTo(cur <= 0 ? 0 : cur - 1);
                    } else if (key === "g") {
                        moveTo(0);
                    } else if (key === "shift+g") {
                        moveTo(count - 1);
                    } else if (key === "h") {
                        if (activeItem && activeItem.kind === "check-group") {
                            activeItem.collapse();
                        } else if (sessionPrs.length > 1) {
                            const idx = sessionPrs.findIndex((p) => p.key === selectedKey);
                            const prev = sessionPrs[(idx - 1 + sessionPrs.length) % sessionPrs.length];
                            if (prev) env.openPanelForPr(prev.key);
                        }
                    } else if (key === "l") {
                        if (activeItem && activeItem.kind === "check-group") {
                            activeItem.expand();
                        } else if (sessionPrs.length > 1) {
                            const idx = sessionPrs.findIndex((p) => p.key === selectedKey);
                            const next = sessionPrs[(idx + 1) % sessionPrs.length];
                            if (next) env.openPanelForPr(next.key);
                        }
                    } else if (key === "Enter") {
                        if (activeItem) {
                            if (activeItem.kind === "check-group") activeItem.toggle();
                            else if (activeItem.activate) activeItem.activate();
                        }
                    } else if (key === "o") {
                        if (activeItem && activeItem.url) env.openExternal(activeItem.url);
                        else if (pr && pr.url) env.openExternal(pr.url);
                    } else if (key === "i") {
                        if (activeItem && activeItem.kind === "check" && activeItem.ignoreMenu) {
                            activeItem.ignoreMenu();
                        }
                    } else if (key === "m") {
                        const mergeItem = navItems.find((x) => x.kind === "merge");
                        if (mergeItem && mergeItem.openOptions) mergeItem.openOptions();
                    } else if (key === "a") {
                        const mergeItem = navItems.find((x) => x.kind === "merge");
                        if (mergeItem && mergeItem.autoMerge) mergeItem.autoMerge();
                    } else if (key === "r") {
                        if (activeItem && (activeItem.kind === "thread" || activeItem.kind === "comment") && activeItem.activate) {
                            activeItem.activate();
                        }
                    } else if (key === "c") {
                        env.commentEditor.Focus();
                    } else if (key === "shift+r") {
                        env.request("refresh-details", { prKey: selectedKey, force: true });
                    } else if (key === "Escape") {
                        env.clearReplyThread();
                        env.setPanelCursor(-1);
                        env.Layout.Focus("pr-panel-root");
                    }
                }),
            },
            [
                ui.col({ w: "full", h: "full" }, [
                    ui.col(
                        {
                            key: "pr-panel-scroll",
                            w: "full",
                            grow: 1,
                            minH: 0,
                            scrollY: true,
                        },
                        [ui.col({ w: "full", pad: 14, gap: 10 }, bodyItems)]
                    ),
                    vimHint,
                    composer,
                ]),
            ]
        );
    });
}

module.exports = { render };