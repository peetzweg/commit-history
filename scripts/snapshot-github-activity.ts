/**
 * Writes src/content/data/github-activity.json: the site-wide monthly totals behind /-/github and
 * the "GitHub activity over time" post, plus how many tracked users have final numbers for each
 * recent month (the freshness indicator under the charts).
 *
 * One read-only pass over monthly_commits (~100s on prod, a few seconds on dev). Grouping sets let
 * the same scan produce both the per-month sums and each user's newest final month. Suspended
 * users are excluded: today's suspensions were forged single-month spikes worth millions.
 *
 *   node --env-file=.env.new ./node_modules/tsx/dist/cli.mjs scripts/snapshot-github-activity.ts
 *
 * Swap `.env.new` for `.env` to snapshot production (read-only, but it is a full table scan on a
 * 2-core box: run it off-peak). Pass `--out <path>` to write elsewhere.
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import {
	buildGithubActivitySnapshot,
	type FinalThroughCount,
} from "#/lib/github-activity-snapshot";
import type { GithubMonth } from "#/lib/github-history";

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
	kind: "month" | "final";
	month: string | null;
	commits: number;
	restricted: number;
	issues: number;
	pull_requests: number;
	reviews: number;
	repos: number;
	users: number;
}

try {
	const startedAt = Date.now();
	const generatedAt = new Date();
	const { rows, trackedUsers } = await sql.begin("read only", async (tx) => {
		await tx`set local statement_timeout = '15min'`;
		await tx`set local work_mem = '64MB'`;
		const [{ count }] = await tx<{ count: number }[]>`
			select count(*)::int as count from entities
			where kind = 'user' and suspended_at is null and built_at is not null`;
		const rows = await tx<Row[]>`
			with g as (
				select m.month, m.entity_id,
					sum(m.commits)::float8 as commits,
					sum(m.restricted)::float8 as restricted,
					sum(m.issues)::float8 as issues,
					sum(m.pull_requests)::float8 as pull_requests,
					sum(m.reviews)::float8 as reviews,
					sum(m.repos)::float8 as repos,
					max(m.month) filter (where m.fetched_at >= m.month + interval '1 month') as latest_final
				from monthly_commits m
				join entities e on e.id = m.entity_id
				where e.kind = 'user' and e.suspended_at is null and e.built_at is not null
					and m.month < date_trunc('month', ${generatedAt}::timestamptz at time zone 'UTC')::date
				group by grouping sets ((m.month), (m.entity_id))
			)
			select 'month' as kind, month::text as month, commits, restricted, issues,
				pull_requests, reviews, repos, 0 as users
			from g where month is not null
			union all
			select 'final', latest_final::text, 0, 0, 0, 0, 0, 0, count(*)::int
			from g where entity_id is not null group by latest_final`;
		return { rows, trackedUsers: count };
	});

	const months: GithubMonth[] = rows
		.filter((r) => r.kind === "month" && r.month)
		.map((r) => ({
			date: r.month as string,
			commits: r.commits,
			restricted: r.restricted,
			issues: r.issues,
			pullRequests: r.pull_requests,
			reviews: r.reviews,
			repos: r.repos,
		}));
	const finalThrough: FinalThroughCount[] = rows
		.filter((r) => r.kind === "final")
		.map((r) => ({ latestFinal: r.month, users: r.users }));

	const snapshot = buildGithubActivitySnapshot({
		generatedAt,
		trackedUsers,
		months,
		finalThrough,
	});
	writeFileSync(out, `${JSON.stringify(snapshot, null, "\t")}\n`);
	console.log(
		`snapshot-github-activity done status=ok months=${months.length} tracked_users=${trackedUsers} duration_ms=${Date.now() - startedAt} out=${out}`,
	);
} finally {
	await sql.end({ timeout: 5 }).catch(() => {});
}
