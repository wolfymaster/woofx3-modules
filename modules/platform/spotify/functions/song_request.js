/// <reference types="@woofx3/module-sdk/function-ctx" />

// Requests still waiting to play, oldest first, as a JSON string:
//   [{ uri, name, artist, by, at, removed }]
// Must match REQUESTS_KEY and its use in poll_current_track.js, which drops a
// request when its song starts and skips the song when the request was removed.
var REQUESTS_KEY = "song_requests";
var MAX_REQUESTS = 200;
var MAX_REQUEST_AGE_MS = 12 * 60 * 60 * 1000;
var MAX_CAS_ATTEMPTS = 8;

// The most Spotify allows a search to return for apps in development mode.
var SEARCH_LIMIT = "10";

// Lowest titleAndArtistScore at which text names a waiting request, so a vague
// removal, such as only an artist, changes nothing rather than guess.
var MIN_REMOVE_SCORE = 1.6;

/** @param {import("@woofx3/module-sdk/function-ctx").Ctx} ctx */
function song_request(ctx) {
    // ChatCommandEventData (shared/common/typescript/cloudevents/Chat/commands.ts):
    //   { command, args, rawMessage, text, variables, chatter, platform }
    // `text` is rawMessage with the command token already stripped; `variables`
    // holds named argument_pattern captures (this command's pattern is
    // "{songTitle}", so variables.songTitle is the query when configured).
    // ctx.event.parameters is reserved for workflow-step-authored config
    // (e.g. deviceId below) and is never used for command-derived data.
    // Every exit point below returns ctx.response(success, message); the
    // command's chat step posts that message.
    var data = (ctx.event && ctx.event.data) ? ctx.event.data : {};

    var variables = data.variables || {};
    var query = (variables.songTitle || data.text || "").trim();
    if (!query) {
        return ctx.response(false, "Usage: !sr <song name or Spotify URL>");
    }

    if (!ctx.oauth) {
        return ctx.response(false, "Failed to Authenticate to Spotify");
    }

    // The engine attaches the streamer's token and refreshes it, and throws
    // when it cannot (not connected yet, a refresh Spotify refused, a module
    // update that needs a reconnect). Its reason goes to the module's log for
    // the streamer, not to chat; a null response then stands for it, so every
    // call site replies the same way.
    function spotifyRequest(url, method, opts) {
        opts = opts || {};
        try {
            var resp = ctx.oauth.request({
                integration: "spotify",
                url: url,
                method: method,
                query: opts.query
            });
            if (resp && resp.status >= 400) {
                ctx.log.warn({
                    label: "spotify refused " + method + " " + url.split("?")[0],
                    value: "HTTP " + resp.status + " " + JSON.stringify(resp.body)
                });
            }
            return resp;
        } catch (e) {
            ctx.log.warn({ label: "spotify request failed", value: String(e && e.message ? e.message : e) });
            return null;
        }
    }

    // Spotify's own words for a refusal, such as "Player command failed: No
    // active device found", so chat shows what to fix.
    function refusal(resp) {
        var error = resp.body && resp.body.error;
        return ": " + ((error && error.message) || "Spotify answered HTTP " + resp.status);
    }

    // Determine if query is a Spotify track URL or a search term.
    var trackId = linkedTrackId(query);
    var song = null;

    if (trackId) {
        var trackResp = spotifyRequest("https://api.spotify.com/v1/tracks/" + trackId, "GET", {});
        if (!trackResp || trackResp.status === 401) {
            return ctx.response(false, "Failed to Authenticate to Spotify");
        }
        if (!trackResp || trackResp.status !== 200 || !trackResp.body) {
            return ctx.response(false, "Could not find that track on Spotify.");
        }
        song = {
            name: trackResp.body.name,
            artist: trackResp.body.artists[0].name,
            uri: trackResp.body.uri
        };
    } else {
        var searchResp = spotifyRequest(
            "https://api.spotify.com/v1/search",
            "GET",
            { query: { q: query, type: "track", limit: SEARCH_LIMIT } }
        );
        if (!searchResp || searchResp.status === 401) {
            return ctx.response(false, "Failed to Authenticate to Spotify");
        }
        if (searchResp.status !== 200) {
            return ctx.response(false, "Spotify search failed" + refusal(searchResp));
        }
        var tracks = searchResp.body && searchResp.body.tracks && searchResp.body.tracks.items;
        var track = bestTrack(query, tracks || []);
        if (!track) {
            return ctx.response(false, "No results found for: " + query);
        }
        song = {
            name: track.name,
            artist: track.artists[0].name,
            uri: track.uri
        };
    }

    // Add to Spotify playback queue.
    // Without a device_id, Spotify queues on the device that is playing now.
    var params = (ctx.event && ctx.event.parameters) || {};
    var deviceId = (params.deviceId != null && params.deviceId !== "") ? params.deviceId : null;
    var queueUrl = "https://api.spotify.com/v1/me/player/queue?uri=" + encodeURIComponent(song.uri);
    if (deviceId) { queueUrl += "&device_id=" + encodeURIComponent(deviceId); }

    var queueResp = spotifyRequest(queueUrl, "POST", {});
    if (!queueResp || queueResp.status === 401) {
        return ctx.response(false, "Failed to Authenticate to Spotify");
    }

    // 200 or 204 both indicate success.
    if (!queueResp || (queueResp.status !== 200 && queueResp.status !== 204)) {
        return ctx.response(false, "Failed to queue " + song.name + refusal(queueResp));
    }

    var now = Date.now();
    var recorded = updateRequests(ctx, function (requests) {
        return requests
            .filter(function (r) { return now - r.at < MAX_REQUEST_AGE_MS; })
            .concat([{ uri: song.uri, name: song.name, artist: song.artist, by: data.chatter || "", at: now, removed: false }])
            .slice(-MAX_REQUESTS);
    });
    if (!recorded) {
        ctx.log.warn({ label: "song request queued but not tracked, so it cannot be removed", value: song.name });
    }

    // The returned object is the workflow step's output, so the song and artist
    // ride along on the reply for later steps to read as ${stepId.song} and
    // ${stepId.artist}. Must match the action's `returns` in manifest.json.
    var reply = ctx.response(true, "Added to queue: " + song.name + " by " + song.artist);
    reply.song = song.name;
    reply.artist = song.artist;
    return reply;
}

