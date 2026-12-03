import { createFileRoute } from "@tanstack/react-router";
import { type ChartMode, metricDelta } from "#/components/CommitChart";
import { lookupUsers } from "#/lib/commit-history";
import { METRIC_NOUN, METRIC_TOTAL } from "#/lib/metrics";
import {
	developerCard,
	OG_CACHE_CONTROL,
	OG_FALLBACK_LOCATION,
	orgCard,
	renderPng,
} from "#/lib/og-card";
import { orgRankFor, resolveOrg } from "#/lib/org";

/**
 * Dynamic Open Graph card for a developer or an organization:
 *   /og/user/<login>   → avatar, name, overall + public-commits rank
 *   /og/org/<login>    → avatar, name, place on the organization leaderboard
 *
 * A pure server route (`server.handlers.GET`) that renders a 1200×630 PNG with satori + resvg
 * (see lib/og-card). Referenced from the `og:image` of the /$user route's head(). Cached at the
 * Cloudflare edge (see OG_CACHE_CONTROL) so crawler traffic doesn't re-render the card.
 *
 * For a not-yet-built / errored / unknown login there is no card to draw, so we redirect to the
 * static site card — with a short cache, because "building" is a transient state that resolves
 * into a real card within seconds.
 */

/** Fetch an avatar and inline it as a data URL for satori. Best-effort — null on any failure. */
async function fetchAvatar(
	url: string | null,
	size = 400,
): Promise<string | null> {
	if (!url) return null;
	try {
		// GitHub avatars honour `s=` for a right-sized fetch (the card renders it at 200px).
		const sep = url.includes("?") ? "&" : "?";
		const res = await fetch(`${url}${sep}s=${size}`);
		if (!res.ok) return null;
		const mime = res.headers.get("content-type") ?? "image/png";
		const base64 = Buffer.from(await res.arrayBuffer()).toString("base64");
		return `data:${mime};base64,${base64}`;
	} catch {
		return null;
	}
}

const PNG_HEADERS = {
	"content-type": "image/png",
	// Share-card image, not a page — keep it (and its ?metric= variants) out of the search
	// index so it never competes with the /$user profile page.
	"x-robots-tag": "noindex",
	"cache-control": OG_CACHE_CONTROL,
};

/** No card to draw (building / errored / unknown) → the static site card, cached briefly. */
function fallback(): Response {
	return new Response(null, {
		status: 302,
		headers: {
			location: OG_FALLBACK_LOCATION,
			"x-robots-tag": "noindex",
			"cache-control": "public, max-age=60",
		},
	});
}

export const Route = createFileRoute("/og/$kind/$login")({
	server: {
		handlers: {
			GET: async ({ request, params }) => {
				const { kind, login } = params;
				try {
					if (kind === "org") {
						const { org, members } = await resolveOrg(login);
						if (!org) return fallback();
						const [place, avatarDataUrl, memberAvatarDataUrls] =
							await Promise.all([
								orgRankFor(org.totalCommits).catch(() => null),
								fetchAvatar(org.avatarUrl),
								Promise.all(
									members
										.slice(0, 25)
										.map((member) => fetchAvatar(member.avatarUrl, 120)),
								),
							]);
						const png = await renderPng(
							orgCard({
								login: org.login,
								name: org.name,
								avatarDataUrl,
								place,
								commits: org.totalCommits,
								memberAvatarDataUrls,
								memberCount: members.length,
							}),
						);
						return new Response(new Uint8Array(png), { headers: PNG_HEADERS });
					}

					if (kind === "user") {
						const [result] = await lookupUsers([login]);
						if (!result?.history) return fallback();
						const { user } = result.history;
						const { history, ranks } = result;
						const avatarDataUrl = await fetchAvatar(user.avatarUrl);
						// Mirror the profile's ?metric= view. Default is public commits, but a profile
						// with no public commits defaults to its private contributions instead, so the
						// card still says something (matches the site's own default-metric behaviour).
						const requested = new URL(request.url).searchParams.get("metric");
						const metric: ChartMode =
							requested && requested in METRIC_TOTAL
								? (requested as ChartMode)
								: METRIC_TOTAL.public(history) === 0 &&
										METRIC_TOTAL.private(history) > 0
									? "private"
									: "public";
						const amountValue = METRIC_TOTAL[metric](history);
						const rankValue = ranks[metric] ?? null;
						const png = await renderPng(
							developerCard({
								login: user.login,
								name: user.name,
								avatarDataUrl,
								// Rank is the big headline; the metric's amount + label sit beneath it.
								rank: rankValue,
								amount:
									amountValue > 0
										? { value: amountValue, label: METRIC_NOUN[metric] }
										: null,
								trendValues: history.points.map((point) =>
									metricDelta(point, metric),
								),
								inProgress: history.inProgress
									? {
											actual: metricDelta(history.inProgress.actual, metric),
											projected: metricDelta(
												history.inProgress.projected,
												metric,
											),
											elapsed: history.inProgress.elapsed,
										}
									: null,
							}),
						);
						return new Response(new Uint8Array(png), { headers: PNG_HEADERS });
					}

					return fallback();
				} catch {
					return fallback();
				}
			},
		},
	},
});
