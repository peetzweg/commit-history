import { createContext, type ReactNode, useContext } from "react";
import {
	type ChartMode,
	CommitChart,
	chartCaption,
	chartTitle,
} from "#/components/CommitChart";
import { COMPLETE_SHARE, type GithubHistory } from "#/lib/github-history";

/**
 * The site-wide aggregate for MDX posts. The post route loads it (posts with
 * `dataset: github-activity` in frontmatter) and provides it here, so a post body can drop in
 * `<GithubActivityChart metric="private" />` without fetching anything itself.
 */
const GithubHistoryContext = createContext<GithubHistory | null>(null);

export function GithubHistoryProvider({
	history,
	children,
}: {
	history: GithubHistory | null;
	children: ReactNode;
}) {
	return (
		<GithubHistoryContext.Provider value={history}>
			{children}
		</GithubHistoryContext.Provider>
	);
}

function monthName(date: string, month: "long" | "short" = "long") {
	return new Date(date).toLocaleDateString("en-US", {
		month,
		year: "numeric",
		timeZone: "UTC",
	});
}

/** The aggregate curve for one metric, framed like the chart on /-/github. */
export function GithubActivityChart({
	metric = "total",
	title,
	freshness = false,
}: {
	metric?: ChartMode;
	title?: string;
	/** Show the "how current is this?" panel under the chart. */
	freshness?: boolean;
}) {
	const history = useContext(GithubHistoryContext);
	if (!history || history.points.length === 0) return null;
	return (
		<figure className="not-prose my-8">
			<div className="-mx-4 pt-5 pb-1.5 sm:mx-0 sm:rounded-xl sm:border sm:border-border sm:p-4">
				<CommitChart
					points={history.points}
					mode={metric}
					title={title ?? chartTitle(metric)}
				/>
			</div>
			<figcaption className="mt-2 text-xs text-muted-foreground">
				{chartCaption(metric)} across{" "}
				{history.trackedUsers.toLocaleString("en-US")} developers tracked by
				Commit History, through{" "}
				{history.completeThrough ? monthName(history.completeThrough) : "—"}.
			</figcaption>
			{freshness && <DataFreshness history={history} />}
		</figure>
	);
}

/**
 * How up to date the aggregate is. Recent months are only final for developers we've re-read
 * since the month closed, so each one gets a bar; the charts stop before the first month under
 * COMPLETE_SHARE.
 */
export function DataFreshness({ history }: { history: GithubHistory }) {
	if (!history.completeThrough) return null;
	const threshold = Math.round(COMPLETE_SHARE * 100);
	return (
		<div className="not-prose mt-4 rounded-xl border border-border p-4 text-xs text-muted-foreground">
			<p>
				<span className="font-medium text-foreground">
					How current is this?
				</span>{" "}
				Complete through {monthName(history.completeThrough)}. Snapshot of{" "}
				<time dateTime={history.snapshotAt}>
					{new Date(history.snapshotAt).toLocaleDateString("en-US", {
						month: "long",
						day: "numeric",
						year: "numeric",
						timeZone: "UTC",
					})}
				</time>
				.
			</p>
			<ul className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
				{history.coverage.map((c) => {
					const pct = Math.floor(c.share * 1000) / 10;
					const complete = c.share >= COMPLETE_SHARE;
					return (
						<li key={c.month}>
							<div className="flex justify-between tabular-nums">
								<span className={complete ? "text-foreground" : undefined}>
									{monthName(c.month, "short")}
								</span>
								<span>{pct}%</span>
							</div>
							<div
								className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted"
								role="progressbar"
								aria-label={`${monthName(c.month)}: ${pct}% of developers up to date`}
								aria-valuenow={pct}
								aria-valuemin={0}
								aria-valuemax={100}
							>
								<div
									className={`h-full rounded-full ${complete ? "bg-primary" : "bg-muted-foreground/40"}`}
									style={{ width: `${pct}%` }}
								/>
							</div>
						</li>
					);
				})}
			</ul>
			<p className="mt-3">
				Share of developers (with an account by then) whose numbers for that
				month are final. Newer months fill in as profiles are re-read from
				GitHub. The charts run up to the last month where every month so far is
				at {threshold}% or more.
			</p>
		</div>
	);
}
