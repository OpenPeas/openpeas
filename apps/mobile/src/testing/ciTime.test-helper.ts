// Room for tests that judge by the wall clock, the same rule as the core's ci_time: on a CI runner (CI is
// set) a pure speed budget, or the longest a test waits for something that should come, gets five times
// as long. A limit that is itself the thing tested ("returns before the full timeout") is not scaled.
export const CI_FACTOR = process.env.CI ? 5 : 1
