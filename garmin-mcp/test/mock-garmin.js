// Preloaded into the server under test: answers Garmin's API without a network.
import { zipSync } from "fflate";
import { syntheticRun } from "./helpers.js";

const jwt = `x.${Buffer.from(JSON.stringify({ exp: 4_000_000_000 })).toString("base64url")}.x`;

globalThis.fetch = async (input, { headers }) => {
  const url = new URL(input);
  if (url.pathname.endsWith("/personal-api-key/token")) {
    return headers.Authorization === "ApiKey good" ? new Response(jwt) : new Response("secret detail", { status: 401 });
  }
  if (headers.Authorization !== `Bearer ${jwt}`) return new Response("", { status: 403 });
  if (url.pathname === "/hrv-service/hrv/daily/2026-01-10/2026-01-11") {
    return Response.json({
      userProfilePk: 123,
      hrvSummaries: [{ calendarDate: "2026-01-10", weeklyAvg: 47, lastNightAvg: 50, feedbackPhrase: null }],
      hrvReadings: Array(200).fill({ hrvValue: 50 }),
    });
  }
  if (url.pathname.startsWith("/sleep-service/")) return Response.json([{ calendarDate: url.searchParams.get("startDate"), sleepTimeSeconds: 27000 }]);
  if (url.pathname.startsWith("/usersummary-service/")) return Response.json([]);
  if (url.pathname.startsWith("/metrics-service/")) return new Response("", { status: 500 });
  if (url.pathname.startsWith("/activitylist-service/")) {
    const start = Number(url.searchParams.get("start"));
    const total = 25;
    const count = Math.max(0, Math.min(Number(url.searchParams.get("limit")), total - start));
    return Response.json(
      Array.from({ length: count }, (_, i) => ({
        activityId: 1000 + start + i,
        activityName: "Run",
        activityType: { typeKey: "running" },
        startTimeLocal: "2026-01-10 08:00:00",
        distance: 3600,
        duration: 1200,
      })),
    );
  }
  if (url.pathname === "/download-service/files/activity/1000") {
    return new Response(zipSync({ "1000_ACTIVITY.fit": new Uint8Array(syntheticRun()) }));
  }
  return new Response("", { status: 404 });
};
