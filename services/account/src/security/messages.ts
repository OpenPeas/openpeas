// Signed message content. Different prefixes mean one key signing different purposes cannot be reused for another.
// Credential challenge (for MQTT credentials):
export const challengeMessage = (deviceId: string, nonce: string) => `pp-challenge-v1\n${deviceId}\n${nonce}`
// HTTP request signed by a device: the method and path (without the query) are bound together.
export const actionMessage = (deviceId: string, nonce: string, method: string, path: string) =>
  `pp-action-v1\n${deviceId}\n${nonce}\n${method} ${path}`
// A computer approves one use request: what is signed is the request id, the computer, the phone and the phone's two public keys.
export const pcallowMessage = (
  requestId: string,
  pcId: string,
  phoneId: string,
  phoneSignPub: string,
  phoneAgreePub: string,
) => ['pp-pcallow-v1', requestId, pcId, phoneId, phoneSignPub, phoneAgreePub].join('\n')
// The lock value of step 1 of the check number: the phone first submits this SHA-256 part, and when the random number Np is revealed the server checks it against this.
// npB64 is the standard base64 of a 16-byte random number.
export const commitMessage = (requestId: string, phoneSignPub: string, phoneAgreePub: string, npB64: string) =>
  ['pp-commit-v1', requestId, phoneSignPub, phoneAgreePub, npB64].join('\n')