// Spotify has no way to take a song out of its queue. This marks the request
// removed, and poll_current_track skips the song when it starts.
/** @param {import("@woofx3/module-sdk/function-ctx").Ctx} ctx */
function remove_song(ctx) {
    var event = ctx.event || {};
    var typed = (event.parameters && event.parameters.song) || (event.data && event.data.text) || "";
    var query = String(typed).trim();
    if (!query) {
        return ctx.response(false, "Say which song to remove, like: !removesong <song name>");
    }

    var removed = null;
    var saved = updateRequests(ctx, function (requests) {
        var index = findRequest(query, requests);
        removed = index === -1 ? null : requests[index];
        if (!removed) {
            return null;
        }
        removed.removed = true;
        return requests;
    });
    if (!saved) {
        return ctx.response(false, "Couldn't remove that song right now. Please try again.");
    }
    if (!removed) {
        return ctx.response(false, "No waiting song request matches: " + query);
    }

    // Checking now lets the check time itself to the end of the current song.
    ctx.schedule.at("check_track", "next", Date.now());

    var reply = ctx.response(true, "Removed " + removed.name + " by " + removed.artist);
    reply.song = removed.name;
    reply.artist = removed.artist;
    return reply;
}

// Applies change to the waiting requests, retrying when another run wrote in
// between. change returns null to write nothing. False when it never got in.
function updateRequests(ctx, change) {
    var stored = ctx.storage.get(REQUESTS_KEY);
    for (var attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
        var next = change(stored ? JSON.parse(stored) : []);
        if (next === null) {
            return true;
        }
        var outcome = ctx.storage.compareAndSet(
            REQUESTS_KEY,
            stored === undefined ? null : stored,
            JSON.stringify(next),
            { clearOnSessionEnd: true }
        );
        if (outcome.swapped) {
            return true;
        }
        stored = outcome.current;
    }
    return false;
}

// The newest waiting request that fits the text best, or -1.
function findRequest(query, requests) {
    var trackId = linkedTrackId(query);
    var best = -1;
    var bestScore = MIN_REMOVE_SCORE;
    for (var i = 0; i < requests.length; i++) {
        var r = requests[i];
        if (r.removed) { continue; }
        var score = trackId
            ? (r.uri === "spotify:track:" + trackId ? Infinity : -Infinity)
            : titleAndArtistScore(query, r.name, [r.artist]);
        if (score >= bestScore) {
            best = i;
            bestScore = score;
        }
    }
    return best;
}

