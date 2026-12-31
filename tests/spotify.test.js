// Runs the Spotify module's functions against a simulated Spotify player and
// engine. Run with: bun test tests
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const dir = new URL("../modules/platform/spotify/functions/", import.meta.url);

function load(file, entryPoint) {
  return new Function("Date", `${readFileSync(new URL(file, dir), "utf8")}\nreturn ${entryPoint};`);
}
const sources = {
  song_request: load("song_request.js", "song_request"),
  remove_song: load("song_request.js", "remove_song"),
  poll: load("poll_current_track.js", "poll_current_track"),
};

const song = (name, artist, extra = {}) => ({
  name,
  uri: `spotify:track:${`${name}${artist}`.replace(/[^a-zA-Z0-9]/g, "")}`,
  artists: [].concat(artist).map((a) => ({ name: a })),
  duration_ms: 200_000,
  ...extra,
});

/** A player with `playing` on, whose search answers `results`, and an engine around the module. */
function stream({ playing = song("Opening", "Band"), results = [] } = {}) {
  const s = {
    now: 1_000_000, playing, startedAt: 1_000_000, paused: false, queue: [], results, played: [], skips: 0,
    store: new Map(), warnings: [], armed: null, answer: null,
  };
  const clock = { now: () => s.now };
  const start = (track) => {
    s.playing = track;
    s.startedAt = s.now;
    s.played.push(track.name);
  };
  const next = () => start(s.queue.shift() ?? song("Playlist song", "Band"));
  const request = ({ url, method = "GET" }) => {
    const forced = s.answer?.(url, method);
    if (forced) { return forced; }
    if (url.includes("/search")) { return { status: 200, body: { tracks: { items: s.results } } }; }
    if (url.includes("/queue")) {
      const uri = decodeURIComponent(url.match(/uri=([^&]+)/)[1]);
      s.queue.push(s.results.find((t) => t.uri === uri));
      return { status: 204, body: null };
    }
    if (url.includes("/next")) { s.skips++; next(); return { status: 204, body: null }; }
    return { status: 200, body: { item: s.playing, is_playing: !s.paused, progress_ms: s.now - s.startedAt } };
  };
  const ctx = (event = {}) => ({
    event,
    oauth: { request },
    log: { warn: (w) => s.warnings.push(w) },
    response: (success, message) => ({ success, message }),
    schedule: { at: (_id, _key, when) => { s.armed = when; } },
    storage: {
      get: (k) => s.store.get(k) ?? null,
      set: (k, v) => s.store.set(k, v),
      compareAndSet: (k, expected, value) => {
        const swapped = (s.store.get(k) ?? null) === expected;
        if (swapped) { s.store.set(k, value); }
        return { swapped, current: s.store.get(k) ?? null };
      },
    },
  });
  s.poll = () => {
    const result = sources.poll(clock)(ctx());
    // The engine fails a scheduled run that returns no object.
    if (result === null || typeof result !== "object") { throw new Error("poll_current_track returned no object"); }
    return result;
  };
  s.sr = (text) => sources.song_request(clock)(ctx({ data: { text, chatter: "viewer" } }));
  s.remove = (text) => sources.remove_song(clock)(ctx({ data: { text } }));
  s.waiting = () => JSON.parse(s.store.get("song_requests") ?? "[]");
  /** Lets time pass; the module checks every 30 s and whenever it armed a deadline. */
  s.run = (seconds) => {
    for (const end = s.now + seconds * 1000; s.now < end; ) {
      s.now += 500;
      if (!s.paused && s.now - s.startedAt >= s.playing.duration_ms) { next(); }
      const due = s.armed !== null && s.armed <= s.now;
      if (due) { s.armed = null; }
      if (due || s.now % 30_000 === 0) { s.poll(); }
    }
  };
  return s;
}

const adele = song("Hello", "Adele");
const lionel = song("Hello", "Lionel Richie");

