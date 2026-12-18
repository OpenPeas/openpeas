// Download a file (handed in by a web visitor, or sent to them by the clone): first download to a temporary name, rename to the final name once the size matches; offline, errors, or wrong size all delete it, leaving no remnant.
// If the final name exists, it is a complete download. Reading and writing files is supplied by the caller, so it can be tested in Node.
export type Fs = {
  mkdir: (dir: string) => Promise<unknown>;
  /** returns the HTTP status code */
  get: (toFile: string) => Promise<number>;
  size: (path: string) => Promise<number>;
  move: (from: string, to: string) => Promise<unknown>;
  unlink: (path: string) => Promise<unknown>;
};
export async function fetchWhole(fs: Fs, o: { dir: string; path: string; size: number; id: string }): Promise<boolean> {
  const part = `${o.dir}/.part-${o.id}`;
  try {
    await fs.mkdir(o.dir);
    if ((await fs.get(part)) === 200 && (await fs.size(part)) === o.size) {
      await fs.move(part, o.path);
      return true;
    }
  } catch {
    // Offline or disk full: the remnant is deleted below
  }
  await fs.unlink(part).catch(() => {});
  return false;
}
