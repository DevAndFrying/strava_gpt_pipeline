import { Encoder, Profile } from "@garmin/fitsdk";

/** 20 minutes at 3 m/s with a 60 s pause at 10:00. HR rises from 150 to 165 after the pause. */
export function syntheticRun() {
  const encoder = new Encoder();
  const begin = Date.UTC(2026, 0, 10, 14, 0, 0);
  const N = Profile.MesgNum;
  const write = (mesgNum, fields) => encoder.onMesg(mesgNum, fields);
  write(N.FILE_ID, { type: "activity", manufacturer: "development", product: 0, timeCreated: new Date(begin) });
  // 600 appears twice: once as the pause begins and once as the watch resumes.
  const seconds = [...Array(1201).keys()].flatMap((s) => (s === 600 ? [[s, false], [s, true]] : [[s, s > 600]]));
  for (const [s, late] of seconds) {
    write(N.RECORD, {
      timestamp: new Date(begin + (s + (late ? 60 : 0)) * 1000),
      distance: s * 3,
      heartRate: late ? 165 : 150,
      power: 300,
      cadence: 82,
      fractionalCadence: 0.5,
      stanceTimeBalance: 49,
    });
  }
  const totals = { startTime: new Date(begin), totalElapsedTime: 1260, totalTimerTime: 1200, totalDistance: 3600 };
  const end = new Date(begin + 1260_000);
  write(N.LAP, { timestamp: end, ...totals, lapTrigger: "manual", messageIndex: 0 });
  write(N.SESSION, { timestamp: end, ...totals, sport: "running", subSport: "generic", messageIndex: 0 });
  write(N.ACTIVITY, {
    timestamp: end,
    localTimestamp: end.getTime() / 1000 - 631065600 - 6 * 3600,
    totalTimerTime: 1200,
    numSessions: 1,
  });
  return Buffer.from(encoder.close());
}