function linkedTrackId(text) {
    var match = text.match(/open\.spotify\.com\/(?:intl-[a-z]+\/)?track\/([a-zA-Z0-9]+)/);
    return match ? match[1] : null;
}

// Spotify lists its own best guess first, so only a better score displaces an
// earlier track.
function bestTrack(query, tracks) {
    var best = null;
    var bestScore = -Infinity;
    for (var i = 0; i < tracks.length; i++) {
        var track = tracks[i];
        if (!track || track.is_playable === false) { continue; }
        var artists = track.artists.map(function (a) { return a.name; });
        var score = titleAndArtistScore(query, track.name, artists);
        if (score > bestScore) {
            best = track;
            bestScore = score;
        }
    }
    return best;
}

// How well free text fits a song, whether it is only the title or the title
// and artist in either order. The parts:
//   - how much of the title was typed, and how much of the text the song explains
//   - a bonus when the text is exactly the title, or names an artist in full.
//     They count the same, so neither way of asking is favoured
//   - a penalty for a karaoke, live or similar version nobody asked for
function titleAndArtistScore(query, name, artists) {
    // "Title - Remastered 2011" and "Title (feat. X)" both have the title first.
    var title = name.replace(/\s+-\s.*$/, "").replace(/\s*[(\[].*$/, "") || name;
    var asked = words(query);
    var titleWords = words(title);
    var allWords = words(name + " " + artists.join(" "));

    // "by" joins title and artist, unless it belongs to the title.
    var meaningful = asked.filter(function (w) { return w !== "by" || includesWord(titleWords, w); });
    if (meaningful.length === 0 || titleWords.length === 0) {
        return 0;
    }

    var score = share(titleWords, meaningful) + share(meaningful, allWords);
    var namesArtist = artists.some(function (a) {
        var artistWords = words(a);
        return artistWords.length > 0 && artistWords.every(function (w) { return includesWord(meaningful, w); });
    });
    if (namesArtist || meaningful.join(" ") === titleWords.join(" ")) {
        score += 0.5;
    }

    var version = words(name.slice(title.length)).filter(function (w) {
        return /^(karaoke|tribute|cover|live|remix|instrumental|acoustic|sped|slowed|nightcore|8d)$/.test(w);
    });
    var impersonator = words(artists.join(" ")).filter(function (w) { return /^(karaoke|tribute)$/.test(w); });
    if (version.concat(impersonator).some(function (w) { return asked.indexOf(w) === -1; })) {
        score -= 0.5;
    }
    return score;
}

function words(text) {
    return text
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f'\u2018\u2019]/g, "")
        .split(/[^\p{L}\p{M}\p{N}]+/u)
        .filter(Boolean);
}

// The share of `wanted` words found in `available`, from 0 to 1.
function share(wanted, available) {
    var found = wanted.reduce(function (sum, w) {
        return sum + available.reduce(function (best, other) { return Math.max(best, wordMatch(w, other)); }, 0);
    }, 0);
    return found / wanted.length;
}

function includesWord(list, word) {
    return list.some(function (other) { return wordMatch(word, other) > 0; });
}

// Chat types fast: a word with up to a quarter of its letters off still counts,
// but for less than the exact word ("love" is not quite "live").
function wordMatch(a, b) {
    if (a === b) { return 1; }
    var allowed = Math.floor(Math.max(a.length, b.length) / 4);
    return Math.abs(a.length - b.length) <= allowed && editDistance(a, b) <= allowed ? 0.8 : 0;
}

function editDistance(a, b) {
    var row = [];
    for (var j = 0; j <= b.length; j++) { row.push(j); }
    for (var i = 1; i <= a.length; i++) {
        var diagonal = row[0];
        row[0] = i;
        for (var k = 1; k <= b.length; k++) {
            var above = row[k];
            row[k] = Math.min(above + 1, row[k - 1] + 1, diagonal + (a[i - 1] === b[k - 1] ? 0 : 1));
            diagonal = above;
        }
    }
    return row[b.length];
}
