// When "Sign up" is tapped on the sign-in page, carry over the password already typed. It is not put into navigation params: navigation state gets saved,
// the password is handed over once in memory only and cleared once taken.
let pending: string | null = null;

export function handOff(password: string): void {
  pending = password || null;
}

export function takeHandOff(): string {
  const p = pending ?? '';
  pending = null;
  return p;
}
