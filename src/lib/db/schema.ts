import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	boolean,
	date,
	index,
	integer,
	pgTable,
	primaryKey,
	serial,
	text,
	timestamp,
	uniqueIndex,
} from "drizzle-orm/pg-core";

/**
 * A tracked entity — currently a GitHub user; `kind` leaves room for orgs/repos later.
 * `id` is namespaced so the same login can't collide across kinds: e.g. "user:torvalds".
 */
export const entities = pgTable(
	"entities",
	{
		id: text("id").primaryKey(),
		kind: text("kind").notNull(), // 'user' | 'org' | 'repo'
		login: text("login").notNull(),
		name: text("name"),
		avatarUrl: text("avatar_url"),
		htmlUrl: text("html_url"),
		createdAt: timestamp("created_at", { withTimezone: true }), // defines the window start
		totalCommits: integer("total_commits").notNull().default(0), // public commits
		totalRestricted: integer("total_restricted").notNull().default(0), // private contributions
		// Additional public contribution-type lifetime totals. Nullable so null = "not yet backfilled
		// with the new types" (drives the backfill script's default mode), distinct from a real 0 —
		// same rationale as the profile-metadata columns below.
		totalIssues: integer("total_issues"), // public issues opened
		totalPullRequests: integer("total_pull_requests"), // public PRs opened
		totalReviews: integer("total_reviews"), // public PR reviews
		totalRepos: integer("total_repos"), // public repositories created
		// Profile metadata — mutable, refreshed on the trailing-refresh path (see cache.ts). All
		// nullable so an unknown value (older row, fetch failure) stays distinguishable from a real 0.
		followers: integer("followers"),
		following: integer("following"),
		publicRepos: integer("public_repos"),
		bio: text("bio"),
		company: text("company"),
		location: text("location"),
		websiteUrl: text("website_url"),
		twitterUsername: text("twitter_username"),
		// Org-only metadata (null on user rows — same "unknown vs not applicable" convention).
		isVerified: boolean("is_verified"), // org domain-verified badge
		githubNodeId: text("github_node_id"), // immutable GraphQL identity for users and organizations
		memberCount: integer("member_count"), // membersWithRole.totalCount (includes private members) — display only
		lastFetched: timestamp("last_fetched", { withTimezone: true }), // staleness / trailing refresh; also "profile last updated"
		builtAt: timestamp("built_at", { withTimezone: true }), // initial build completed; null = months still being fetched incrementally
		// Org-only: when this org's membership was last re-read from `membersWithRole`. The org refresh
		// worker re-enumerates monthly off this, which is how a member who joined (or made their
		// membership public) after the initial build ever gets discovered — see #150.
		//
		// Deliberately NOT `lastFetched`: that column is bumped by any profile-only refresh
		// (scripts/refresh.ts, the org-cache staleness path), which would mark the membership current
		// when it was never re-read. Same trap #151 hit reusing it as a month-freshness gate.
		membersEnumeratedAt: timestamp("members_enumerated_at", {
			withTimezone: true,
		}),
		// Moderation: null = active. When set, the entity is hidden from the leaderboard and
		// "recently looked up" (still directly viewable, with an under-review notice) until cleared.
		suspendedAt: timestamp("suspended_at", { withTimezone: true }),
		suspendedReason: text("suspended_reason"), // internal note — never shown publicly
		// GitHub no longer resolves this login (GraphQL NOT_FOUND / REST 404) — deleted, renamed, or
		// blocked. Deliberately NOT moderation: the contributions we already stored were real, so the
		// entity stays ranked and viewable (with a notice). It only drops out of the monthly refresh
		// cohort, so a dead login can't burn a request and fail the scheduled task every pass.
		// Cleared automatically the next time the login resolves.
		unreachableAt: timestamp("unreachable_at", { withTimezone: true }),
	},
	(t) => [
		// User-only by design: organization identity migration is a separate concern, and org rows
		// keyed by an old login must not make this user-safety migration undeployable.
		uniqueIndex("entities_user_github_node_id_idx")
			.on(t.githubNodeId)
			.where(sql`${t.kind} = 'user' AND ${t.githubNodeId} IS NOT NULL`),
		// Every profile request resolves its login case-insensitively (`findByLogin`, the identity
		// upsert). Without this, each one sequentially scanned the whole table, and at ~360k rows that
		// saturated the database CPU and took the site down on 2026-12-12.
		index("entities_kind_lower_login_idx").on(t.kind, sql`lower(${t.login})`),
		// Leaderboard rank: each profile view counts the ranked users ahead of it once per metric.
		// Partial on the `activeRankedUser()` population so those counts are index-only scans over a
		// few MB instead of reads of the whole table. DESC NULLS LAST matches `metricOrder`, so the
		// boards can walk the same indexes.
		...(
			[
				["public", t.totalCommits],
				["prs", t.totalPullRequests],
				["issues", t.totalIssues],
				["reviews", t.totalReviews],
				["repos", t.totalRepos],
				["private", t.totalRestricted],
				["followers", t.followers],
			] as const
		).map(([metric, column]) =>
			index(`entities_rank_${metric}_idx`)
				.on(column.desc().nullsLast())
				.where(rankedUserPredicate(t)),
		),
		// "total" ranks by `metricTotalExpr()` (leaderboard-rank.ts); the expression must stay
		// identical to it or Postgres won't match the index. The six columns ride along so the rank
		// count is index-only: without them Postgres reads the table for every row it counts.
		index("entities_rank_total_idx")
			.on(
				sql`(${t.totalCommits} + coalesce(${t.totalIssues}, 0) + coalesce(${t.totalPullRequests}, 0) + coalesce(${t.totalReviews}, 0) + coalesce(${t.totalRepos}, 0) + ${t.totalRestricted}) DESC`,
				t.totalCommits,
				t.totalIssues,
				t.totalPullRequests,
				t.totalReviews,
				t.totalRepos,
				t.totalRestricted,
			)
			.where(rankedUserPredicate(t)),
	],
);

