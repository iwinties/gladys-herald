// Work that must not overlap, in one line per key: a TV, or a chip of a TV.

export class Queue {
  constructor() {
    this.lines = new Map();
  }

  /** Run `work` once what is before it for this key is over, even when that failed. */
  run(key, work) {
    const done = (this.lines.get(key) ?? Promise.resolve()).then(work);
    const line = done
      .catch(() => {})
      .then(() => {
        if (this.lines.get(key) === line) this.lines.delete(key);
      });
    this.lines.set(key, line);
    return done;
  }
}
