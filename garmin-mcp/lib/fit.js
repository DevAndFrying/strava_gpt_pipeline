import { Decoder, Stream } from "@garmin/fitsdk";
import { gunzipSync, unzipSync } from "fflate";

const MILE = 1609.344;
const FIT_EPOCH = 631065600; // seconds between the Unix and FIT epochs
const PAUSE_GAP = 5; // a longer gap between records means the watch was paused

const round = (value, digits = 0) =>
  Number.isFinite(value) ? Number(value.toFixed(digits)) : null;

export function formatPace(metersPerSecond) {
  if (!(metersPerSecond > 0.3)) return null;
  const seconds = Math.round(MILE / metersPerSecond);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}/mi`;
}

export function formatClock(totalSeconds) {
  const seconds = Math.round(totalSeconds);
  const parts = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60];
  if (parts[0] === 0) parts.shift();
  return parts.map((part, i) => (i ? String(part).padStart(2, "0") : part)).join(":");
}

/** Accepts a raw .fit, a gzipped .fit, or the .zip that Garmin Connect exports. */
export function unwrapFit(buffer) {
  let bytes = new Uint8Array(buffer);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const files = unzipSync(bytes, { filter: (file) => /\.fit$/i.test(file.name) });
    const first = Object.values(files)[0];
    if (!first) throw new Error("The zip has no .fit file in it.");
    bytes = first;
  }
  return bytes;
}

export function parseFit(buffer) {
  const stream = Stream.fromByteArray(unwrapFit(buffer));
  const decoder = new Decoder(stream);
  if (!decoder.isFIT()) throw new Error("This is not a FIT file.");
  const { messages, errors } = decoder.read();
  const session = messages.sessionMesgs?.[0];
  if (!session || !messages.recordMesgs?.length) {
    throw new Error(`No activity data found in the FIT file.${errors.length ? " It may be damaged." : ""}`);
  }
  return { messages, session, samples: toSamples(messages.recordMesgs, isFootSport(session)) };
}

const isFootSport = (session) => ["running", "walking", "hiking"].includes(session.sport);

/** One row per record: `dt` is timer seconds since the previous one, `t` the running total. */
function toSamples(records, onFoot) {
  let t = 0;
  let previous = null;
  const samples = [];
  for (const record of records) {
    const time = new Date(record.timestamp).getTime() / 1000;
    const gap = previous === null ? 0 : time - previous.time;
    if (gap < 0) continue;
    const paused = gap > PAUSE_GAP;
    const dt = paused ? 0 : gap;
    t += dt;
    const distance = record.distance ?? previous?.distance ?? 0;
    const sample = {
      time,
      t,
      dt,
      pause: paused ? gap : 0,
      distance,
      dd: previous ? Math.max(0, distance - previous.distance) : 0,
      hr: record.heartRate,
      power: record.power,
      cadence:
        record.cadence > 0
          ? (record.cadence + (record.fractionalCadence ?? 0)) * (onFoot ? 2 : 1)
          : undefined,
      balance: record.stanceTimeBalance,
      stance: record.stanceTime,
      ratio: record.verticalRatio,
      oscillation: record.verticalOscillation,
    };
    samples.push(sample);
    previous = sample;
  }
  return samples;
}

function mean(samples, key) {
  let sum = 0;
  let weight = 0;
  for (const sample of samples) {
    if (!Number.isFinite(sample[key]) || !sample.dt) continue;
    sum += sample[key] * sample.dt;
    weight += sample.dt;
  }
  return weight ? sum / weight : NaN;
}

function describe(samples) {
  const seconds = samples.reduce((sum, s) => sum + s.dt, 0);
  const meters = samples.reduce((sum, s) => sum + s.dd, 0);
  const heartRates = samples.map((s) => s.hr).filter(Number.isFinite);
  return dropEmpty({
    distance_mi: round(meters / MILE, 2),
    moving_time: formatClock(seconds),
    pace: formatPace(meters / seconds),
    avg_hr: round(mean(samples, "hr")),
    max_hr: heartRates.length ? heartRates.reduce((a, b) => Math.max(a, b)) : null,
    avg_power_w: round(mean(samples, "power")),
    avg_cadence: round(mean(samples, "cadence")),
    gct_ms: round(mean(samples, "stance")),
    gct_balance_left_pct: round(mean(samples, "balance"), 1),
    vertical_ratio_pct: round(mean(samples, "ratio"), 1),
    vertical_oscillation_cm: round(mean(samples, "oscillation") / 10, 1),
  });
}

export function dropEmpty(object) {
  return Object.fromEntries(
    Object.entries(object).filter(([, value]) => value !== null && value !== undefined && value !== ""),
  );
}

export function mileSplits(samples) {
  const groups = [];
  for (const sample of samples) {
    const index = Math.floor(sample.distance / MILE);
    (groups[index] ??= []).push(sample);
  }
  return groups.flatMap((group, index) => (group?.length > 1 ? [{ mile: index + 1, ...describe(group) }] : []));
}

/** How much output per heartbeat fell from the first half to the second, by timer time. */
export function decoupling(samples) {
  const middle = (samples.at(-1)?.t ?? 0) / 2;
  const halves = [samples.filter((s) => s.t <= middle), samples.filter((s) => s.t > middle)];
  const change = (output) => {
    const [first, second] = halves.map((half) => output(half) / mean(half, "hr"));
    return round((1 - second / first) * 100, 1);
  };
  const speed = (half) => half.reduce((sum, s) => sum + s.dd, 0) / half.reduce((sum, s) => sum + s.dt, 0);
  return dropEmpty({
    pace_hr_pct: change(speed),
    power_hr_pct: change((half) => mean(half, "power")),
  });
}

export function localStart(messages, session) {
  const start = new Date(session.startTime).getTime();
  const activity = messages.activityMesgs?.[0];
  if (!activity?.localTimestamp) return new Date(start).toISOString();
  const offset = (activity.localTimestamp + FIT_EPOCH) * 1000 - new Date(activity.timestamp).getTime();
  return new Date(start + offset).toISOString().slice(0, 19);
}

export function summarizeFit(parsed) {
  const { messages, session, samples } = parsed;
  const zones = messages.timeInZoneMesgs?.find((zone) => zone.referenceMesg === "session");
  const indoor = /treadmill|indoor/i.test(session.subSport ?? "");
  return dropEmpty({
    sport: session.sport,
    sub_sport: session.subSport,
    start_local: localStart(messages, session),
    elapsed_time: formatClock(session.totalElapsedTime ?? 0),
    ...describe(samples),
    distance_mi: round((session.totalDistance ?? 0) / MILE, 2),
    grade_adjusted_pace: formatPace(session.avgGradeAdjustedSpeed),
    normalized_power_w: session.normalizedPower,
    ascent_ft: round(session.totalAscent * 3.28084),
    avg_temp_f: round((session.avgTemperature * 9) / 5 + 32),
    garmin: dropEmpty({
      training_load: round(session.trainingLoadPeak),
      aerobic_effect: session.totalTrainingEffect,
      anaerobic_effect: session.totalAnaerobicTrainingEffect,
      rpe_of_10: session.workoutRpe === undefined ? null : session.workoutRpe / 10,
      avg_respiration: round(session.enhancedAvgRespirationRate, 1),
      threshold_hr: zones?.thresholdHeartRate,
      max_hr_setting: zones?.maxHeartRate,
    }),
    decoupling: decoupling(samples),
    pauses: samples
      .filter((s) => s.pause)
      .map((s) => ({ at_moving_time: formatClock(s.t), paused_for: formatClock(s.pause) })),
    laps: laps(messages, samples),
    mile_splits: mileSplits(samples),
    note: indoor
      ? "Indoor activity: watch pace and distance are estimates. Prefer the treadmill's own numbers."
      : null,
  });
}

function laps(messages, samples) {
  let from = 0;
  return (messages.lapMesgs ?? []).map((lap, index) => {
    const to = from + (lap.totalTimerTime ?? 0);
    const rows = samples.filter((s) => s.t > from && s.t <= to);
    const result = { lap: index + 1, trigger: lap.lapTrigger, start: formatClock(from), ...describe(rows) };
    from = to;
    return dropEmpty(result);
  });
}

/** Fixed-width buckets of timer time. Shows intervals that automatic mile laps blur together. */
export function timeline(samples, { bucketSeconds, startSeconds = 0, endSeconds = Infinity }) {
  const buckets = new Map();
  for (const sample of samples) {
    if (sample.t < startSeconds || sample.t >= endSeconds) continue;
    const key = Math.floor(sample.t / bucketSeconds);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(sample);
  }
  return [...buckets].map(([key, rows]) => {
    const { moving_time, ...values } = describe(rows);
    return { from: formatClock(key * bucketSeconds), ...values };
  });
}
