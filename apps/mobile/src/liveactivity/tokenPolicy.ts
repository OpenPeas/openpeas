// When to call the Dynamic Island token endpoints (PUT / DELETE /v1/live-activity/token).
// - These are the version 3 API (section 2.5, api_version = 3): old servers are not called, and the Dynamic Island updates only while the app is open.
// - Android does not register here: the ongoing notification does not go through the server now, env accepts only sandbox / production, and sending fcm gets a 400.

export function laTokenApi(x: { os: string; apiVersion: number | undefined }): boolean {
  return x.os === 'ios' && (x.apiVersion ?? 0) >= 3
}