/** `activeRankedUser()` (leaderboard-rank.ts) as a partial-index predicate. Keep them in step. */
function rankedUserPredicate(t: {
	kind: AnyPgColumn;
	suspendedAt: AnyPgColumn;
	builtAt: AnyPgColumn;
}) {
	return sql`${t.kind} = 'user' AND ${t.suspendedAt} IS NULL AND ${t.builtAt} IS NOT NULL`;
}

/**
 * Per-month commit counts. GitHub's numbers for a past month are settled, but a *stored* row for
 * one is only final if it was read after the month closed — see `fetchedAt`.
 */
export const monthlyCommits = pgTable(
	"monthly_commits",
	{
		entityId: text("entity_id")
			.notNull()
			.references(() => entities.id),
		month: date("month").notNull(), // YYYY-MM-01
		commits: integer("commits").notNull(), // public commits
		restricted: integer("restricted").notNull().default(0), // private contributions
		// Additional public contribution types for the month. Default 0 (a fresh migration leaves
		// historical rows at 0 until the backfill script or a full rebuild fills real values).
		issues: integer("issues").notNull().default(0), // public issues opened
		pullRequests: integer("pull_requests").notNull().default(0), // public PRs opened
		reviews: integer("reviews").notNull().default(0), // public PR reviews
		repos: integer("repos").notNull().default(0), // public repositories created
		// When these counts were read from GitHub. The row is only trustworthy as a *final* month
		// if this is at/after the month's end — before the in-progress month was excluded from
		// monthlyWindows (a44f442, 2026-07-01) a lookup mid-month stored a few days of data under
		// the month's label, and "a row exists" then wrongly looked like "the month is done".
		// Null = written before this column existed, i.e. provenance unknown; the monthly refresh
		// treats that as incomplete and re-fetches. Never gate on row existence alone.
		fetchedAt: timestamp("fetched_at", { withTimezone: true }),
	},
	(t) => [primaryKey({ columns: [t.entityId, t.month] })],
);

/**
 * Month-to-date counts for the in-progress month: one `contributionsCollection(from: 1st, to: now)`
 * read per row, at most one row per entity per UTC day (a later read that day overwrites it), so
 * the rows double as a daily history.
 *
 * Display-only and deliberately separate from `monthly_commits`: a partial month stored there
 * flattened charts, skewed totals and passed for a completed month (a44f442). Nothing here may
 * ever feed totals, rankings or the monthly refresh.
 */
export const monthToDateSnapshots = pgTable(
	"month_to_date_snapshots",
	{
		entityId: text("entity_id")
			.notNull()
			.references(() => entities.id),
		day: date("day").notNull(), // UTC day of the read, YYYY-MM-DD
		month: date("month").notNull(), // YYYY-MM-01 the counts cover, from the 1st up to fetched_at
		commits: integer("commits").notNull(),
		restricted: integer("restricted").notNull(),
		issues: integer("issues").notNull(),
		pullRequests: integer("pull_requests").notNull(),
		reviews: integer("reviews").notNull(),
		repos: integer("repos").notNull(),
		fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.entityId, t.day] }),
		// The daily cohort's "fresh in the last 12 h" check and the lookup read both want the
		// newest row per entity.
		index("month_to_date_snapshots_entity_fetched_idx").on(
			t.entityId,
			t.fetchedAt,
		),
	],
);

