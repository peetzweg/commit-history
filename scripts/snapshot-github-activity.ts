/**
 * Writes src/content/data/github-activity.json: the site-wide monthly totals behind /-/github and
 * the "GitHub activity over time" post, plus, per month, how many tracked users have final
 * numbers for it out of those whose account existed by then (the freshness panel and the cut-off
 * for the charts).
 *
 * One read-only pass over monthly_commits (~60-100s on prod, a few seconds on dev). Suspended
 * users are excluded: forged single-month spikes can be worth millions.
 *
 *   node --env-file=.env.new ./node_modules/tsx/dist/cli.mjs scripts/snapshot-github-activity.ts
 *
 * Swap `.env.new` for `.env` to snapshot production (read-only, but it is a full table scan on a
 * 2-core box: run it off-peak and never around the 03:00 UTC backup). `--out <path>` writes
 * elsewhere.
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import {
	buildGithubActivitySnapshot,
	type CreatedCount,
	LEGACY_SETTLED_BEFORE,
	type MonthRow,
} from "#/lib/github-activity-snapshot";

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("DATABASE_URL is required.");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outFlag = process.argv.indexOf("--out");
const out =
	outFlag > -1
		? process.argv[outFlag + 1]
		: join(root, "src/content/data/github-activity.json");

const sql = postgres(DATABASE_URL, { prepare: false, max: 1 });

interface Row {
	month: string;
	commits: number;
	restricted: number;
	issues: number;
	pull_requests: number;
	reviews: number;
	repos: number;
	final_users: number;
}

try {
	const startedAt = Date.now();
	const generatedAt = new Date();
	// Repeatable read: the user count, creation histogram and sums all see one database state.
	const { rows, created, trackedUsers } = await sql.begin(
		"isolation level repeatable read read only",
		async (tx) => {
			await tx`set local statement_timeout = '15min'`;
			await tx`set local work_mem = '64MB'`;
			const [{ count }] = await tx<{ count: number }[]>`
				select count(*)::int as count from entities
				where kind = 'user' and suspended_at is null and built_at is not null`;
			const created = await tx<CreatedCount[]>`
				select (date_trunc('month', created_at at time zone 'UTC'))::date::text as month,
					count(*)::int as users
				from entities
				where kind = 'user' and suspended_at is null and built_at is not null
				group by 1`;
			// Final = read after the month closed, in UTC (month is a bare date, so the boundary must
			// be pinned or it moves with the session time zone). Legacy rows without fetched_at are
			// settled only for months before LEGACY_SETTLED_BEFORE.
			const rows = await tx<Row[]>`
				select m.month::text as month,
					sum(m.commits)::float8 as commits,
					sum(m.restricted)::float8 as restricted,
					sum(m.issues)::float8 as issues,
					sum(m.pull_requests)::float8 as pull_requests,
					sum(m.reviews)::float8 as reviews,
					sum(m.repos)::float8 as repos,
					count(*) filter (where
						m.fetched_at >= ((m.month + interval '1 month') at time zone 'UTC')
						or (m.fetched_at is null and m.month < ${LEGACY_SETTLED_BEFORE}::date)
					)::int as final_users
				from monthly_commits m
				join entities e on e.id = m.entity_id
				where e.kind = 'user' and e.suspended_at is null and e.built_at is not null
					and m.month < date_trunc('month', ${generatedAt}::timestamptz at time zone 'UTC')::date
				group by m.month`;
			return { rows, created, trackedUsers: count };
		},
	);

	const months: MonthRow[] = rows.map((r) => ({
		date: r.month,
		commits: r.commits,
		restricted: r.restricted,
		issues: r.issues,
		pullRequests: r.pull_requests,
		reviews: r.reviews,
		repos: r.repos,
		finalUsers: r.final_users,
	}));

	const snapshot = buildGithubActivitySnapshot({
		generatedAt,
		trackedUsers,
		months,
		created,
	});
	writeFileSync(out, `${JSON.stringify(snapshot, null, "\t")}\n`);
	console.log(
		`snapshot-github-activity done status=ok months=${months.length} tracked_users=${trackedUsers} duration_ms=${Date.now() - startedAt} out=${out}`,
	);
} finally {
	await sql.end({ timeout: 5 }).catch(() => {});
}