test.each([
  ["title only keeps Spotify's order between equals", "hello", [adele, lionel], adele],
  ["title and artist", "hello lionel richie", [adele, lionel], lionel],
  ["artist first", "lionel richie hello", [adele, lionel], lionel],
  ["title by artist", "hello by lionel richie", [adele, lionel], lionel],
  ["title - artist", "Hello - Lionel Richie", [adele, lionel], lionel],
  ["exact title over a longer one", "hello", [song("Hello Goodbye", "The Beatles"), adele], adele],
  ["longer title when it was typed", "love story", [song("Love", "Lana Del Rey"), song("Love Story", "Taylor Swift")], "Love Story"],
  ["not a karaoke version", "yellow", [song("Yellow (Karaoke Version)", "Sing King"), song("Yellow", "Coldplay")], "Yellow"],
  ["not a tribute band", "hello adele", [song("Hello", "Adele Tribute Band"), adele], adele],
  ["not a live version", "one love", [song("One Love - Live", "Bob Marley"), song("One Love", "Bob Marley")], "One Love"],
  ["the live version when asked", "yellow live", [song("Yellow", "Coldplay"), song("Yellow - Live", "Coldplay")], "Yellow - Live"],
  ["a band called Live is no live version", "lightning crashes live", [song("Lightning Crashes", "Cover Kids"), song("Lightning Crashes", "Live")], "spotify:track:LightningCrashesLive"],
  ["a remaster is fine", "bohemian rhapsody queen", [song("Bohemian", "Nobody"), song("Bohemian Rhapsody - Remastered 2011", "Queen")], "Bohemian Rhapsody - Remastered 2011"],
  ["typos", "bohemain rapsody quen", [song("Bohemian Like You", "The Dandy Warhols"), song("Bohemian Rhapsody", "Queen")], "Bohemian Rhapsody"],
  ["missing apostrophes and accents", "dont start now beyonce", [song("Start", "Now"), song("Don't Start Now", "Beyoncé")], "Don't Start Now"],
  ["by inside a title", "stand by me", [song("Stand", "R.E.M."), song("Stand by Me", "Ben E. King")], "Stand by Me"],
  ["featured artist", "umbrella jay-z", [song("Umbrella", "Cover Kids"), song("Umbrella (feat. JAY-Z)", ["Rihanna", "JAY-Z"])], "Umbrella (feat. JAY-Z)"],
  ["title that starts with brackets", "satisfaction rolling stones", [song("Satisfied", "X"), song("(I Can't Get No) Satisfaction", "The Rolling Stones")], "(I Can't Get No) Satisfaction"],
  ["non-Latin titles", "夜に駆ける", [song("夜", "A"), song("夜に駆ける", "YOASOBI")], "夜に駆ける"],
  ["unmatched text falls back to Spotify's first", "zzz qqq", [adele, lionel], adele],
  ["symbols only", "???", [adele, lionel], adele],
  ["unplayable tracks are passed over", "hello", [song("Hello", "Blocked", { is_playable: false }), adele], adele],
])("search: %s", (_name, text, results, expected) => {
  const s = stream({ results });
  expect(s.sr(text).success).toBe(true);
  const want = typeof expected === "string" ? expected : expected.uri;
  expect([s.queue[0].name, s.queue[0].uri]).toContain(want);
});

test("no results, and refusals that say why", () => {
  const s = stream();
  expect(s.sr("hello").message).toBe("No results found for: hello");
  s.results = [adele];
  s.answer = (url) => (url.includes("/queue") ? { status: 404, body: { error: { status: 404, message: "Player command failed: No active device found" } } } : null);
  expect(s.sr("hello").message).toBe("Failed to queue Hello: Player command failed: No active device found");
  expect(s.waiting()).toEqual([]);
  s.answer = () => ({ status: 429, body: "slow down" });
  expect(s.sr("hello").message).toBe("Spotify search failed: Spotify answered HTTP 429");
  expect(s.warnings.map((w) => w.value.slice(0, 8))).toEqual(["HTTP 404", "HTTP 429"]);
});

const A = song("Alpha", "Ann");
const B = song("Bravo", "Bob");
const C = song("Charlie", "Cat");

function queued(...songs) {
  const s = stream({ results: [A, B, C] });
  for (const x of songs) { expect(s.sr(x.name).success).toBe(true); }
  return s;
}

test("a removed song is skipped within two seconds of starting, and the others play", () => {
  const s = queued(A, B, C);
  expect(s.remove("bravo").success).toBe(true);
  s.run(399);
  expect(s.played).toEqual(["Alpha"]);
  s.run(4);
  expect(s.played).toEqual(["Alpha", "Bravo", "Charlie"]);
  s.run(120);
  expect([s.skips, s.waiting()]).toEqual([1, []]);
});

