// What happened to this run's jobs on the way to the database. Each collector
// runs in its own process, so one shared object is one run's figures. Filled
// by saveJobs.js and boardRun.js, read by runLog.js for the admin page.
export const runStats = {
  unchanged: 0, // confirmed still open, but nothing needed writing
  tooOld: 0, // posted too long ago to keep
  full: 0, // new, but the table had no room
};
export default runStats;
