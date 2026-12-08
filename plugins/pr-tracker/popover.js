// Layer 2: Quick PR Popover anchored to the header button.
// Automatically populated with PR(s) relevant to the current AI thread, direct CI check links
// (opening in Chrome), quick actions to open the Details side panel, and a collapsible
// "Repo / My PRs" section with 1-to-1 AI thread jump badges.

const ui = require("@opencode/ui");
const github = require("./github");

function statusPill(status) {
    if (!status) return ui.spacer();
    return ui.row(
        {
            px: 6,
            py: 2,
            radius: 4,
            fill: status.bg || "surface-2",
            align: "center",
            gap: 4,
        },
        [
            ui.icon(status.icon || "pr-open", { size: 12, color: status.color || "icon-base" }),
            ui.text(status.label || "Open", {
                size: 11,
                weight: "medium",
                lineHeight: 14,
                color: status.color || "text-base",
                noWrap: true,
            }),
        ]
    );
}

function checkDotColor(state) {
    if (state === "fail") return "status-danger";
    if (state === "pass") return "status-success";
    return "status-warning";
}

function checkRow(env, view, pr, check, idx, groupId) {
    const label = check.workflow ? `${check.workflow} / ${check.name}` : check.name;
    const clickable = Boolean(check.url);
    const rowKey = `pop-chk-${pr.key}-${groupId}-${idx}-${check.name}`;
    const isOptionalFail = !check.ignored && check.state === "fail" && check.required === false;
    const dotCol = check.ignored ? "icon-weaker" : isOptionalFail ? "status-warning" : checkDotColor(check.state);
    const textCol = check.ignored
        ? "text-faint"
        : isOptionalFail
          ? "text-weak"
          : check.state === "fail"
            ? "status-danger"
            : "text-base";
    const tip = clickable
        ? `Click to open in Chrome · Right-click to ${check.ignored ? "unignore" : "ignore"}`
        : `Right-click to ${check.ignored ? "unignore" : "ignore"}`;
    return ui.frame(
        {
            key: rowKey,
            w: "full",
            px: 6,
            py: 4,
            radius: 4,
            hover: "surface-hover",
            press: clickable ? "surface-press" : null,
            hoverTransition: "instant",
            help: tip,
            onPress: clickable
                ? view.Handler(() => {
                      env.openExternal(check.url);
                  })
                : null,
            onContextMenu: view.Handler((ev) => env.openCheckContextMenu(pr, check, rowKey, ev)),
        },
        [
            ui.row({ w: "full", gap: 6, align: "center" }, [
                ui.box({ w: 7, h: 7, radius: 4, fill: dotCol }),
                ui.text(label, {
                    size: 12,
                    lineHeight: 16,
                    color: textCol,
                    grow: 1,
                    minW: 0,
                    truncate: true,
                }),
                isOptionalFail
                    ? ui.text("opt", { size: 10, lineHeight: 14, color: "text-faint", noWrap: true })
                    : ui.spacer(),
                clickable
                    ? ui.text("↗", { size: 11, lineHeight: 14, color: "text-faint", noWrap: true })
                    : ui.spacer(),
            ]),
        ]
    );
}

function popoverCheckGroup(env, view, pr, groupId, title, color, items, defaultOpen) {
    if (items.length === 0) return null;
    const key = `pop:${pr.key}:${groupId}`;
    const open = env.isCheckGroupOpen(key, defaultOpen);
    const rows = [
        ui.row(
            {
                key: `pop-chk-grp-${pr.key}-${groupId}`,
                w: "full",
                px: 4,
                py: 3,
                radius: 4,
                gap: 5,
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
                    lineHeight: 14,
                    color,
                    grow: 1,
                }),
            ]
        ),
    ];
    if (open) {
        rows.push(
            ui.col(
                { w: "full", pl: 8, gap: 1 },
                items.map((c, i) => checkRow(env, view, pr, c, i, groupId))
            )
        );
    }
    return ui.col({ key: `pop-grp-wrap-${pr.key}-${groupId}`, w: "full", gap: 2 }, rows);
}