test("a removal in the last seconds of the current song still skips on time", () => {
  const s = stream({ playing: song("Opening", "Band", { duration_ms: 215_000 }), results: [A] });
  s.sr("alpha");
  s.run(205);
  s.remove("alpha");
  s.run(12);
  expect([s.playing.name, s.skips]).toEqual(["Playlist song", 1]);
});

test("several removed songs in a row are all skipped", () => {
  const s = queued(A, B, C);
  s.remove("alpha");
  s.remove("bravo bob");
  s.run(210);
  expect([s.playing.name, s.skips]).toEqual(["Charlie", 2]);
});

test("asked twice and removed once, it plays once", () => {
  const s = queued(A, A);
  s.remove("alpha");
  s.run(700);
  expect([s.played.filter((n) => n === "Alpha").length, s.skips]).toEqual([2, 1]);
});

test("asked again after a removal, it plays", () => {
  const s = queued(A);
  s.remove("alpha");
  s.sr("alpha");
  s.run(215);
  expect([s.playing.name, s.skips, s.waiting()]).toEqual(["Alpha", 1, []]);
});

test("a removed song the streamer skipped by hand is not skipped later", () => {
  const s = queued(A, B);
  s.remove("alpha");
  s.queue.shift();
  s.run(205);
  s.sr("alpha");
  s.run(200);
  expect([s.playing.name, s.skips]).toEqual(["Alpha", 0]);
});

test("a refused skip is logged and retried", () => {
  const s = queued(A);
  s.remove("alpha");
  s.answer = (url) => (url.includes("/next") ? { status: 502, body: null } : null);
  s.run(205);
  expect([s.playing.name, s.waiting().length]).toEqual(["Alpha", 1]);
  expect(s.warnings.length).toBeGreaterThan(0);
  s.answer = null;
  s.run(31);
  expect([s.playing.name, s.skips]).toEqual(["Playlist song", 1]);
});

test("a paused removed song is skipped once it plays", () => {
  const s = queued(A);
  s.remove("alpha");
  s.paused = true;
  s.playing = s.queue.shift();
  s.startedAt = s.now;
  s.poll();
  expect(s.skips).toBe(0);
  s.paused = false;
  s.poll();
  expect(s.skips).toBe(1);
});

test("a song still playing is never skipped by a removal of its next request", () => {
  const s = queued(A);
  s.run(210);
  s.sr("alpha");
  s.remove("alpha");
  s.run(60);
  expect([s.playing.name, s.skips]).toEqual(["Alpha", 0]);
});

test("removal picks the right request or changes nothing", () => {
  const s = stream({ results: [adele, lionel] });
  s.sr("hello adele");
  s.sr("hello lionel richie");
  expect(s.remove("").success).toBe(false);
  expect(s.remove("thunderstruck").message).toBe("No waiting song request matches: thunderstruck");
  expect(s.remove("adele").success).toBe(false);
  expect(s.waiting().some((r) => r.removed)).toBe(false);
  expect(s.remove("hello by adele").artist).toBe("Adele");
  expect(s.remove("hello").artist).toBe("Lionel Richie");
  expect(s.remove("hello").success).toBe(false);
});

test("removal by link", () => {
  const s = queued(A, B);
  expect(s.remove(`https://open.spotify.com/track/${A.uri.split(":")[2]}?si=x`).song).toBe("Alpha");
});

test("two writes at once both land", () => {
  const s = queued(A);
  const get = s.store.get.bind(s.store);
  let raced = false;
  s.store.get = (k) => {
    const value = get(k);
    if (k === "song_requests" && !raced) {
      raced = true;
      s.store.set(k, JSON.stringify([...JSON.parse(value), { uri: "x", name: "Other", artist: "O", by: "", at: s.now, removed: false }]));
    }
    return value;
  };
  s.sr("bravo");
  expect(s.waiting().map((r) => r.name)).toEqual(["Alpha", "Other", "Bravo"]);
});

test("requests older than twelve hours are forgotten", () => {
  const s = queued(A);
  s.now += 13 * 3_600_000;
  s.sr("bravo");
  expect(s.waiting().map((r) => r.name)).toEqual(["Bravo"]);
});

test.each([
  ["Spotify is closed", { status: 204, body: null }],
  ["nothing is loaded", { status: 200, body: { item: null, is_playing: false } }],
])("now playing: a check returns an object when %s", (_name, response) => {
  const s = stream();
  s.answer = () => response;
  expect(s.poll()).toEqual({ isPlaying: false });
  expect(s.store.get("current_track")).toBeNull();
});
