// The paired TVs, the saved cameras, the imported themes and the Herald Pro key, kept in /data
// (the only writable place of the container). The file holds access tokens, camera passwords
// and that key: it is readable by the integration only, and they never go to Gladys or to the logs.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { clean } from './text.js';

export class Store {
  constructor(directory) {
    this.directory = directory;
    this.file = join(directory, 'herald.json');
    this.tvs = new Map();
    this.cameras = [];
    // What Herald Free already let in from Design Studio: { target, last, until }.
    this.imports = [];
    // The household key of Herald Pro, once a TV accepted it.
    this.license = undefined;
  }

  async load() {
    try {
      const content = JSON.parse(await readFile(this.file, 'utf8'));
      const { tvs, cameras, imports = [], license } = content;
      // The name is only shown. Version 0.2.0 kept it as the TV sent it.
      this.tvs = new Map(tvs.map((tv) => [tv.id, { ...tv, name: clean(tv.name, 60) || 'TV' }]));
      this.cameras = cameras;
      this.imports = imports;
      this.license = license;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  async set(tv) {
    this.tvs.set(tv.id, tv);
    await this.save();
  }

  /** Change what is known of a paired TV, whatever else changed meanwhile. */
  async update(id, changes) {
    const tv = this.tvs.get(id);
    if (tv) await this.set({ ...tv, ...changes });
  }

  async delete(id) {
    this.tvs.delete(id);
    await this.save();
  }

  async setCameras(cameras) {
    this.cameras = cameras;
    await this.save();
  }

  async setImports(imports) {
    this.imports = imports;
    await this.save();
  }

  async setLicense(license) {
    this.license = license;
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
        const content = {
          tvs: [...this.tvs.values()],
          cameras: this.cameras,
          imports: this.imports,
          license: this.license,
        };
        await writeFile(temporary, JSON.stringify(content), { mode: 0o600 });
        await rename(temporary, this.file);
      });
    return this.saving;
  }
}
