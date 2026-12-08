// Layer 1: Compact PR status button in the session header (`session.header` slot).
// Reflects the linked PR's status (Open, Draft, Merged, Closed, Needs Review, Needs Action,
// Checks Failed, Approved) and toggles the quick PR popover anchored to `pr-tracker-btn`.

const ui = require("@opencode/ui");

function header(env, view, props) {
    const snap = env.snapshot();
    const sid = props.sessionId || (env.Sessions.Routed() && env.Sessions.Routed().id) || "";
    const session = sid ? env.Sessions.Get(sid) : null;
    const directory = (session && session.directory) || "";
    const open = env.Popover.IsOpen("pr-popover");

    const prs = env.resolveSessionPrs(snap, sid, directory);
    // Pick the most urgent PR for the header indicator (needs_action / checks_failed > needs_review > first)
    const urgency = (p) => {
        const k = p && p.status ? p.status.kind : "";
        if (k === "needs_action" || k === "checks_failed") return 3;
        if (k === "needs_review") return 2;
        if (k === "open" || k === "approved") return 1;
        return 0;
    };
    const pr = prs.length > 0 ? prs.reduce((best, cur) => (urgency(cur) > urgency(best) ? cur : best), prs[0]) : null;
    const extraCount = prs.length > 1 ? prs.length - 1 : 0;
    const branchInfo = directory && snap ? snap.branchPrsByDir[directory] : null;
    const loading = Boolean(branchInfo && branchInfo.loading && !pr);

    const status = pr && pr.status ? pr.status : null;
    const iconName = status ? status.icon : "pr-open";
    const iconColor = status ? status.color : "icon-weak";
    const checks = pr && pr.checks ? pr.checks : null;

    const memoKey = [
        sid,
        snap ? snap.revision : 0,
        open ? 1 : 0,
        prs.length,
        pr ? `${pr.key}:${status ? status.kind : ""}:${checks ? `${checks.passed}/${checks.failed}/${checks.pending}` : ""}` : "none",
        loading ? 1 : 0,
    ].join("|");

    return view.Memo("pr-header", memoKey, () => {
        const children = [
            ui.icon(iconName, { size: 15, color: iconColor }),
        ];

        if (pr) {
            children.push(
                ui.text(extraCount > 0 ? `#${pr.number} +${extraCount}` : `#${pr.number}`, {
                    size: 12,
                    weight: "medium",
                    lineHeight: 16,
                    color: "text-chrome",
                    tabular: true,
                    noWrap: true,
                })
            );
            if (status && (status.kind === "needs_action" || status.kind === "checks_failed" || status.kind === "needs_review")) {
                children.push(
                    ui.box({
                        w: 6,
                        h: 6,
                        radius: 3,
                        fill: status.color,
                    })
                );
            } else if (checks && checks.total > 0) {
                const reqFailed = typeof checks.requiredFailed === "number" ? checks.requiredFailed : checks.failed;
                const dotColor =
                    reqFailed > 0
                        ? "status-danger"
                        : checks.pending > 0 || checks.failed > 0
                          ? "status-warning"
                          : "status-success";
                children.push(
                    ui.box({
                        w: 6,
                        h: 6,
                        radius: 3,
                        fill: dotColor,
                    })
                );
            }
        } else {
            children.push(
                ui.text(loading ? "PR…" : "PR", {
                    size: 12,
                    weight: "regular",
                    lineHeight: 16,
                    color: "text-faint",
                    noWrap: true,
                })
            );
        }

        const tooltip = pr
            ? extraCount > 0
                ? `${prs.length} linked PRs — #${pr.number} ${pr.title} (${status ? status.label : pr.state})`
                : `#${pr.number} ${pr.title} (${status ? status.label : pr.state})`
            : "Pull Requests";

        return ui.row({}, [
            ui.row(
                {
                    key: "pr-tracker-btn",
                    h: 26,
                    px: 8,
                    gap: 5,
                    radius: 6,
                    align: "center",
                    hover: "surface-hover",
                    press: "surface-press",
                    hoverTransition: "instant",
                    fill: open ? "surface-press" : null,
                    role: "button",
                    label: tooltip,
                    help: tooltip,
                    onPress: () => {
                        if (sid && directory) {
                            env.request("refresh-session", { sessionId: sid, directory });
                        }
                        env.Popover.Toggle({
                            id: "pr-popover",
                            anchorKey: "pr-tracker-btn",
                            side: "bottom",
                            align: "end",
                            gap: 4,
                        });
                    },
                },
                children
            ),
        ]);
    });
}

module.exports = { header };