/**
 * Org membership + each member's lifetime contributions *to that org* (org-scoped
 * `contributionsCollection(organizationID: …)` sums — a different number from the member's
 * global totals on `entities`). Summed per org these produce the org row's entity totals;
 * per-row they power the future within-org member leaderboard.
 */
export const orgMembers = pgTable(
	"org_members",
	{
		orgId: text("org_id")
			.notNull()
			.references(() => entities.id), // 'org:<login>'
		memberId: text("member_id")
			.notNull()
			.references(() => entities.id), // 'user:<login>'
		role: text("role"), // 'MEMBER' | 'ADMIN' (membersWithRole edge role)
		source: text("source").notNull().default("public_member"), // 'public_member' | 'tracked_attribution'
		commits: integer("commits").notNull().default(0),
		pullRequests: integer("pull_requests").notNull().default(0),
		reviews: integer("reviews").notNull().default(0),
		issues: integer("issues").notNull().default(0),
		// null = member enumerated but contributions not yet fetched — the org build's resume marker.
		lastFetched: timestamp("last_fetched", { withTimezone: true }),
	},
	(t) => [
		primaryKey({ columns: [t.orgId, t.memberId] }),
		// Reverse lookup: "which orgs did this user contribute to" on personal profiles.
		index("org_members_member_idx").on(t.memberId),
	],
);

/**
 * The latest complete snapshot of a tracked profile's public GitHub `following` network.
 * A refresh request is separate from `enumeratedAt`: readers keep serving the last complete
 * snapshot while a replacement is being fetched, and a failed partial enumeration never erases it.
 */
export const profileNetworks = pgTable("profile_networks", {
	ownerId: text("owner_id")
		.primaryKey()
		.references(() => entities.id),
	enumeratedAt: timestamp("enumerated_at", { withTimezone: true }),
	refreshRequestedAt: timestamp("refresh_requested_at", { withTimezone: true }),
	// Non-null while the worker is submitting this snapshot's user histories in bounded batches.
	// Empty string is the starting cursor; a null cursor means all requests were submitted.
	backfillCursor: text("backfill_cursor"),
	lastError: text("last_error"),
});

/**
 * Public identities returned by GitHub's `GET /users/{login}/following` endpoint. `kind` keeps
 * people and organizations distinguishable even before either has a tracked entity row. Personal
 * leaderboards and profile ingestion only consume `user` members. Members are keyed by immutable
 * GitHub node id rather than login so renames and recycled logins cannot move a relationship to
 * the wrong entity.
 */
export const profileNetworkMembers = pgTable(
	"profile_network_members",
	{
		ownerId: text("owner_id")
			.notNull()
			.references(() => entities.id),
		memberGithubNodeId: text("member_github_node_id").notNull(),
		login: text("login").notNull(),
		// Fail closed during rolling deploys: an older writer that omits `kind` must never enqueue
		// an organization as a person. Current writers always provide the explicit GitHub kind.
		kind: text("kind").notNull().default("org"), // 'user' | 'org'
		avatarUrl: text("avatar_url"),
		htmlUrl: text("html_url"),
		// A followed identity can disappear before its background ingestion starts. Recording that
		// terminal outcome keeps the public progress indicator from polling forever.
		unavailableAt: timestamp("unavailable_at", { withTimezone: true }),
	},
	(t) => [
		primaryKey({ columns: [t.ownerId, t.memberGithubNodeId] }),
		index("profile_network_members_node_idx").on(t.memberGithubNodeId),
	],
);

/**
 * A small, deduplicated recency list — this is product UI state, not an analytics event log.
 * The writer caps it at 64 rows; the indexes make the homepage read a short ordered scan.
 */
export const lookups = pgTable(
	"lookups",
	{
		id: serial("id").primaryKey(),
		entityId: text("entity_id")
			.notNull()
			.references(() => entities.id),
		searchedAt: timestamp("searched_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(t) => [
		uniqueIndex("lookups_entity_id_idx").on(t.entityId),
		index("lookups_searched_at_idx").on(t.searchedAt),
	],
);
