// The paired TVs and the saved cameras, kept in /data (the only writable place of
// the container). The file holds access tokens and camera passwords: it is
// readable by the integration only, and they never go to Gladys or to the logs.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export class Store {
  constructor(directory) {
    this.directory = directory;
    this.file = join(directory, 'herald.json');
    this.tvs = new Map();
    this.cameras = [];
  }

  async load() {
    try {
      const { tvs, cameras } = JSON.parse(await readFile(this.file, 'utf8'));
      this.tvs = new Map(tvs.map((tv) => [tv.id, tv]));
      this.cameras = cameras;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  async set(tv) {
    this.tvs.set(tv.id, tv);
    await this.save();
  }

  async delete(id) {
    this.tvs.delete(id);
    await this.save();
  }

  async setCameras(cameras) {
    this.cameras = cameras;
    await this.save();
  }

  // One write at a time, each through a temporary file: a container stopped in
  // the middle of a write keeps the previous list.
  save() {
    this.saving = (this.saving ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        await mkdir(this.directory, { recursive: true });
        const temporary = `${this.file}.tmp`;
        const content = { tvs: [...this.tvs.values()], cameras: this.cameras };
        await writeFile(temporary, JSON.stringify(content), { mode: 0o600 });
        await rename(temporary, this.file);
      });
    return this.saving;
  }
}
