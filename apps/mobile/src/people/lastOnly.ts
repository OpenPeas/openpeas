/**
 * * Hand over several times in a row and only the last counts: send one at a time; if a newer one arrives while one is being sent, wait for this one's result and then send the latest, skipping the ones in between.
 * * Renaming twice means the slow one cannot arrive later and overwrite the new one.
 */
export function lastOnly<T>(send: (x: T) => Promise<void>): (x: T) => Promise<void> {
  let next: { x: T } | null = null;
  let going: Promise<void> | null = null;
  const run = async () => {
    while (next) {
      const { x } = next;
      next = null;
      await send(x).catch(() => {});
    }
    going = null;
  };
  return (x) => {
    next = { x };
    return (going ??= run());
  };
}