function linkedPrCard(env, view, pr, sid, isLinked, detailEntry) {
    const checks = pr.checks || { total: 0, passed: 0, failed: 0, pending: 0, ignored: 0, items: [] };
    const failedChecks = checks.items.filter((c) => !c.ignored && c.state === "fail");
    const ongoingChecks = checks.items.filter((c) => !c.ignored && c.state === "pending");
    const passedChecks = checks.items.filter((c) => !c.ignored && c.state === "pass");
    const ignoredChecks = checks.items.filter((c) => c.ignored);
    const summaryParts = [];
    if (failedChecks.length > 0) summaryParts.push(`${failedChecks.length} failed`);
    if (ongoingChecks.length > 0) summaryParts.push(`${ongoingChecks.length} ongoing`);
    if (passedChecks.length > 0) summaryParts.push(`${passedChecks.length} passed`);
    if (ignoredChecks.length > 0) summaryParts.push(`${ignoredChecks.length} ignored`);
    const loadingChecks = Boolean(detailEntry && detailEntry.loading && checks.total === 0);
    const checksErr = (detailEntry && detailEntry.error) || pr.checksError || null;
    const checkSummary = loadingChecks
        ? "Loading checks…"
        : checks.total === 0
          ? checksErr
              ? `Checks error: ${checksErr.slice(0, 80)}`
              : "No checks"
          : summaryParts.join(" · ");

    const children = [
        ui.row({ w: "full", align: "center", gap: 6 }, [
            statusPill(pr.status),
            ui.text(`#${pr.number}`, {
                size: 12,
                weight: "semibold",
                lineHeight: 16,
                color: "text-weak",
                tabular: true,
                noWrap: true,
            }),
            ui.spacer({ grow: 1 }),
            pr.updatedAt
                ? ui.text(github.relativeTime(pr.updatedAt), {
                      size: 11,
                      lineHeight: 14,
                      color: "text-faint",
                      noWrap: true,
                  })
                : ui.spacer(),
        ]),
        ui.text(pr.title, {
            size: 13,
            weight: "semibold",
            lineHeight: 18,
            color: "text-strong",
            maxLines: 2,
        }),
        pr.headRefName
            ? ui.text(`${pr.headRefName} → ${pr.baseRefName || "main"}`, {
                  size: 11,
                  lineHeight: 15,
                  mono: true,
                  color: "text-faint",
                  truncate: true,
              })
            : ui.spacer(),
    ];

    // Expandable checks split by Failed / Ongoing / Passed with direct Chrome links
    const checksRootKey = `pop-checks-root:${pr.key}`;
    const checksDefaultOpen = checks.total > 0 && (failedChecks.length > 0 || ongoingChecks.length > 0 || checks.total <= 5);
    const checksExpanded = checks.total > 0 && env.isCheckGroupOpen(checksRootKey, checksDefaultOpen);
    const checkBlock = [
        ui.row(
            {
                key: `pop-checks-toggle-${pr.key}`,
                w: "full",
                px: 2,
                py: 2,
                radius: 4,
                align: "center",
                gap: 5,
                hover: checks.total > 0 ? "surface-hover" : null,
                hoverTransition: "instant",
                onPress:
                    checks.total > 0
                        ? view.Handler(() => env.toggleCheckGroup(checksRootKey, checksDefaultOpen))
                        : null,
            },
            [
                checks.total > 0
                    ? ui.text(checksExpanded ? "▾" : "▸", { size: 10, color: "text-weak", noWrap: true })
                    : ui.spacer(),
                ui.text(checkSummary, {
                    size: 11,
                    weight: "medium",
                    lineHeight: 14,
                    color:
                        (typeof checks.requiredFailed === "number" ? checks.requiredFailed : checks.failed) > 0
                            ? "status-danger"
                            : checks.pending > 0 || checks.failed > 0
                              ? "status-warning"
                              : "text-weak",
                    grow: 1,
                    minW: 0,
                    truncate: true,
                }),
            ]
        ),
    ];

    if (checksExpanded) {
        const passedDefaultOpen = failedChecks.length === 0 && ongoingChecks.length === 0 && passedChecks.length <= 3;
        const hasReqFail = failedChecks.some((c) => c.required !== false);
        const groups = [
            popoverCheckGroup(
                env,
                view,
                pr,
                "fail",
                hasReqFail ? "Failed" : "Failed (Optional)",
                hasReqFail ? "status-danger" : "status-warning",
                failedChecks,
                hasReqFail
            ),
            popoverCheckGroup(env, view, pr, "pending", "Ongoing", "status-warning", ongoingChecks, true),
            popoverCheckGroup(env, view, pr, "pass", "Passed", "status-success", passedChecks, passedDefaultOpen),
            popoverCheckGroup(env, view, pr, "ignored", "Ignored", "icon-weaker", ignoredChecks, false),
        ].filter(Boolean);
        checkBlock.push(
            ui.col(
                {
                    key: `pop-checks-scroll-${pr.key}`,
                    w: "full",
                    maxH: 180,
                    scrollY: true,
                    gap: 4,
                },
                groups
            )
        );
    }

    children.push(
        ui.col(
            {
                w: "full",
                mt: 4,
                pt: 4,
                gap: 2,
            },
            checkBlock
        )
    );

    // Quick actions row
    const actions = [
        ui.button({
            key: `open-panel-${pr.key}`,
            text: "Details & Replies",
            size: "small",
            variant: "primary",
            onPress: view.Handler(() => env.openPanelForPr(pr.key)),
        }),
        ui.button({
            key: `open-gh-${pr.key}`,
            text: "Chrome ↗",
            size: "small",
            variant: "secondary",
            onPress: view.Handler(() => env.openExternal(pr.url)),
        }),
    ];

    if (sid) {
        if (isLinked) {
            actions.push(
                ui.button({
                    key: `unlink-${pr.key}`,
                    text: "Unlink",
                    size: "small",
                    variant: "ghost",
                    onPress: view.Handler(() => env.request("unlink", { sessionId: sid, prKey: pr.key })),
                })
            );
        } else {
            actions.push(
                ui.button({
                    key: `link-${pr.key}`,
                    text: "Link Thread",
                    size: "small",
                    variant: "secondary",
                    onPress: view.Handler(() => env.request("link", { sessionId: sid, prKey: pr.key })),
                })
            );
        }
    }

    children.push(ui.row({ w: "full", gap: 6, pt: 6, align: "center" }, actions));

    return ui.frame(
        {
            key: `linked-card-${pr.key}`,
            w: "full",
            pad: 10,
            radius: 8,
            fill: "surface-1",
            border: "border-weak",
            borderWidth: 1,
        },
        [ui.col({ w: "full", gap: 4 }, children)]
    );
}

