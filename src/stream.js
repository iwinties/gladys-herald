// One long poll per paired TV: its screen, its settings, its remote, and the
// buttons and the end of the cards sent by Gladys.
//
// A press can open a gate, so a late one is dropped: after an outage of more
// than MAX_SILENCE, or a restart of the TV, listening starts again from now and
// the cards being watched are forgotten.

const WAIT_SECONDS = 25;
const MAX_SILENCE = 60_000;
const MAX_BACKOFF = 60_000;
// How often a TV that is too busy to answer is asked whether it still has a card.
const MAX_LOOKS = 5;

class Stream {
  constructor(request, { onStatus, onEvent }) {
    this.request = request;
    this.onStatus = onStatus;
    this.onEvent = onEvent;
    this.cards = new Map();
    this.controller = new AbortController();
  }

  async run() {
    const { signal } = this.controller;
    let backoff = 1000;
    while (!signal.aborted) {
      try {
        await this.sync({ background: true });
        const batch = await this.request(`events?after=${this.cursor}&wait=${WAIT_SECONDS}`, {
          timeout: (WAIT_SECONDS + 10) * 1000,
          background: true,
          signal,
        });
        if (signal.aborted) return;
        this.accept(batch);
        backoff = 1000;
      } catch (error) {
        if (signal.aborted) return;
        this.down = true;
        if (error.unpaired || this.isLate()) this.lose();
        await this.pause(error.unpaired ? MAX_BACKOFF : backoff);
        backoff = Math.min(MAX_BACKOFF, backoff * 2);
      }
    }
  }

  /** Check that the TV is there, and that we know where its events are. */
  sync(options) {
    if (this.cursor !== undefined && !this.down) return Promise.resolve();
    this.syncing ??= this.request('status', { ...options, signal: this.controller.signal })
      .then((status) => {
        if (this.cursor === undefined || status.stream !== this.stream || this.isLate()) {
          this.lose();
          this.stream = status.stream;
          this.cursor = status.event_seq;
          this.heardAt = performance.now();
        }
        this.down = false;
        this.wake?.();
        this.onStatus(status);
      })
      .finally(() => {
        this.syncing = undefined;
      });
    return this.syncing;
  }

  isLate() {
    return performance.now() - this.heardAt > MAX_SILENCE;
  }

  accept(batch) {
    if (batch.stream !== this.stream || batch.reset || batch.gap || this.isLate()) {
      this.lose();
      return;
    }
    this.heardAt = performance.now();
    this.cursor = batch.seq;
    for (const [id, card] of this.cards) if (card.looks > 0) this.look(id, card);
    for (const event of batch.events) {
      if (event.type === 'card.button') this.end(event.id, event.button);
      else if (event.type === 'card.ended') this.end(event.id, undefined, event.reason);
      else if (event.type === 'card.skipped') this.end(event.id);
      else if (event.type === 'announce.ended') this.silence(event.job);
      else this.onEvent(event);
    }
  }

  // A card is over at its first press, or when it left the screen without one.
  end(id, button, reason) {
    const card = this.cards.get(id);
    if (this.cards.delete(id)) card.onEnd(button, reason);
  }

  /**
   * The TV is done with a speech. A card shows with the first word of its speech: stopped
   * before that, it never shows, and the TV tells nothing more about it.
   */
  async silence(job) {
    for (const [id, card] of this.cards) {
      // The answer that names the job may still be on its way.
      if (!card.job || (await card.job) !== job) continue;
      card.looks = MAX_LOOKS;
      await this.look(id, card);
      return;
    }
  }

  /** Forget a card the TV does not have. Without an answer, it is asked again at the next events. */
  async look(id, card) {
    card.looks -= 1;
    const there = await this.request(`cards/${id}`, { background: true }).then(
      () => true,
      ({ code }) => (code === 'unknown card' ? false : undefined),
    );
    if (there !== undefined) card.looks = 0;
    if (there === false) this.end(id);
  }

  lose() {
    this.cursor = undefined;
    for (const id of [...this.cards.keys()]) this.end(id);
  }

  // Cut short when a scene found the TV before we did.
  pause(delay) {
    const { signal } = this.controller;
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, delay);
      signal.addEventListener('abort', done);
      this.wake = done;
    });
  }

  stop() {
    this.controller.abort();
    this.lose();
  }
}

export class Streams {
  /**
   * @param request (tvId, route, options) => Promise of the JSON answer
   * @param handlers `onStatus(tvId, status)` when a TV is (again) there, and
   *   `onEvent(tvId, event)` for what does not concern a card of Gladys
   */
  constructor(request, { onStatus = () => {}, onEvent = () => {} } = {}) {
    this.request = request;
    this.onStatus = onStatus;
    this.onEvent = onEvent;
    this.streams = new Map();
  }

  /** Listen to these TVs, and to no other. */
  follow(tvIds) {
    const wanted = new Set(tvIds);
    for (const [id, stream] of this.streams) {
      if (wanted.has(id)) continue;
      this.streams.delete(id);
      stream.stop();
    }
    for (const id of wanted) {
      if (this.streams.has(id)) continue;
      const stream = new Stream((route, options) => this.request(id, route, options), {
        onStatus: (status) => this.onStatus(id, status),
        onEvent: (event) => this.onEvent(id, event),
      });
      this.streams.set(id, stream);
      stream.run();
    }
  }

  /**
   * Watch a card about to be posted. `onEnd` is called once: with the id of the
   * pressed button, or without it and with why the TV closed the card, or with
   * nothing when the card was lost from sight.
   */
  async watch(tvId, cardId, onEnd) {
    const stream = this.streams.get(tvId);
    // Known BEFORE the card is posted: no press is missed.
    await stream?.sync();
    stream?.cards.set(cardId, { onEnd });
  }

  /** The TV may say this watched card: `answer` is what it answers to the card. */
  speaks(tvId, cardId, answer) {
    const card = this.streams.get(tvId)?.cards.get(cardId);
    if (!card) return;
    card.job = answer.then(
      ({ announce }) => announce?.job,
      () => undefined,
    );
  }

  /** Stop watching a card, without calling its `onEnd`. */
  forget(tvId, cardId) {
    this.streams.get(tvId)?.cards.delete(cardId);
  }

  /** For good: something still being read may ask to listen again. */
  close() {
    this.follow([]);
    this.follow = () => {};
  }
}
