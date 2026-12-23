import { dropEmpty } from "./fit.js";

const MAX_DAYS = 31;

const SECTIONS = {
  hrv: (a, b) => [`/hrv-service/hrv/daily/${a}/${b}`],
  sleep: (a, b) => ["/sleep-service/sleep/dailySleepSummariesByDate", { startDate: a, endDate: b }],
  daily: (a, b) => ["/usersummary-service/v2/dailysummaries", { startDate: a, endDate: b }],
  vo2max: (a, b) => [`/metrics-service/metrics/maxmet/daily/${a}/${b}`],
};

export async function wellness(garmin, oldest, newest) {
  const days = (Date.parse(newest) - Date.parse(oldest)) / 86_400_000 + 1;
  if (!(days >= 1 && days <= MAX_DAYS)) throw new Error(`Ask for between 1 and ${MAX_DAYS} days.`);
  // The first call fetches the access token. Running it alone lets the rest share that token.
  const names = Object.keys(SECTIONS);
  const read = (name) => garmin.getData(...SECTIONS[name](oldest, newest));
  const results = [await settle(read(names[0])), ...(await Promise.all(names.slice(1).map((n) => settle(read(n)))))];
  const output = {};
  const errors = {};
  names.forEach((name, i) => {
    if (results[i].error) errors[name] = results[i].error;
    else output[name] = compact(results[i].value) ?? "no data";
  });
  return Object.keys(errors).length ? { ...output, errors } : output;
}

const settle = (promise) =>
  promise.then((value) => ({ value }), (error) => ({ error: error.message }));

/**
 * Drops what costs tokens and says nothing: nulls, account ids, and
 * minute-by-minute series. Field names stay as Garmin sends them.
 */
export function compact(value, key = "") {
  if (value === null || value === undefined || value === "") return undefined;
  if (/(^|_)id$|Id$|Pk$|PK$|uuid$/i.test(key)) return undefined;
  if (Array.isArray(value)) {
    if (value.length > MAX_DAYS) return undefined;
    const items = value.map((item) => compact(item)).filter((item) => item !== undefined);
    return items.length ? items : undefined;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value)
      .map(([name, item]) => [name, compact(item, name)])
      .filter(([, item]) => item !== undefined);
    return entries.length ? Object.fromEntries(entries) : undefined;
  }
  return value;
}

export async function listActivities(garmin, { oldest, newest, limit }) {
  const found = [];
  while (found.length < limit) {
    const page = await garmin.getData("/activitylist-service/activities/search/activities", {
      start: found.length,
      limit: Math.min(20, limit - found.length),
      startDate: oldest,
      endDate: newest,
    });
    if (!Array.isArray(page)) throw new Error("Garmin returned an unexpected activity list.");
    if (!page.length) break;
    found.push(...page);
  }
  return found.slice(0, limit).map((activity) =>
    dropEmpty({
      id: String(activity.activityId),
      name: activity.activityName,
      type: activity.activityType?.typeKey,
      start_local: activity.startTimeLocal,
      distance_mi: activity.distance ? Number((activity.distance / 1609.344).toFixed(2)) : null,
      minutes: activity.duration ? Math.round(activity.duration / 60) : null,
      avg_hr: activity.averageHR,
      training_load: activity.activityTrainingLoad ? Math.round(activity.activityTrainingLoad) : null,
    }),
  );
}

export function addDays(date, days) {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}