function repoPrRow(env, view, pr, snap, currentSid) {
    const linkedSid = snap && snap.links && snap.links.byPr ? snap.links.byPr[pr.key] : null;
    const linkedSession = linkedSid ? env.Sessions.Get(linkedSid) : null;
    const isThisThread = Boolean(linkedSid && linkedSid === currentSid);
    const checks = pr.checks || { total: 0, passed: 0, failed: 0, pending: 0 };

    const badges = [];
    if (pr.reviewRequested) {
        badges.push(
            ui.text("Review", { size: 10, weight: "medium", lineHeight: 14, color: "status-warning", noWrap: true })
        );
    } else if (pr.isMine) {
        badges.push(
            ui.text("Yours", { size: 10, weight: "medium", lineHeight: 14, color: "text-faint", noWrap: true })
        );
    }
    if (checks.total > 0) {
        badges.push(
            ui.box({
                w: 6,
                h: 6,
                radius: 3,
                fill: checks.failed > 0 ? "status-danger" : checks.pending > 0 ? "status-warning" : "status-success",
            })
        );
    }

    const threadAction = linkedSid
        ? ui.row(
              {
                  key: `jump-thread-${pr.key}`,
                  px: 6,
                  py: 2,
                  radius: 4,
                  fill: isThisThread ? "accent-subtle" : "surface-2",
                  hover: "surface-hover",
                  hoverTransition: "instant",
                  help: linkedSession ? `Jump to AI thread: ${linkedSession.title || linkedSid}` : `Jump to AI thread`,
                  onPress: view.Handler(() => {
                      env.jumpToSession(linkedSid);
                  }),
              },
              [
                  ui.text(
                      isThisThread
                          ? "This thread"
                          : linkedSession && linkedSession.title
                            ? linkedSession.title.slice(0, 18)
                            : "Linked thread",
                      {
                          size: 10,
                          weight: "medium",
                          lineHeight: 14,
                          color: isThisThread ? "text-interactive" : "text-weak",
                          noWrap: true,
                      }
                  ),
              ]
          )
        : currentSid
          ? ui.row(
                {
                    key: `quick-link-${pr.key}`,
                    px: 6,
                    py: 2,
                    radius: 4,
                    fill: "surface-2",
                    hover: "surface-hover",
                    hoverTransition: "instant",
                    help: "Link this PR 1-to-1 to the current AI thread",
                    onPress: view.Handler(() => {
                        env.request("link", { sessionId: currentSid, prKey: pr.key });
                    }),
                },
                [
                    ui.text("Link", { size: 10, weight: "medium", lineHeight: 14, color: "text-weak", noWrap: true }),
                ]
            )
          : ui.spacer();

    return ui.row(
        {
            key: `repo-pr-${pr.key}`,
            w: "full",
            px: 8,
            py: 6,
            radius: 6,
            gap: 8,
            align: "center",
            hover: "surface-hover",
            press: "surface-press",
            hoverTransition: "instant",
            onPress: view.Handler(() => env.openPanelForPr(pr.key)),
        },
        [
            ui.icon(pr.status ? pr.status.icon : "pr-open", {
                size: 14,
                color: pr.status ? pr.status.color : "icon-base",
            }),
            ui.col({ grow: 1, minW: 0, gap: 2 }, [
                ui.row({ w: "full", gap: 5, align: "center" }, [
                    ui.text(`#${pr.number}`, {
                        size: 11,
                        weight: "semibold",
                        lineHeight: 14,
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
                    ui.text(pr.status ? pr.status.label : pr.state, {
                        size: 10,
                        lineHeight: 14,
                        color: pr.status ? pr.status.color : "text-faint",
                        noWrap: true,
                    }),
                    ...badges,
                    ui.spacer({ grow: 1 }),
                    threadAction,
                ]),
            ]),
        ]
    );
}

function render(env, view) {
    const snap = env.snapshot();
    const session = env.Sessions.Routed();
    const sid = (session && session.id) || "";
    const directory = (session && session.directory) || "";
    const repoCtx = directory && snap ? snap.repoByDir[directory] : null;
    const branchEntry = directory && snap ? snap.branchPrsByDir[directory] : null;
    const repoEntry = repoCtx && repoCtx.repoKey && snap ? snap.repoPrsByKey[repoCtx.repoKey] : null;
    const repoExpanded = env.isRepoSectionExpanded();

    const linkedKeys = sid && snap && snap.links && Array.isArray(snap.links.bySession[sid]) ? snap.links.bySession[sid] : [];
    const sessionPrs = env.resolveSessionPrs(snap, sid, directory);
    for (const key of linkedKeys) {
        const cached = snap && snap.links && snap.links.prCache ? snap.links.prCache[key] : null;
        const completed = Boolean(cached && (cached.state === "MERGED" || cached.state === "CLOSED"));
        if (completed) continue;
        const det = snap && snap.detailsByKey ? snap.detailsByKey[key] : null;
        if (!det || (!det.loading && !det.detail && !det.error)) {
            env.request("refresh-details", { prKey: key });
        }
    }
    const branchPrs = (branchEntry && branchEntry.prs) || [];
    const repoPrs = (repoEntry && repoEntry.prs) || [];
    const isLoading = Boolean((branchEntry && branchEntry.loading) || (repoEntry && repoEntry.loading));
    const errorMsg = (branchEntry && branchEntry.error) || (repoEntry && repoEntry.error) || null;

    const searchQuery = env.searchQuery();
    const activeFilter = env.repoFilter();
    const searchCacheKey = repoCtx && repoCtx.repoKey && searchQuery ? `${repoCtx.repoKey}::${searchQuery.toLowerCase()}` : null;
    const searchEntry = searchCacheKey && snap && snap.searchByKey ? snap.searchByKey[searchCacheKey] : null;

    const memoKey = [
        sid,
        snap ? snap.revision : 0,
        repoExpanded ? 1 : 0,
        activeFilter,
        searchQuery,
        env.searchEditor.Version(),
        env.uiRev(),
    ].join("|");

    return view.Memo("pr-popover-body", memoKey, () => {
        const sections = [];

        // Top bar
        sections.push(
            ui.row({ w: "full", align: "center", gap: 6 }, [
                ui.icon("github", { size: 15, color: "icon-base" }),
                ui.text(repoCtx && repoCtx.repo ? `${repoCtx.owner}/${repoCtx.repo}` : "Pull Requests", {
                    size: 13,
                    weight: "semibold",
                    lineHeight: 18,
                    color: "text-strong",
                    grow: 1,
                    minW: 0,
                    truncate: true,
                }),
                ui.row(
                    {
                        key: "pr-pop-refresh",
                        w: 24,
                        h: 24,
                        radius: 5,
                        align: "center",
                        justify: "center",
                        hover: "surface-hover",
                        press: "surface-press",
                        hoverTransition: "instant",
                        disabled: isLoading,
                        role: "button",
                        label: "Refresh PRs",
                        help: "Refresh PRs",
                        onPress: view.Handler(() => {
                            if (directory) {
                                env.request("refresh-session", { sessionId: sid, directory, force: true });
                                env.request("refresh-repo", { directory, force: true });
                            }
                        }),
                    },
                    [ui.icon("refresh", { size: 14, color: isLoading ? "icon-weaker" : "icon-weak" })]
                ),
            ])
        );

        if (errorMsg) {
            sections.push(
                ui.frame(
                    { w: "full", pad: 8, radius: 6, fill: "status-danger-bg", border: "status-danger", borderWidth: 1 },
                    [ui.text(errorMsg, { size: 11, lineHeight: 15, color: "status-danger-strong" })]
                )
            );
        }

        // All PRs linked to this thread (supports multiple PRs per session)
        if (sessionPrs.length > 0) {
            const detOf = (k) => (snap && snap.detailsByKey ? snap.detailsByKey[k] : null);
            if (sessionPrs.length === 1) {
                const p = sessionPrs[0];
                sections.push(linkedPrCard(env, view, p, sid, linkedKeys.includes(p.key), detOf(p.key)));
            } else {
                sections.push(
                    ui.text(`Linked to this thread (${sessionPrs.length})`, {
                        size: 11,
                        weight: "semibold",
                        lineHeight: 15,
                        color: "text-weak",
                    })
                );
                sections.push(
                    ui.col(
                        {
                            key: "linked-prs-scroll",
                            w: "full",
                            maxH: 260,
                            scrollY: true,
                            gap: 8,
                        },
                        sessionPrs.map((p) => linkedPrCard(env, view, p, sid, linkedKeys.includes(p.key), detOf(p.key)))
                    )
                );
            }
        } else if (!directory) {
            sections.push(
                ui.text("Open a session in a git repository to track pull requests.", {
                    size: 12,
                    lineHeight: 17,
                    color: "text-weak",
                })
            );
        } else if (branchEntry && branchEntry.loading) {
            sections.push(
                ui.text("Checking GitHub for pull requests…", {
                    size: 12,
                    lineHeight: 17,
                    color: "text-weak",
                })
            );
        } else {
            const branchLabel = repoCtx && repoCtx.branch ? ` on branch "${repoCtx.branch}"` : "";
            sections.push(
                ui.frame(
                    { w: "full", pad: 10, radius: 8, fill: "surface-1", border: "border-weak", borderWidth: 1 },
                    [
                        ui.col({ w: "full", gap: 4 }, [
                            ui.text(`No PR linked to this thread${branchLabel}.`, {
                                size: 12,
                                lineHeight: 17,
                                color: "text-weak",
                            }),
                            ui.text("Pick any PR below to link it 1-to-1 with this AI thread.", {
                                size: 11,
                                lineHeight: 15,
                                color: "text-faint",
                            }),
                        ]),
                    ]
                )
            );
        }

        // Extra branch PRs not already shown above
        const shownKeys = {};
        for (const p of sessionPrs) shownKeys[p.key] = true;
        const extraBranch = branchPrs.filter((p) => !shownKeys[p.key]);
        if (extraBranch.length > 0) {
            sections.push(
                ui.text("On this branch (not linked)", {
                    size: 11,
                    weight: "medium",
                    lineHeight: 15,
                    color: "text-faint",
                    pt: 4,
                })
            );
            for (const p of extraBranch) {
                sections.push(repoPrRow(env, view, p, snap, sid));
            }
        }

        // Collapsible Repo / My PRs section
        if (repoCtx && repoCtx.repoKey) {
            sections.push(ui.divider({ my: 4 }));
            sections.push(
                ui.row(
                    {
                        key: "toggle-repo-prs",
                        w: "full",
                        px: 4,
                        py: 4,
                        radius: 5,
                        align: "center",
                        gap: 6,
                        hover: "surface-hover",
                        hoverTransition: "instant",
                        onPress: view.Handler(() => env.toggleRepoSection()),
                    },
                    [
                        ui.text(repoExpanded ? "▾" : "▸", { size: 11, color: "text-weak", noWrap: true }),
                        ui.text(`Repo & My PRs (${repoPrs.length})`, {
                            size: 12,
                            weight: "semibold",
                            lineHeight: 16,
                            color: "text-base",
                            grow: 1,
                        }),
                        repoEntry && repoEntry.loading
                            ? ui.text("Loading…", { size: 11, color: "text-faint", noWrap: true })
                            : ui.spacer(),
                    ]
                )
            );

            if (repoExpanded) {
                // Search bar (instant local filter + debounced GitHub search across all PRs)
                sections.push(
                    ui.field({
                        key: "pr-search-field",
                        editor: env.searchEditor,
                        placeholder: "Search PRs (#number, title, author, branch)…",
                        icon: "search",
                        clearable: Boolean(searchQuery),
                        size: "small",
                        w: "full",
                        onSubmit: view.Handler(() => env.triggerSearch(true)),
                    })
                );

                // Quick filter chips
                const filterChip = (id, label) => {
                    const active = activeFilter === id;
                    return ui.row(
                        {
                            key: `pr-filter-${id}`,
                            px: 8,
                            py: 3,
                            radius: 5,
                            fill: active ? "accent-subtle" : "surface-1",
                            hover: "surface-hover",
                            hoverTransition: "instant",
                            onPress: view.Handler(() => env.setRepoFilter(id)),
                        },
                        [
                            ui.text(label, {
                                size: 11,
                                weight: active ? "semibold" : "medium",
                                lineHeight: 14,
                                color: active ? "text-interactive" : "text-weak",
                                noWrap: true,
                            }),
                        ]
                    );
                };

                sections.push(
                    ui.row({ w: "full", gap: 6, align: "center" }, [
                        filterChip("all", "All"),
                        filterChip("mine", "Mine"),
                        filterChip("review", "Needs Review"),
                        ui.spacer({ grow: 1 }),
                        searchEntry && searchEntry.loading
                            ? ui.text("Searching…", { size: 10, color: "text-faint", noWrap: true })
                            : ui.spacer(),
                    ])
                );

                // Merge local matches with GitHub search results when a query is active
                let displayedPrs = repoPrs;
                if (searchQuery) {
                    const needle = searchQuery.toLowerCase().replace(/^#/, "");
                    const localMatches = repoPrs.filter((p) => {
                        const hay = [
                            String(p.number),
                            p.title || "",
                            p.author || "",
                            p.headRefName || "",
                            (p.status && p.status.label) || "",
                        ]
                            .join(" ")
                            .toLowerCase();
                        return hay.includes(needle);
                    });
                    const remoteMatches = (searchEntry && searchEntry.prs) || [];
                    const seen = {};
                    displayedPrs = [];
                    for (const p of [...localMatches, ...remoteMatches]) {
                        if (!seen[p.key]) {
                            seen[p.key] = true;
                            displayedPrs.push(p);
                        }
                    }
                }

                if (activeFilter === "mine") {
                    displayedPrs = displayedPrs.filter((p) => p.isMine);
                } else if (activeFilter === "review") {
                    displayedPrs = displayedPrs.filter(
                        (p) => p.reviewRequested || (p.status && p.status.kind === "needs_review")
                    );
                }

                if (searchEntry && searchEntry.error) {
                    sections.push(
                        ui.text(searchEntry.error, {
                            size: 11,
                            lineHeight: 15,
                            color: "status-danger",
                            px: 4,
                        })
                    );
                }

                if (displayedPrs.length === 0 && !(repoEntry && repoEntry.loading) && !(searchEntry && searchEntry.loading)) {
                    sections.push(
                        ui.text(
                            searchQuery
                                ? `No PRs matching "${searchQuery}".`
                                : activeFilter === "mine"
                                  ? "No open PRs authored by you."
                                  : activeFilter === "review"
                                    ? "No PRs waiting for review."
                                    : "No open PRs in this repository.",
                            {
                                size: 12,
                                lineHeight: 16,
                                color: "text-faint",
                                px: 6,
                            }
                        )
                    );
                } else {
                    sections.push(
                        ui.col(
                            {
                                key: "repo-prs-scroll",
                                w: "full",
                                maxH: 240,
                                scrollY: true,
                                gap: 2,
                            },
                            displayedPrs.map((p) => repoPrRow(env, view, p, snap, sid))
                        )
                    );
                }
            }
        }

        return ui.frame(
            {
                w: "full",
                pad: 12,
                radius: 10,
                fill: "bg-base",
                border: "border-base",
                borderWidth: 1,
                shadow: "floating",
            },
            [ui.col({ w: "full", gap: 8 }, sections)]
        );
    });
}

module.exports = { render };